import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinOn, pinPoint, routeEdge, spreadPorts } from '../src/engine/routing.js';
import { sanitizeDiagram } from '../src/engine/schema.js';

const schema = {
  defaultNodeType: 'box',
  defaultEdgeType: 'link',
  nodeTypes: { box: { w: 100, h: 60 } },
  edgeTypes: {},
};

async function editor() {
  const { Editor } = await import('../src/editor/editor.js');
  const ed = new Editor({ schema });
  ed.resize(1000, 800);
  return ed;
}

const a = { x: 0, y: 0, w: 100, h: 60 };
const b = { x: 300, y: 200, w: 100, h: 60 };
const orthogonal = (pts) => pts.every((p, i) => !i || Math.abs(p.x - pts[i - 1].x) < 0.01 || Math.abs(p.y - pts[i - 1].y) < 0.01);
const first = (r) => r.points[0], last = (r) => r.points[r.points.length - 1];

test('a pin is a side and a fraction along it, so it follows the element when it is resized', () => {
  assert.deepEqual(pinPoint(a, { side: 'bottom', t: 0.25 }), { x: 25, y: 60 });
  assert.deepEqual(pinPoint({ ...a, w: 200 }, { side: 'bottom', t: 0.25 }), { x: 50, y: 60 });
  assert.deepEqual(pinPoint(a, { side: 'right', t: 0.5 }), { x: 100, y: 30 });
  assert.deepEqual(pinPoint(a, { side: 'left', t: 1 }), { x: 0, y: 60 });
});

test('an orthogonal link starts and ends at its pinned spots, leaving each side squarely', () => {
  // On its own the link would leave by the right or the bottom: pin it to the top and the far side.
  const from = pinOn(a, { side: 'top', t: 0.25 }), to = pinOn(b, { side: 'right', t: 0.75 });
  for (const fast of [false, true]) {
    const r = routeEdge('orthogonal', a, b, { from, to, fast });
    assert.deepEqual(first(r), { x: 25, y: 0 });
    assert.deepEqual(last(r), { x: 400, y: 245 });
    assert.ok(orthogonal(r.points), 'every segment is horizontal or vertical');
    assert.ok(r.points[1].y < 0, 'leaves upwards');
    assert.deepEqual(r.end, { x: -1, y: 0 }, 'arrives from the right');
    assert.deepEqual(r.pinned, { source: true, target: true });
  }
});

test('pinning one end leaves the other free to pick its side', () => {
  const r = routeEdge('orthogonal', a, b, { from: pinOn(a, { side: 'bottom', t: 0.5 }) });
  assert.deepEqual(first(r), { x: 50, y: 60 });
  assert.deepEqual(r.pinned, { source: true, target: false });
  assert.equal(routeEdge('orthogonal', a, b).pinned, undefined);
});

test('a pinned route goes around what is in the way', () => {
  const wall = { x: 20, y: 110, w: 60, h: 60 };
  const below = { x: 0, y: 300, w: 100, h: 60 };
  const r = routeEdge('orthogonal', a, below, { obstacles: [wall], from: pinOn(a, { side: 'bottom', t: 0.5 }), to: pinOn(below, { side: 'top', t: 0.5 }) });
  assert.ok(orthogonal(r.points));
  for (const p of r.points) assert.ok(!(p.x > wall.x && p.x < wall.x + wall.w && p.y > wall.y && p.y < wall.y + wall.h));
  assert.ok(r.points.length > 2, 'not a straight drop through the wall');
});

test('curved and straight links honour pins too', () => {
  const from = pinOn(a, { side: 'bottom', t: 0.5 }), to = pinOn(b, { side: 'top', t: 0.25 });
  const curve = routeEdge('curved', a, b, { from, to });
  assert.deepEqual([first(curve), last(curve)], [{ x: 50, y: 60 }, { x: 325, y: 200 }]);
  assert.ok(curve.start.y > 0.99 && curve.end.y > 0.99, 'leaves down, arrives down');
  const line = routeEdge('straight', a, b, { from, to });
  assert.deepEqual(line.points, [{ x: 50, y: 60 }, { x: 325, y: 200 }]);
});

test('port spreading moves the ends that share a side, except pinned ones', () => {
  const t1 = { x: 300, y: 0, w: 100, h: 60 };
  const pinned = routeEdge('orthogonal', a, t1, { from: pinOn(a, { side: 'right', t: 0.5 }) });
  const free = routeEdge('orthogonal', a, t1);
  const out = spreadPorts([
    { id: 'p', route: pinned, sourceId: 'a', targetId: 't', source: a, target: t1 },
    { id: 'f', route: free, sourceId: 'a', targetId: 't', source: a, target: t1 },
  ]);
  assert.deepEqual(first(out.get('p') ?? pinned), { x: 100, y: 30 });
});

test('pins survive loading, and anything malformed is dropped', () => {
  const load = (style) => sanitizeDiagram({
    nodes: [{ id: 'a', type: 'box', x: 0, y: 0, w: 100, h: 60 }, { id: 'b', type: 'box', x: 300, y: 0, w: 100, h: 60 }],
    edges: [{ id: 'e', source: 'a', target: 'b', style }],
  }, schema).edges[0].style;
  assert.deepEqual(load({ sourcePort: { side: 'top', t: 0.25, extra: 1 }, targetPort: { side: 'left', t: 7 } }), { sourcePort: { side: 'top', t: 0.25 }, targetPort: { side: 'left', t: 1 } });
  assert.deepEqual(load({ sourcePort: { side: 'middle', t: 0.5 }, targetPort: 'top' }), {});
});

test('dragging a link end along a border pins it there; dropping it in the middle frees it', async () => {
  const ed = await editor();
  const s = ed.doc.addNode({ type: 'box', x: 100, y: 100 }), t = ed.doc.addNode({ type: 'box', x: 400, y: 100 });
  const e = ed.connect(s.id, t.id);
  ed.setSelection([e.id]);
  const at = (p) => ({ ...ed.toScreen(p), button: 0 });
  const end = ed.router.get(e.id).points.at(-1);
  // Grab the target end (on the left side) and slide it to the top border, a quarter along.
  ed.pointerDown(at(end));
  ed.pointerMove(at({ x: 425, y: 101 }));
  ed.pointerUp(at({ x: 425, y: 101 }));
  assert.deepEqual(ed.doc.edges.get(e.id).style.targetPort, { side: 'top', t: 0.25 });
  assert.equal(ed.doc.edges.get(e.id).target, t.id);
  assert.deepEqual(ed.router.get(e.id).points.at(-1), { x: 425, y: 100 });

  // Reversing keeps each pin on its element.
  ed.reverseEdges([e.id]);
  assert.deepEqual(ed.doc.edges.get(e.id).style, { sourcePort: { side: 'top', t: 0.25 } });
  ed.undo();

  // Drop the end in the middle of the element: automatic again, in one undo step each.
  ed.setSelection([e.id]);
  ed.router.get(e.id);   // what drawing a frame does: the end handles sit on the route shown
  ed.pointerDown(at({ x: 425, y: 100 }));
  ed.pointerMove(at({ x: 450, y: 130 }));
  ed.pointerUp(at({ x: 450, y: 130 }));
  assert.equal(ed.doc.edges.get(e.id).style?.targetPort, undefined);
  ed.undo();
  assert.deepEqual(ed.doc.edges.get(e.id).style.targetPort, { side: 'top', t: 0.25 });

  // Reset route lets go of the pin as well.
  assert.equal(ed.hasCustomRoute(e.id), true);
  ed.resetRoute([e.id]);
  assert.equal(ed.hasCustomRoute(e.id), false);
});
