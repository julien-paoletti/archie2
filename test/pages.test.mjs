import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Editor } from '../src/editor/editor.js';
import { sanitizeDiagram } from '../src/engine/schema.js';
import { architectureSchema, sampleDiagram } from '../src/domain/architecture.js';

function editor() {
  const ed = new Editor({ schema: architectureSchema });
  ed.resize(1400, 900);
  ed.load(sampleDiagram(), { fit: false });
  ed.autoLayout({ history: false, animate: false, fit: false });
  return ed;
}
const names = (ed) => ed.pages.list.map((p) => p.name);

test('a document starts with one page and saves as a plain diagram', () => {
  const ed = editor();
  assert.deepEqual(names(ed), ['Page 1']);
  const json = ed.toJSON();
  assert.equal(json.pages, undefined);
  assert.equal(json.nodes.length, sampleDiagram().nodes.length);
});

test('a new page is empty, shown at once, and the first one is kept as it was', () => {
  const ed = editor();
  const [first] = ed.pages.list;
  const events = [];
  ed.on('pages', (e) => events.push(e.edit));
  const id = ed.pages.add();
  assert.deepEqual(names(ed), ['Page 1', 'Page 2']);
  assert.equal(ed.pages.current, id);
  assert.equal(ed.doc.nodes.size, 0);
  ed.createNode('service', { x: 0, y: 0 }, { label: 'Billing' });
  ed.pages.open(first.id);
  assert.ok(ed.doc.nodes.has('orders'), 'back on the sample');
  assert.equal(ed.doc.flows.size, 1, 'with its flows');
  assert.deepEqual(events, [true, false], 'adding is an edit, switching is not');
  const json = ed.toJSON();
  assert.deepEqual(json.pages.map((p) => [p.name, p.nodes.length]), [['Page 1', sampleDiagram().nodes.length], ['Page 2', 1]]);
  assert.equal(json.page, first.id);
});

test('each page keeps its own undo history, camera and open view', () => {
  const ed = editor();
  const [first] = ed.pages.list;
  ed.doc.transact('Rename', () => ed.doc.update('orders', { label: 'Orders v2' }));
  ed.openView('platform', { animate: false });
  ed.camera.set({ x: 120, y: -40, zoom: 0.5 });
  const second = ed.pages.add();
  assert.equal(ed.history.canUndo, false, 'a new page has nothing to undo');
  assert.equal(ed.viewRoot, null);
  ed.createNode('service', { x: 0, y: 0 });
  ed.undo();
  assert.equal(ed.doc.nodes.size, 0);
  ed.pages.open(first.id);
  assert.equal(ed.viewRoot, 'platform');
  assert.deepEqual([ed.camera.x, ed.camera.y, ed.camera.zoom], [120, -40, 0.5]);
  ed.undo();
  assert.equal(ed.doc.getNode('orders').label, 'Order Service');
  ed.pages.open(second);
  assert.equal(ed.history.canRedo, true, 'and what was undone there can still be redone');
  ed.redo();
  assert.equal(ed.doc.nodes.size, 1);
});

test('pages are renamed, reordered, duplicated, removed and restored', () => {
  const ed = editor();
  const [first] = ed.pages.list;
  const b = ed.pages.add({ name: '  Deployment  ' });
  ed.createNode('server', { x: 0, y: 0 }, { label: 'Host' });
  const c = ed.pages.duplicate();
  assert.deepEqual(names(ed), ['Page 1', 'Deployment', 'Deployment copy']);
  assert.equal(ed.doc.nodes.size, 1, 'the copy holds the same things');
  ed.pages.rename(c, 'Staging');
  ed.pages.rename(c, '   ');
  ed.pages.move(c, 0);
  assert.deepEqual(names(ed), ['Staging', 'Page 1', 'Deployment']);
  ed.pages.step(1);
  assert.equal(ed.pages.current, first.id);
  assert.equal(ed.pages.canStep(-1), true);

  ed.pages.open(b);
  ed.undo();
  const removed = ed.pages.remove();
  assert.deepEqual(names(ed), ['Staging', 'Page 1']);
  assert.equal(ed.pages.current, first.id, 'the page before it is shown');
  ed.pages.restore(removed);
  assert.deepEqual(names(ed), ['Staging', 'Page 1', 'Deployment']);
  assert.equal(ed.pages.current, b);
  ed.redo();
  assert.equal(ed.doc.nodes.size, 1, 'restored with its undo history');

  ed.pages.remove(c);
  ed.pages.remove(first.id);
  assert.equal(ed.pages.remove(), null, 'the last page stays');
  assert.deepEqual(names(ed), ['Deployment']);
  assert.equal(ed.toJSON().pages.length, 1, 'a named page is saved as a page');
});

test('a document with pages survives saving, sanitizing and loading', () => {
  const ed = editor();
  ed.pages.add({ name: 'Deployment' });
  ed.createNode('server', { x: 40, y: 40 }, { label: 'Host' });
  ed.camera.set({ x: 5, y: 6, zoom: 2 });
  const saved = JSON.parse(JSON.stringify({ title: 'Shop', ...ed.toJSON({ state: true }) }));
  assert.equal(JSON.parse(JSON.stringify(ed.toJSON())).pages[1].camera, undefined, 'files carry no camera');

  const clean = sanitizeDiagram(saved, architectureSchema);
  assert.equal(clean.title, 'Shop');
  const other = new Editor({ schema: architectureSchema });
  other.resize(1400, 900);
  other.load(clean);
  assert.deepEqual(names(other), ['Page 1', 'Deployment']);
  assert.equal(other.pages.current, ed.pages.current, 'opens on the page it was saved on');
  assert.equal(other.doc.nodes.size, 1);
  assert.deepEqual([other.camera.x, other.camera.y, other.camera.zoom], [5, 6, 2]);
  assert.equal(other.pages.empty, false);
  other.pages.step(-1);
  assert.ok(other.doc.nodes.has('orders') && other.doc.flows.size === 1);
  assert.deepEqual(other.toJSON().pages.map((p) => p.nodes.length), saved.pages.map((p) => p.nodes.length));
});

test('sanitizeDiagram repairs pages: ids, names, the page shown, junk', () => {
  const out = sanitizeDiagram({
    page: 'nope',
    pages: [
      { id: 'a', name: 'One', nodes: [{ id: 'x' }], edges: [{ id: 'e', source: 'x', target: 'ghost' }] },
      'junk',
      { id: 'a', name: 7, nodes: [] },
      { name: '', nodes: [{ id: 'x', type: 'nope' }] },
      { id: 'c', name: 'No elements' },
    ],
  }, architectureSchema);
  assert.deepEqual(out.pages.map((p) => [p.id, p.name, p.nodes.length]), [['a', 'One', 1], ['page2', '7', 0], ['page3', 'Page 3', 1]]);
  assert.equal(out.page, 'a', 'an unknown page falls back to the first');
  assert.equal(out.pages[0].edges.length, 0);
  assert.equal(out.pages[2].nodes[0].type, 'component');
  assert.throws(() => sanitizeDiagram({ pages: [{ name: 'x' }] }, architectureSchema), /not an Archie diagram/);
});

test('viewing only: pages can be turned, not changed', () => {
  const ed = editor();
  const [first] = ed.pages.list;
  const second = ed.pages.add();
  ed.setReadOnly(true);
  assert.equal(ed.pages.add(), null);
  assert.equal(ed.pages.remove(), null);
  ed.pages.rename(second, 'Nope');
  ed.pages.move(second, 0);
  assert.deepEqual(names(ed), ['Page 1', 'Page 2']);
  ed.keyDown({ key: 'PageUp', code: 'PageUp' });
  assert.equal(ed.pages.current, first.id, 'Page Up still turns the page');
  assert.ok(ed.doc.nodes.has('orders'));
});

test('a template fills the page on show and leaves the others alone', () => {
  const ed = editor();
  ed.pages.add();
  ed.pages.fill({ nodes: [{ id: 'a', type: 'service', label: 'A' }], edges: [] });
  assert.equal(ed.doc.nodes.size, 1);
  assert.equal(ed.history.canUndo, false);
  ed.pages.step(-1);
  assert.ok(ed.doc.nodes.has('orders'));
});
