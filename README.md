# GateCraft (Lite)

Fixed-grid digital logic simulator with a feedback-safe double-buffered tick engine, JSON save/load, and live timing diagram built for **Script Wars 2026 (Task 05)**.

## README Questions

### Question 01
> Open your stepSimulation function and walk me through two ticks of an SR-Latch using your actual variables. What would break in your code if you updated the wire values directly instead of using a second buffer?

In `stepSimulation()` (`app.js`), every tick has two strict phases:
1. **Read phase:** Builds `inputPinValues` from the *previous* tick's `state.wires`, evaluates every gate with `evaluateGate(node.type, inputs, node.output)`, and stores the results in a separate buffer `nextOutputs` (`Map`).
2. **Commit phase:** Copies `nextOutputs` into `node.output` and updates every outgoing `wire.value`.

**2-Tick Walkthrough of the NOR SR-Latch (`g_3 = Q_BAR`, `g_4 = Q`) when `SET` flips `0 → 1` (`RESET = 0`) from initial `Q = 0, Q_BAR = 1`:**

- **Tick 1:**
  - `inputPinValues` has `g_3:0 = 1` (SET), `g_3:1 = 0` (Q), `g_4:0 = 1` (Q_BAR), `g_4:1 = 0` (RESET).
  - Phase 1 computes `nextOutputs`: `g_3` (`NOR(1, 0)`) → `0`, `g_4` (`NOR(1, 0)`) → `0`.
  - Phase 2 commits: `g_3.output = 0` (`Q_BAR`), `g_4.output = 0` (`Q`), and updates `w_3` / `w_4`.
- **Tick 2:**
  - `inputPinValues` now has `g_3:0 = 1`, `g_3:1 = 0`, `g_4:0 = 0`, `g_4:1 = 0`.
  - Phase 1 computes `nextOutputs`: `g_3` (`NOR(1, 0)`) → `0`, `g_4` (`NOR(0, 0)`) → `1`.
  - Phase 2 commits: `Q = 1`, `Q_BAR = 0` — latched cleanly with zero recursion.

**What breaks without the second buffer (`nextOutputs`):**
If `g_3` wrote `0` directly into `w_4.value` before `g_4` evaluated in the same loop, `g_4` would read the *new* value from Tick 1 instead of the previous tick's value. Gate behavior would depend on `state.nodes` array order (a race condition), causing feedback loops and oscillators to glitch or skip states.

```js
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
}
```

### Question 02
> When I delete a gate that has 3 wires attached, show me everything you clean up in your state and on the screen. Also, after I import a saved JSON file and place a new gate, how do you stop its ID from clashing with the imported ones?

**Deleting a gate (`deleteNode(nodeId)`):**
1. Removes the gate from `state.nodes`.
2. Removes all 3 attached wires where `w.fromNodeId === nodeId || w.toNodeId === nodeId` from `state.wires` (leaving zero dangling references; disconnected downstream inputs default to `0` on the next tick).
3. Removes its trace from `state.waveHistory` and cancels `state.wiringFrom` if a wire was being dragged from it.
4. Removes its `.gate-node` DOM element, calls `renderWires()` to remove all 3 SVG `<path>` elements, refreshes pin/LED visual states, and updates `localStorage`.

**Preventing ID clashes after JSON import (`syncNextIds()`):**
After `loadCircuit(data)` finishes importing `nodes` and `wires`, `syncNextIds()` parses the numeric suffix of every imported ID (`g_N` / `w_N`) and sets `state.nextNodeId = maxNodeNum + 1` and `state.nextWireId = maxWireNum + 1`. Placing a new gate always picks the next unused integer ID.

```js
function syncNextIds() {
  const maxNum = (items) =>
    items.reduce((max, item) => {
      const match = String(item.id).match(/(\d+)$/);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0);

  state.nextNodeId = maxNum(state.nodes) + 1;
  state.nextWireId = maxNum(state.wires) + 1;
}
```

## JSON Circuit Schema

```json
{
  "version": 1,
  "nodes": [{ "id": "g_1", "type": "INPUT", "label": "A", "x": 60, "y": 80, "output": 1 }],
  "wires": [{ "id": "w_1", "fromNodeId": "g_1", "fromPin": 0, "toNodeId": "g_3", "toPin": 0, "value": 1 }]
}
```

## Demo Recording

- Full Walkthrough (Wiring, SR-Latch, Timing Diagram, JSON Import/Export): [demo.mp4](./screenshots/demo.mp4)

## Tech Stack

- **HTML5:** Fixed-grid DOM + SVG wire workspace + Canvas timing diagram
- **CSS3:** Dark-mode IDE layout with HIGH (`#22c55e`) and LOW (`#475569`) signal styling
- **JavaScript (ES6+):** Double-buffered tick simulation, Pointer Events, JSON import/export, `localStorage` auto-save
- **Dependencies:** None (Vanilla HTML, CSS, JS)

## Run Locally

Open `index.html` in a browser or serve the folder:

```bash
npx serve .
```
