(() => {
  'use strict';

  const STORAGE_KEY = 'gatecraft_circuit_v1';
  const GRID_SNAP = 20;
  const MAX_HISTORY = 40;
  const MAX_UNDO = 40;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const GATE_SPECS = {
    INPUT: { inputs: 0, outputs: 1, label: 'IN' },
    CLOCK: { inputs: 0, outputs: 1, label: 'CLK' },
    AND: { inputs: 2, outputs: 1, label: 'AND' },
    OR: { inputs: 2, outputs: 1, label: 'OR' },
    NOT: { inputs: 1, outputs: 1, label: 'NOT' },
    XOR: { inputs: 2, outputs: 1, label: 'XOR' },
    NOR: { inputs: 2, outputs: 1, label: 'NOR' },
    LED: { inputs: 1, outputs: 0, label: 'LED' },
  };

  const $ = (id) => document.getElementById(id);
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const snap = (v) => Math.max(20, Math.round(v / GRID_SNAP) * GRID_SNAP);

  const state = {
    nodes: [],
    wires: [],
    undoStack: [],
    redoStack: [],
    nextNodeId: 1,
    nextWireId: 1,
    running: true,
    tick: 0,
    speedHz: 4,
    wiringFrom: null,
    spawnCount: 0,
    waveHistory: new Map(),
  };

  const board = $('board');
  const wireLayer = $('wire-layer');
  const nodeLayer = $('node-layer');
  const timingCanvas = $('timing-canvas');
  const timingCtx = timingCanvas.getContext('2d');

  let dragInfo = null;
  let resizeMode = null;
  let previewPath = null;
  let simTimer = null;

  /**
   * Returns a deep-cloned snapshot of nodes and wires for Undo/Redo.
   * @returns {{ nodes: Array<object>, wires: Array<object> }}
   */
  function snapshotCircuit() {
    return {
      nodes: state.nodes.map((n) => ({ ...n })),
      wires: state.wires.map((w) => ({ ...w })),
    };
  }

  /**
   * Saves the current circuit onto undoStack and clears redoStack.
   */
  function pushUndo() {
    state.undoStack.push(snapshotCircuit());
    if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
    state.redoStack = [];
    updateUndoUI();
  }

  /**
   * Restores the previous circuit state from undoStack.
   */
  function undo() {
    if (!state.undoStack.length) return;
    state.redoStack.push(snapshotCircuit());
    loadCircuit(state.undoStack.pop(), false);
    updateUndoUI();
    setStatus('Undo applied');
  }

  /**
   * Re-applies an undone circuit state from redoStack.
   */
  function redo() {
    if (!state.redoStack.length) return;
    state.undoStack.push(snapshotCircuit());
    loadCircuit(state.redoStack.pop(), false);
    updateUndoUI();
    setStatus('Redo applied');
  }

  function updateUndoUI() {
    $('undo-btn').disabled = state.undoStack.length === 0;
    $('redo-btn').disabled = state.redoStack.length === 0;
  }

  /**
   * Evaluates a single gate's boolean output (0 or 1) from its input values.
   * @param {string} type
   * @param {number[]} inputs
   * @param {number} currentOutput
   * @returns {number}
   */
  function evaluateGate(type, inputs, currentOutput) {
    const a = inputs[0] ?? 0;
    const b = inputs[1] ?? 0;
    switch (type) {
      case 'INPUT': return currentOutput ? 1 : 0;
      case 'CLOCK': return Math.floor(state.tick / 2) % 2;
      case 'AND': return a & b;
      case 'OR': return a | b;
      case 'NOT': return a ? 0 : 1;
      case 'XOR': return a ^ b;
      case 'NOR': return (a | b) ? 0 : 1;
      case 'LED': return a ? 1 : 0;
      default: return 0;
    }
  }

  /**
   * Executes one double-buffered simulation tick.
   * Phase 1 reads all inputs from current wire states into nextOutputs.
   * Phase 2 commits nextOutputs to nodes and propagates to outgoing wires.
   * This prevents infinite recursion on feedback loops like SR-Latches.
   */
  function stepSimulation() {
    state.tick += 1;

    const inputPinValues = new Map();
    for (const wire of state.wires) {
      inputPinValues.set(`${wire.toNodeId}:${wire.toPin}`, wire.value);
    }

    const nextOutputs = new Map();
    for (const node of state.nodes) {
      const spec = GATE_SPECS[node.type];
      const inputs = [];
      for (let i = 0; i < spec.inputs; i++) {
        inputs.push(inputPinValues.get(`${node.id}:${i}`) ?? 0);
      }
      nextOutputs.set(node.id, evaluateGate(node.type, inputs, node.output));
    }

    for (const node of state.nodes) {
      node.output = nextOutputs.get(node.id) ?? 0;
    }
    const nodeById = new Map(state.nodes.map((n) => [n.id, n]));
    for (const wire of state.wires) {
      const src = nodeById.get(wire.fromNodeId);
      wire.value = src ? src.output : 0;
    }

    recordTimingSample();
    updateVisualStates();
    $('tick-badge').textContent = `Tick ${state.tick}`;
  }

  /**
   * Adds a new node to the board and returns it.
   * @param {string} type
   * @param {number} [x]
   * @param {number} [y]
   * @param {string} [label]
   * @param {number} [output=0]
   * @param {string} [forcedId]
   */
  function addNode(type, x, y, label, output = 0, forcedId) {
    const id = forcedId || `g_${state.nextNodeId++}`;
    const offset = (state.spawnCount++ % 8) * 30;
    const node = {
      id,
      type,
      label: label || GATE_SPECS[type].label,
      x: snap(x ?? 80 + offset),
      y: snap(y ?? 60 + offset),
      output: output ? 1 : 0,
    };
    state.nodes.push(node);
    mountNodeEl(node);
    saveToStorage();
    updateStats();
    return node;
  }

  const GATE_SVGS = {
    AND: `<svg class="gate-svg" viewBox="0 0 76 44" aria-hidden="true">
      <path class="lead" d="M0 14 H14 M0 30 H14 M58 22 H76" />
      <path class="shape" d="M14 6 H38 A16 16 0 0 1 38 38 H14 Z" />
    </svg>`,
    OR: `<svg class="gate-svg" viewBox="0 0 76 44" aria-hidden="true">
      <path class="lead" d="M0 14 H17 M0 30 H17 M62 22 H76" />
      <path class="shape" d="M12 6 Q24 22 12 38 H28 Q48 38 62 22 Q48 6 28 6 Z" />
    </svg>`,
    NOT: `<svg class="gate-svg" viewBox="0 0 76 44" aria-hidden="true">
      <path class="lead" d="M0 22 H14 M62 22 H76" />
      <path class="shape" d="M14 6 L51 22 L14 38 Z" />
      <circle class="shape" cx="56.5" cy="22" r="5" />
    </svg>`,
    XOR: `<svg class="gate-svg" viewBox="0 0 76 44" aria-hidden="true">
      <path class="lead" d="M0 14 H13 M0 30 H13 M64 22 H76" />
      <path class="lead-arc" d="M7 6 Q19 22 7 38" />
      <path class="shape" d="M14 6 Q26 22 14 38 H30 Q50 38 64 22 Q50 6 30 6 Z" />
    </svg>`,
    NOR: `<svg class="gate-svg" viewBox="0 0 76 44" aria-hidden="true">
      <path class="lead" d="M0 14 H15 M0 30 H15 M64 22 H76" />
      <path class="shape" d="M10 6 Q22 22 10 38 H25 Q42 38 54 22 Q42 6 25 6 Z" />
      <circle class="shape" cx="59.5" cy="22" r="4.8" />
    </svg>`,
    CLOCK: `<svg class="gate-svg clock-svg" viewBox="0 0 76 44" aria-hidden="true">
      <rect class="clock-box" x="6" y="6" width="54" height="32" rx="6" />
      <path class="wave" d="M13 28 H21 V16 H31 V28 H41 V16 H51 V28 H54" />
      <path class="lead" d="M60 22 H76" />
    </svg>`,
  };

  const TOGGLE_SVG = `<svg class="toggle-svg" viewBox="0 0 64 34" aria-hidden="true">
    <rect class="sw-track" x="2" y="3" width="54" height="28" rx="14" />
    <text class="sw-label sw-on" x="16" y="21">1</text>
    <text class="sw-label sw-off" x="41" y="21">0</text>
    <circle class="sw-thumb" cx="16" cy="17" r="10" />
    <path class="lead" d="M56 17 H64" />
  </svg>`;

  // Clean Lucide-style lightbulb LED indicator with radial halo when HIGH
  const LED_SVG = `<svg class="led-svg" viewBox="0 0 64 48" aria-hidden="true">
    <path class="lead" d="M0 24 H17" />
    <circle class="led-halo" cx="38" cy="21" r="17" />
    <g class="led-rays">
      <path d="M38 1 V5 M20 6 L23 9 M56 6 L53 9 M61 21 H57" />
    </g>
    <path class="led-dome" d="M38 7 C30.8 7 25 12.8 25 20 C25 24.7 27.5 28.8 31.3 31.1 L32 35 H44 L44.7 31.1 C48.5 28.8 51 24.7 51 20 C51 12.8 45.2 7 38 7 Z" />
    <path class="led-base" d="M32 35 H44 M33.5 39 H42.5 M35.5 43 H40.5" />
    <path class="led-inner" d="M34.5 26 V21 L38 24 L41.5 21 V26" />
  </svg>`;

  function mountNodeEl(node) {
    const spec = GATE_SPECS[node.type];
    const hasSymbol = Boolean(GATE_SVGS[node.type]);
    const isCompactSvg = hasSymbol || node.type === 'INPUT' || node.type === 'LED';
    const el = document.createElement('div');
    el.className = `gate-node${isCompactSvg ? ' symbol-node' : ''}`;
    el.dataset.nodeId = node.id;
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;

    const head = document.createElement('div');
    head.className = 'gate-head';
    const title = document.createElement('span');
    title.textContent = `${node.label} (${node.id})`;
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'del-btn';
    delBtn.textContent = '×';
    delBtn.title = 'Delete gate';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      pushUndo();
      deleteNode(node.id);
    });
    head.append(title, delBtn);

    const body = document.createElement('div');
    body.className = 'gate-body';

    const leftPins = document.createElement('div');
    leftPins.className = 'pins left';
    for (let i = 0; i < spec.inputs; i++) {
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'pin input-pin';
      pin.dataset.nodeId = node.id;
      pin.dataset.pinIndex = String(i);
      pin.title = `Input ${i}`;
      pin.addEventListener('click', (e) => {
        e.stopPropagation();
        completeWire(node.id, i);
      });
      leftPins.appendChild(pin);
    }

    const center = document.createElement('div');
    center.className = 'gate-center';
    if (node.type === 'INPUT') {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'toggle-btn';
      toggle.setAttribute('aria-label', `Toggle ${node.label}`);
      toggle.setAttribute('aria-pressed', String(Boolean(node.output)));
      toggle.innerHTML = TOGGLE_SVG;
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        node.output = node.output ? 0 : 1;
        for (const w of state.wires) {
          if (w.fromNodeId === node.id) w.value = node.output;
        }
        updateVisualStates();
        saveToStorage();
      });
      center.appendChild(toggle);
    } else if (node.type === 'LED') {
      const bulb = document.createElement('div');
      bulb.className = 'led-bulb';
      bulb.innerHTML = LED_SVG;
      center.appendChild(bulb);
    } else if (hasSymbol) {
      center.innerHTML = GATE_SVGS[node.type];
    } else {
      center.textContent = node.label;
    }

    const rightPins = document.createElement('div');
    rightPins.className = 'pins right';
    for (let i = 0; i < spec.outputs; i++) {
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'pin output-pin';
      pin.dataset.nodeId = node.id;
      pin.dataset.pinIndex = String(i);
      pin.title = 'Output';
      pin.addEventListener('click', (e) => {
        e.stopPropagation();
        startWire(node.id, i, pin);
      });
      rightPins.appendChild(pin);
    }

    body.append(leftPins, center, rightPins);
    el.append(head, body);

    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      dragInfo = {
        node,
        el,
        moved: false,
        startSnapshot: snapshotCircuit(),
        offsetX: e.clientX - el.getBoundingClientRect().left,
        offsetY: e.clientY - el.getBoundingClientRect().top,
      };
    });

    nodeLayer.appendChild(el);
  }

  /**
   * Deletes a gate, all wires connected to it, its DOM node, and timing trace.
   * @param {string} nodeId
   */
  function deleteNode(nodeId) {
    state.nodes = state.nodes.filter((n) => n.id !== nodeId);
    state.wires = state.wires.filter((w) => w.fromNodeId !== nodeId && w.toNodeId !== nodeId);
    state.waveHistory.delete(nodeId);

    if (state.wiringFrom?.nodeId === nodeId) {
      cancelWiring();
    }

    const el = nodeLayer.querySelector(`[data-node-id="${nodeId}"]`);
    if (el) el.remove();

    renderWires();
    updateVisualStates();
    drawTimingDiagram(state.nodes);
    saveToStorage();
    updateStats();
    setStatus(`Deleted ${nodeId} and connected wires`);
  }

  /**
   * Begins a wire connection from an output pin.
   * @param {string} nodeId
   * @param {number} pinIndex
   * @param {HTMLElement} pinEl
   */
  function startWire(nodeId, pinIndex, pinEl) {
    cancelWiring();
    state.wiringFrom = { nodeId, pinIndex, pinEl };
    pinEl.classList.add('selected');
    previewPath = document.createElementNS(SVG_NS, 'path');
    previewPath.setAttribute('class', 'wire-preview');
    wireLayer.appendChild(previewPath);
    setStatus(`Wiring from ${nodeId} — click any input pin (Esc to cancel)`);
  }

  /**
   * Completes a wire into an input pin (replaces any existing wire on that pin).
   * @param {string} toNodeId
   * @param {number} toPin
   */
  function completeWire(toNodeId, toPin) {
    if (!state.wiringFrom) return;
    const { nodeId: fromNodeId, pinIndex: fromPin } = state.wiringFrom;

    if (fromNodeId === toNodeId) {
      setStatus('Cannot connect a gate directly to itself');
      cancelWiring();
      return;
    }

    pushUndo();
    state.wires = state.wires.filter((w) => !(w.toNodeId === toNodeId && w.toPin === toPin));
    const srcNode = state.nodes.find((n) => n.id === fromNodeId);
    state.wires.push({
      id: `w_${state.nextWireId++}`,
      fromNodeId,
      fromPin,
      toNodeId,
      toPin,
      value: srcNode ? srcNode.output : 0,
    });

    cancelWiring();
    renderWires();
    updateVisualStates();
    saveToStorage();
    updateStats();
    setStatus(`Connected ${fromNodeId} → ${toNodeId}`);
  }

  function cancelWiring() {
    if (state.wiringFrom?.pinEl) {
      state.wiringFrom.pinEl.classList.remove('selected');
    }
    state.wiringFrom = null;
    if (previewPath) {
      previewPath.remove();
      previewPath = null;
    }
  }

  function getPinCenter(nodeId, kind, pinIndex) {
    const sel = `[data-node-id="${nodeId}"] .${kind}-pin[data-pin-index="${pinIndex}"]`;
    const pinEl = nodeLayer.querySelector(sel);
    if (!pinEl) return null;
    const boardRect = board.getBoundingClientRect();
    const pinRect = pinEl.getBoundingClientRect();
    return {
      x: pinRect.left - boardRect.left + board.scrollLeft + pinRect.width / 2,
      y: pinRect.top - boardRect.top + board.scrollTop + pinRect.height / 2,
    };
  }

  function bezierPath(x1, y1, x2, y2) {
    const dx = Math.max(45, Math.abs(x2 - x1) * 0.55);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  }

  function renderWires() {
    wireLayer.querySelectorAll('.wire-path').forEach((el) => el.remove());

    for (const wire of state.wires) {
      const p1 = getPinCenter(wire.fromNodeId, 'output', wire.fromPin);
      const p2 = getPinCenter(wire.toNodeId, 'input', wire.toPin);
      if (!p1 || !p2) continue;

      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('class', `wire-path${wire.value ? ' high' : ''}`);
      path.dataset.wireId = wire.id;
      path.setAttribute('d', bezierPath(p1.x, p1.y, p2.x, p2.y));
      path.addEventListener('click', (e) => {
        e.stopPropagation();
        pushUndo();
        state.wires = state.wires.filter((w) => w.id !== wire.id);
        renderWires();
        updateVisualStates();
        saveToStorage();
        updateStats();
        setStatus(`Removed wire ${wire.id}`);
      });
      wireLayer.appendChild(path);
    }
  }

  function updateVisualStates() {
    const inputMap = new Map();
    for (const w of state.wires) {
      inputMap.set(`${w.toNodeId}:${w.toPin}`, w.value);
      const path = wireLayer.querySelector(`[data-wire-id="${w.id}"]`);
      if (path) path.classList.toggle('high', Boolean(w.value));
    }

    for (const node of state.nodes) {
      const el = nodeLayer.querySelector(`[data-node-id="${node.id}"]`);
      if (!el) continue;
      const isHigh = Boolean(node.output);
      el.classList.toggle('high', isHigh);

      const toggle = el.querySelector('.toggle-btn');
      if (toggle) {
        toggle.classList.toggle('high', isHigh);
        toggle.setAttribute('aria-pressed', String(isHigh));
      }
      const bulb = el.querySelector('.led-bulb');
      if (bulb) bulb.classList.toggle('high', isHigh);

      el.querySelectorAll('.output-pin').forEach((p) => p.classList.toggle('high', isHigh));
      el.querySelectorAll('.input-pin').forEach((p) => {
        const idx = Number(p.dataset.pinIndex);
        p.classList.toggle('high', Boolean(inputMap.get(`${node.id}:${idx}`)));
      });
    }
  }

  /**
   * Records one tick sample for every node on the board and draws the timing diagram.
   */
  function recordTimingSample() {
    for (const node of state.nodes) {
      if (!state.waveHistory.has(node.id)) state.waveHistory.set(node.id, []);
      const arr = state.waveHistory.get(node.id);
      arr.push(node.output);
      if (arr.length > MAX_HISTORY) arr.shift();
    }
    drawTimingDiagram(state.nodes);
  }

  /**
   * Draws crisp HiDPI square-wave traces for all nodes on the timing Canvas.
   * @param {Array<object>} nodes
   */
  function drawTimingDiagram(nodes) {
    const laneH = 26;
    const cssW = Math.max(320, timingCanvas.parentElement.clientWidth);
    const cssH = Math.max(78, nodes.length * laneH);
    const dpr = window.devicePixelRatio || 1;

    if (timingCanvas.width !== Math.floor(cssW * dpr) || timingCanvas.height !== Math.floor(cssH * dpr)) {
      timingCanvas.width = Math.floor(cssW * dpr);
      timingCanvas.height = Math.floor(cssH * dpr);
      timingCanvas.style.height = `${cssH}px`;
    }

    timingCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    timingCtx.clearRect(0, 0, cssW, cssH);
    if (!nodes.length) return;

    const labelW = 104;
    const stepX = (cssW - labelW - 14) / (MAX_HISTORY - 1);

    nodes.forEach((node, row) => {
      const samples = state.waveHistory.get(node.id) || [];
      const rowTop = row * laneH;
      const topY = Math.round(rowTop + 5) + 0.5;
      const botY = Math.round(rowTop + laneH - 5) + 0.5;

      if (row > 0) {
        timingCtx.strokeStyle = 'rgba(75, 85, 99, 0.35)';
        timingCtx.lineWidth = 1;
        timingCtx.beginPath();
        timingCtx.moveTo(0, rowTop + 0.5);
        timingCtx.lineTo(cssW, rowTop + 0.5);
        timingCtx.stroke();
      }

      timingCtx.fillStyle = '#cbd5e1';
      timingCtx.font = '600 11px Consolas, monospace';
      timingCtx.fillText(`${node.label} (${node.id})`, 8, rowTop + 17);

      const color =
        node.type === 'LED' ? '#22c55e' : node.type === 'INPUT' || node.type === 'CLOCK' ? '#38bdf8' : '#f59e0b';
      timingCtx.strokeStyle = color;
      timingCtx.lineWidth = 2;
      timingCtx.beginPath();
      samples.forEach((val, idx) => {
        const x = Math.round(labelW + idx * stepX) + 0.5;
        const y = val ? topY : botY;
        if (idx === 0) {
          timingCtx.moveTo(x, y);
        } else {
          const prevY = samples[idx - 1] ? topY : botY;
          if (prevY !== y) timingCtx.lineTo(x, prevY);
          timingCtx.lineTo(x, y);
        }
      });
      timingCtx.stroke();
    });
  }

  /**
   * Advances nextNodeId and nextWireId past the highest imported numeric IDs
   * so newly placed components never collide with imported ones.
   */
  function syncNextIds() {
    const maxNum = (items) =>
      items.reduce((max, item) => {
        const match = String(item.id).match(/(\d+)$/);
        return match ? Math.max(max, Number(match[1])) : max;
      }, 0);

    state.nextNodeId = maxNum(state.nodes) + 1;
    state.nextWireId = maxNum(state.wires) + 1;
  }

  /**
   * Loads a serialized circuit object (from JSON import, localStorage, undo/redo, or presets).
   * @param {{ nodes: Array<object>, wires: Array<object> }} data
   * @param {boolean} [resetHistory=true]
   */
  function loadCircuit(data, resetHistory = true) {
    if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.wires)) {
      setStatus('Invalid circuit JSON format');
      return;
    }

    cancelWiring();
    state.nodes = [];
    state.wires = [];
    if (resetHistory) {
      state.waveHistory.clear();
      state.tick = 0;
      $('tick-badge').textContent = 'Tick 0';
    }
    nodeLayer.innerHTML = '';

    for (const n of data.nodes) {
      if (!GATE_SPECS[n.type]) continue;
      addNode(n.type, n.x, n.y, n.label, n.output, n.id);
    }

    const validIds = new Set(state.nodes.map((n) => n.id));
    for (const w of data.wires) {
      if (!validIds.has(w.fromNodeId) || !validIds.has(w.toNodeId)) continue;
      state.wires.push({
        id: w.id || `w_${state.nextWireId++}`,
        fromNodeId: w.fromNodeId,
        fromPin: Number(w.fromPin) || 0,
        toNodeId: w.toNodeId,
        toPin: Number(w.toPin) || 0,
        value: w.value ? 1 : 0,
      });
    }

    syncNextIds();
    renderWires();
    updateVisualStates();
    drawTimingDiagram(state.nodes);
    saveToStorage();
    updateStats();
  }

  function getSRLatchPreset() {
    return {
      nodes: [
        { id: 'g_1', type: 'INPUT', label: 'SET', x: 60, y: 60, output: 1 },
        { id: 'g_2', type: 'INPUT', label: 'RESET', x: 60, y: 220, output: 0 },
        { id: 'g_3', type: 'NOR', label: 'NOR', x: 280, y: 60, output: 0 },
        { id: 'g_4', type: 'NOR', label: 'NOR', x: 280, y: 220, output: 1 },
        { id: 'g_5', type: 'LED', label: 'Q', x: 520, y: 220, output: 1 },
        { id: 'g_6', type: 'LED', label: 'Q_BAR', x: 520, y: 60, output: 0 },
      ],
      wires: [
        { id: 'w_1', fromNodeId: 'g_1', fromPin: 0, toNodeId: 'g_3', toPin: 0, value: 1 },
        { id: 'w_2', fromNodeId: 'g_2', fromPin: 0, toNodeId: 'g_4', toPin: 1, value: 0 },
        { id: 'w_3', fromNodeId: 'g_4', fromPin: 0, toNodeId: 'g_3', toPin: 1, value: 1 },
        { id: 'w_4', fromNodeId: 'g_3', fromPin: 0, toNodeId: 'g_4', toPin: 0, value: 0 },
        { id: 'w_5', fromNodeId: 'g_4', fromPin: 0, toNodeId: 'g_5', toPin: 0, value: 1 },
        { id: 'w_6', fromNodeId: 'g_3', fromPin: 0, toNodeId: 'g_6', toPin: 0, value: 0 },
      ],
    };
  }

  function getHalfAdderPreset() {
    return {
      nodes: [
        { id: 'g_1', type: 'INPUT', label: 'A', x: 60, y: 80, output: 1 },
        { id: 'g_2', type: 'INPUT', label: 'B', x: 60, y: 220, output: 1 },
        { id: 'g_3', type: 'XOR', label: 'XOR', x: 280, y: 80, output: 0 },
        { id: 'g_4', type: 'AND', label: 'AND', x: 280, y: 220, output: 1 },
        { id: 'g_5', type: 'LED', label: 'SUM', x: 500, y: 80, output: 0 },
        { id: 'g_6', type: 'LED', label: 'CARRY', x: 500, y: 220, output: 1 },
      ],
      wires: [
        { id: 'w_1', fromNodeId: 'g_1', fromPin: 0, toNodeId: 'g_3', toPin: 0, value: 1 },
        { id: 'w_2', fromNodeId: 'g_2', fromPin: 0, toNodeId: 'g_3', toPin: 1, value: 1 },
        { id: 'w_3', fromNodeId: 'g_1', fromPin: 0, toNodeId: 'g_4', toPin: 0, value: 1 },
        { id: 'w_4', fromNodeId: 'g_2', fromPin: 0, toNodeId: 'g_4', toPin: 1, value: 1 },
        { id: 'w_5', fromNodeId: 'g_3', fromPin: 0, toNodeId: 'g_5', toPin: 0, value: 0 },
        { id: 'w_6', fromNodeId: 'g_4', fromPin: 0, toNodeId: 'g_6', toPin: 0, value: 1 },
      ],
    };
  }

  function saveToStorage() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: 1, nodes: state.nodes, wires: state.wires })
      );
    } catch {
      return;
    }
  }

  function exportJSON() {
    const blob = new Blob(
      [JSON.stringify({ version: 1, nodes: state.nodes, wires: state.wires }, null, 2)],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'gatecraft-circuit.json';
    a.click();
    URL.revokeObjectURL(url);
    setStatus('Exported gatecraft-circuit.json');
  }

  function restartSimTimer() {
    if (simTimer) clearInterval(simTimer);
    if (state.running) {
      simTimer = setInterval(stepSimulation, Math.round(1000 / state.speedHz));
    }
  }

  function setStatus(msg) {
    $('status-msg').textContent = msg;
  }

  function updateStats() {
    $('graph-stats').textContent = `${state.nodes.length} nodes · ${state.wires.length} wires`;
  }

  function init() {
    document.querySelectorAll('.pal-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        pushUndo();
        const node = addNode(btn.dataset.add);
        drawTimingDiagram(state.nodes);
        setStatus(`Added ${node.type} (${node.id})`);
      });
    });

    // Clamped split-pane resizers
    $('v-resizer').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      resizeMode = 'v';
      $('v-resizer').classList.add('dragging');
    });

    $('h-resizer').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      resizeMode = 'h';
      $('h-resizer').classList.add('dragging');
    });

    window.addEventListener('pointermove', (e) => {
      if (resizeMode === 'v') {
        const wsRect = $('workspace').getBoundingClientRect();
        const width = clamp(e.clientX - wsRect.left, 170, 340);
        $('left-pane').style.width = `${width}px`;
        drawTimingDiagram(state.nodes);
        return;
      }
      if (resizeMode === 'h') {
        const wsRect = $('workspace').getBoundingClientRect();
        const height = clamp(wsRect.bottom - e.clientY, 110, 320);
        $('timing-pane').style.height = `${height}px`;
        drawTimingDiagram(state.nodes);
        return;
      }

      if (dragInfo) {
        const rect = board.getBoundingClientRect();
        const nx = snap(e.clientX - rect.left + board.scrollLeft - dragInfo.offsetX);
        const ny = snap(e.clientY - rect.top + board.scrollTop - dragInfo.offsetY);
        if (nx !== dragInfo.node.x || ny !== dragInfo.node.y) {
          dragInfo.moved = true;
          dragInfo.node.x = nx;
          dragInfo.node.y = ny;
          dragInfo.el.style.left = `${nx}px`;
          dragInfo.el.style.top = `${ny}px`;
          renderWires();
        }
      } else if (state.wiringFrom && previewPath) {
        const p1 = getPinCenter(state.wiringFrom.nodeId, 'output', state.wiringFrom.pinIndex);
        if (!p1) return;
        const rect = board.getBoundingClientRect();
        const x2 = e.clientX - rect.left + board.scrollLeft;
        const y2 = e.clientY - rect.top + board.scrollTop;
        previewPath.setAttribute('d', bezierPath(p1.x, p1.y, x2, y2));
      }
    });

    window.addEventListener('pointerup', () => {
      if (resizeMode) {
        $('v-resizer').classList.remove('dragging');
        $('h-resizer').classList.remove('dragging');
        resizeMode = null;
      }
      if (dragInfo) {
        if (dragInfo.moved) {
          state.undoStack.push(dragInfo.startSnapshot);
          if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
          state.redoStack = [];
          updateUndoUI();
          saveToStorage();
        }
        dragInfo = null;
      }
    });

    board.addEventListener('click', () => cancelWiring());

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        cancelWiring();
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        redo();
      }
    });

    $('undo-btn').addEventListener('click', undo);
    $('redo-btn').addEventListener('click', redo);

    $('play-btn').addEventListener('click', () => {
      state.running = !state.running;
      const btn = $('play-btn');
      btn.textContent = state.running ? 'Pause' : 'Play';
      btn.classList.toggle('paused', !state.running);
      restartSimTimer();
    });

    $('step-btn').addEventListener('click', stepSimulation);

    $('speed-slider').addEventListener('input', (e) => {
      state.speedHz = Number(e.target.value);
      $('speed-val').textContent = `${state.speedHz} Hz`;
      restartSimTimer();
    });

    $('preset-sr-btn').addEventListener('click', () => {
      pushUndo();
      loadCircuit(getSRLatchPreset());
      setStatus('Loaded SR-Latch preset');
    });

    $('preset-ha-btn').addEventListener('click', () => {
      pushUndo();
      loadCircuit(getHalfAdderPreset());
      setStatus('Loaded Half Adder preset');
    });

    $('export-btn').addEventListener('click', exportJSON);
    $('import-btn').addEventListener('click', () => $('import-file').click());
    $('import-file').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          pushUndo();
          loadCircuit(JSON.parse(String(reader.result)));
          setStatus(`Imported ${file.name}`);
        } catch {
          setStatus('Failed to parse JSON file');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    $('clear-btn').addEventListener('click', () => {
      pushUndo();
      loadCircuit({ nodes: [], wires: [] });
      setStatus('Board cleared');
    });

    window.addEventListener('resize', () => drawTimingDiagram(state.nodes));
    window.addEventListener('beforeunload', () => {
      if (simTimer) clearInterval(simTimer);
    });

    let loaded = false;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (saved && Array.isArray(saved.nodes) && saved.nodes.length) {
        loadCircuit(saved);
        loaded = true;
      }
    } catch {
      loaded = false;
    }

    if (!loaded) {
      loadCircuit(getSRLatchPreset());
      setStatus('Loaded SR-Latch preset · Drag splitters to resize panes');
    }

    updateUndoUI();
    restartSimTimer();
  }

  init();
})();
