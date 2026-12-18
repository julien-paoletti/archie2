import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DiagramDocument } from '../src/engine/document.js';
import { checkDiagram } from '../src/engine/checks.js';
import { layoutHierarchy } from '../src/engine/layout.js';
import { LAYER_GAP, sanitizeDiagram } from '../src/engine/schema.js';
import { architectureSchema } from '../src/domain/architecture.js';

const rules = (issues, rule) => issues.filter((i) => i.rule === rule).map((i) => i.id).sort();

/** Presentation over business over persistence, each 600 wide, with an element or two inside. */
function threeLayers(doc) {
  const layer = (id, label, y) => doc.addNode({ id, type: 'layer', label, x: 0, y, w: 600, h: 160 });
  layer('ui', 'Presentation', 0);
  layer('biz', 'Business', 180);
  layer('data', 'Persistence', 360);
  doc.addNode({ id: 'web', type: 'application', label: 'Web', parent: 'ui', x: 100, y: 40 });
  doc.addNode({ id: 'core', type: 'module', label: 'Core', parent: 'biz', x: 80, y: 200, w: 300, h: 130 });
  doc.addNode({ id: 'orders', type: 'service', label: 'Orders', parent: 'core', x: 110, y: 250 });
  doc.addNode({ id: 'db', type: 'database', label: 'Orders DB', parent: 'data', x: 100, y: 390 });
}

async function editor() {
  const { Editor } = await import('../src/editor/editor.js');
  const ed = new Editor({ schema: architectureSchema });
  ed.resize(1600, 1000);
  ed.doc.transact('setup', () => threeLayers(ed.doc), { history: false });
  return ed;
}

const rect = (ed, id) => {
  const { x, y, w, h } = ed.doc.nodes.get(id);
  return { x, y, w, h };
};

/** Press on a world point, drag by (dx, dy) world units and release. */
function drag(ed, from, dx, dy) {
  const at = (p) => ({ ...ed.camera.toScreen(p), button: 0 });
  ed.pointerDown(at(from));
  for (const k of [0.5, 1]) ed.pointerMove(at({ x: from.x + dx * k, y: from.y + dy * k }));
  ed.pointerUp(at({ x: from.x + dx, y: from.y + dy }));
}

test('checks: a call going up a layer is a warning, one skipping a layer a suggestion', () => {
  const doc = new DiagramDocument(architectureSchema);
  threeLayers(doc);
  doc.addEdge({ id: 'down', source: 'web', target: 'orders' });
  doc.addEdge({ id: 'down2', source: 'orders', target: 'db' });
  doc.addEdge({ id: 'up', source: 'db', target: 'orders' });
  doc.addEdge({ id: 'both', source: 'web', target: 'orders', data: { bidirectional: true } });
  doc.addEdge({ id: 'results', source: 'db', target: 'orders', type: 'dataflow' });
  doc.addEdge({ id: 'event', source: 'orders', target: 'web', type: 'async' });
  doc.addEdge({ id: 'skip', source: 'web', target: 'db' });
  doc.addEdge({ id: 'assoc', source: 'db', target: 'web', type: 'association' });

  const issues = checkDiagram(doc);
  assert.deepEqual(rules(issues, 'layer-upward'), ['both', 'up'], 'data and events may travel up; a link without arrows has no direction');
  const said = (rule, id) => issues.find((i) => i.rule === rule && i.id === id);
  assert.match(said('layer-upward', 'up').message, /Orders DB → Orders goes up from Persistence/);
  assert.deepEqual(rules(issues, 'layer-skip'), ['skip']);
  assert.match(said('layer-skip', 'skip').message, /Web → Orders DB skips Business/);
  assert.equal(said('layer-skip', 'skip').severity, 'info');
});

test('checks: the order of layers is where they sit, and only layers of one stack compare', () => {
  const doc = new DiagramDocument(architectureSchema);
  threeLayers(doc);
  doc.addEdge({ id: 'e', source: 'db', target: 'web' });
  assert.deepEqual(rules(checkDiagram(doc), 'layer-upward'), ['e']);
  // Persistence moved above presentation: the same link now goes down, over business.
  doc.transact('move', () => doc.moveBy(['data'], 0, -600));
  assert.deepEqual(rules(checkDiagram(doc), 'layer-upward'), []);
  // A layer standing beside the stack is not part of it.
  doc.transact('move', () => doc.moveBy(['data'], 2000, 0));
  const issues = checkDiagram(doc);
  assert.deepEqual([...rules(issues, 'layer-upward'), ...rules(issues, 'layer-skip')], []);
});

test('a new layer goes under the stack, at its width, even when dropped on a layer', async () => {
  const ed = await editor();
  const n = ed.createNode('layer', { x: 300, y: 80 });
  assert.equal(n.parent ?? null, null, 'layers stack, they do not nest');
  assert.deepEqual(rect(ed, n.id), { x: 0, y: 360 + 160 + LAYER_GAP, w: 600, h: 160 });
  ed.undo();
  assert.equal(ed.doc.nodes.has(n.id), false, 'one undo step');
});

test('resizing a layer keeps its stack aligned and makes room', async () => {
  const ed = await editor();
  ed.setSelection(['biz']);
  // Bottom-right corner: 100 wider, 60 taller.
  drag(ed, { x: 600, y: 340 }, 100, 60);
  assert.deepEqual(rect(ed, 'biz'), { x: 0, y: 180, w: 700, h: 220 });
  assert.deepEqual(rect(ed, 'ui'), { x: 0, y: 0, w: 700, h: 160 }, 'the layer above takes the new width');
  assert.deepEqual(rect(ed, 'data'), { x: 0, y: 420, w: 700, h: 160 }, 'the layer below moves down');
  assert.equal(ed.doc.nodes.get('db').y, 450, 'with its contents');
  ed.undo();
  assert.deepEqual(rect(ed, 'data'), { x: 0, y: 360, w: 600, h: 160 }, 'one undo step');

  // It cannot get narrower than the contents of any layer in the stack.
  ed.doc.transact('move', () => ed.doc.moveBy(['db'], 300, 0));
  ed.setSelection(['ui']);
  drag(ed, { x: 600, y: 80 }, -400, 0);
  const right = ed.doc.nodes.get('db').x + ed.doc.nodes.get('db').w + ed.insets({ type: 'layer' }).right;
  for (const id of ['ui', 'biz', 'data']) assert.equal(rect(ed, id).w, right, id);
});

test('a layer grown by its contents or collapsed takes its stack along; fitting one resizes it alone', async () => {
  const ed = await editor();
  ed.doc.transact('move', () => {
    ed.doc.moveBy(['web'], 500, 0);
    ed.fitContainers(['web']);
  });
  const w = rect(ed, 'ui').w;
  assert.ok(w > 600);
  assert.deepEqual(['biz', 'data'].map((id) => rect(ed, id).w), [w, w]);

  const sides = (id) => [rect(ed, id).x, rect(ed, id).w];
  ed.toggleCollapse(['biz']);
  assert.deepEqual(sides('biz'), sides('ui'), 'a collapsed layer is still a band');
  assert.equal(rect(ed, 'data').y - (rect(ed, 'biz').y + rect(ed, 'biz').h), LAYER_GAP);
  ed.toggleCollapse(['biz']);

  const size = (id) => ({ x: rect(ed, id).x, w: rect(ed, id).w, h: rect(ed, id).h });
  const others = [size('ui'), size('data')];
  ed.fitToContent(['biz']);
  const ins = ed.insets({ type: 'layer' }), core = rect(ed, 'core');
  assert.deepEqual(rect(ed, 'biz'), { x: core.x - ins.left, y: core.y - ins.top, w: core.w + ins.left + ins.right, h: core.h + ins.top + ins.bottom }, 'it wraps its own contents');
  assert.deepEqual([size('ui'), size('data')], others, 'the layers above and below keep their size');
  assert.equal(rect(ed, 'data').y - (rect(ed, 'biz').y + rect(ed, 'biz').h), LAYER_GAP, 'the gap below is kept');
  assert.equal(rect(ed, 'biz').y - (rect(ed, 'ui').y + rect(ed, 'ui').h), LAYER_GAP, 'the gap above is kept');
});

test('a layer dragged within its stack takes the place it is dropped at', async () => {
  const ed = await editor();
  ed.setSelection(['data']);
  // Grab persistence by its spine and drop it over presentation.
  drag(ed, { x: 20, y: 440 }, 0, -420);
  const order = ['ui', 'biz', 'data'].sort((a, b) => rect(ed, a).y - rect(ed, b).y);
  assert.deepEqual(order, ['data', 'ui', 'biz']);
  assert.equal(ed.doc.nodes.get('data').parent ?? null, null, 'not nested into the layer it was dropped on');
  assert.deepEqual(order.map((id) => rect(ed, id).y), [0, 180, 360]);
  assert.deepEqual(order.map((id) => rect(ed, id).x), [0, 0, 0]);
});

test('auto layout stacks layers in their order, equally wide, with what feeds them above', () => {
  const doc = new DiagramDocument(architectureSchema);
  threeLayers(doc);
  doc.addNode({ id: 'user', type: 'actor', label: 'User', x: 900, y: 900 });
  doc.addNode({ id: 'mail', type: 'external', label: 'Mail', x: 0, y: 900 });
  doc.addEdge({ id: 'a', source: 'user', target: 'web' });
  doc.addEdge({ id: 'b', source: 'orders', target: 'mail' });
  const r = layoutHierarchy(doc, { direction: 'LR' });
  const [ui, biz, data] = ['ui', 'biz', 'data'].map((id) => r.get(id));
  assert.ok(ui.w === biz.w && biz.w === data.w && ui.x === biz.x && biz.x === data.x);
  assert.equal(biz.y - (ui.y + ui.h), LAYER_GAP);
  assert.equal(data.y - (biz.y + biz.h), LAYER_GAP);
  assert.ok(r.get('user').y + r.get('user').h < ui.y, 'the user is above the stack');
  assert.ok(r.get('mail').x >= ui.x + ui.w, 'the rest is beside it');
  const web = r.get('web');
  assert.ok(web.x >= ui.x + architectureSchema.nodeTypes.layer.spine, 'contents clear the spine');
});

test('layers survive a round trip through sanitizeDiagram', () => {
  const doc = new DiagramDocument(architectureSchema);
  threeLayers(doc);
  const clean = sanitizeDiagram(JSON.parse(JSON.stringify(doc.toJSON())), architectureSchema);
  assert.deepEqual(clean.nodes.filter((n) => n.type === 'layer').map((n) => n.label), ['Presentation', 'Business', 'Persistence']);
});

test('wrapping elements in a layer puts the new layer into the stack over or under it', async () => {
  const ed = await editor();
  ed.doc.transact('setup', () => {
    ed.doc.addNode({ id: 'cdn', type: 'service', label: 'CDN', x: 100, y: 700 });
    ed.doc.addNode({ id: 'far', type: 'service', label: 'Far', x: 640, y: 700 });
  }, { history: false });
  ed.setSelection(['cdn', 'far']);
  ed.run('arrange.layer');
  const box = ed.doc.nodes.get(ed.doc.nodes.get('cdn').parent);
  assert.equal(box.type, 'layer');
  assert.equal(ed.doc.nodes.get('far').parent, box.id);
  assert.equal(box.y, rect(ed, 'data').y + rect(ed, 'data').h + LAYER_GAP, 'flush under the stack');
  const far = ed.doc.nodes.get('far');
  assert.ok(box.x + box.w >= far.x + far.w, 'wide enough for its contents');
  for (const id of ['ui', 'biz', 'data']) assert.deepEqual([rect(ed, id).x, rect(ed, id).w], [box.x, box.w], 'the stack takes its width');
  ed.undo();
  assert.equal(ed.doc.nodes.get('cdn').parent ?? null, null, 'one undo step');
  assert.equal(rect(ed, 'ui').w, 600);
});

test('part of a layer wrapped in a layer becomes the next layer down, and layers are never wrapped', async () => {
  const ed = await editor();
  ed.setSelection(['core']);
  ed.run('arrange.layer');
  const box = ed.doc.nodes.get(ed.doc.nodes.get('core').parent);
  assert.equal(box.type, 'layer');
  assert.equal(box.parent ?? null, null, 'layers stack, they do not nest');
  assert.equal(box.y, rect(ed, 'biz').y + rect(ed, 'biz').h + LAYER_GAP, 'right under the layer it came from');
  assert.equal(rect(ed, 'data').y, box.y + box.h + LAYER_GAP, 'the layers below make room');
  assert.deepEqual([box.x, box.w], [0, 600]);
  const core = ed.doc.nodes.get('core'), orders = ed.doc.nodes.get('orders');
  assert.ok(core.y > box.y && core.y + core.h < box.y + box.h, 'its contents came along');
  assert.ok(orders.y > core.y, 'and theirs');
  ed.setSelection(['ui', 'web']);
  assert.equal(ed.commands.get('arrange.layer').enabled(), false);
});
