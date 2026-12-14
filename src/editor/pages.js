import { uid } from '../engine/document.js';

/** What the only page of a new document is called; a document that is just that saves without pages. */
export const FIRST_PAGE = 'Page 1';
const NAME_MAX = 100;

/**
 * Pages: several diagrams in one document, shown as tabs. The editor's document holds the
 * page on show; the others wait here as JSON, each with its own camera, open view and undo
 * history. Adding, renaming, ordering and removing pages are not undoable steps (`remove`
 * hands the page back so it can be restored). Every change emits `pages` on the editor,
 * `{ edit }` telling whether the document changed or only the page on show. DOM-free.
 */
export class Pages {
  /** { id, name, content, camera, view, history }: the last four are only current for pages not on show. */
  #list = [];
  #current = null;

  constructor(ed) {
    this.ed = ed;
    this.#current = this.#page({ name: FIRST_PAGE });
    this.#list = [this.#current];
  }

  /** The pages in tab order: [{ id, name }]. */
  get list() {
    return this.#list.map(({ id, name }) => ({ id, name }));
  }

  get count() { return this.#list.length; }
  get current() { return this.#current.id; }
  get name() { return this.#current.name; }

  #page({ id = uid('p'), name, content = null, camera = null, view = null }) {
    return { id, name, content, camera, view, history: undefined };
  }

  #find(id) {
    return this.#list.find((p) => p.id === id);
  }

  #freshName() {
    const taken = new Set(this.#list.map((p) => p.name));
    let n = this.#list.length + 1;
    while (taken.has(`Page ${n}`)) n++;
    return `Page ${n}`;
  }

  // ───────────────────────────── moving between pages

  /** Show a page. The one left keeps its camera, its open view and its undo history. */
  open(id) {
    if (!this.#go(this.#find(id))) return;
    this.#changed(false);
  }

  /** The next (1) or previous (-1) tab. */
  step(delta) {
    this.open(this.#list[this.#list.indexOf(this.#current) + delta]?.id);
  }

  canStep(delta) {
    return !!this.#list[this.#list.indexOf(this.#current) + delta];
  }

  #go(next) {
    if (!next || next === this.#current) return false;
    this.#stash();
    this.#current = next;
    this.#show();
    return true;
  }

  /** Put the page on show away: from here on its content is the JSON kept in the list. */
  #stash() {
    const { ed } = this, { x, y, zoom } = ed.camera;
    ed.cancelGesture();
    // A name being typed belongs to this page: keep it.
    ed.emit('commit-edit');
    ed.endEdit();
    Object.assign(this.#current, { content: ed.doc.toJSON(), camera: { x, y, zoom }, view: ed.viewRoot, history: ed.history.swap() });
  }

  /** Bring the current page into the document. Without a camera it is framed, unless `fit` is off. */
  #show({ fit = true } = {}) {
    const { ed } = this, p = this.#current;
    ed.cancelGesture();
    ed.endEdit();
    ed.doc.load(p.content ?? {});
    ed.history.swap(p.history);
    ed.setSelection([]);
    ed.showFlow(null);
    if (p.view != null && ed.canOpenView(p.view)) ed.doc.setScope(p.view);
    ed.emit('view', ed.viewRoot);
    if (p.camera) ed.camera.set(p.camera);
    else if (fit) ed.fitView({ animate: false });
    // The document and the history are the truth now.
    Object.assign(p, { content: null, camera: null, view: null, history: undefined });
  }

  // ───────────────────────────── editing the list

  /** A new page after the current one (or at `index`), shown at once. `content`: a diagram to start from. */
  add({ name = this.#freshName(), content = null, index = this.#list.indexOf(this.#current) + 1 } = {}) {
    if (this.ed.readOnly) return null;
    const page = this.#page({ name: this.#clean(name) || this.#freshName(), content });
    this.#list.splice(Math.max(0, Math.min(index, this.#list.length)), 0, page);
    this.#go(page);
    this.#changed(true);
    return page.id;
  }

  /** A copy of a page, right after it. */
  duplicate(id = this.current) {
    const p = this.#find(id);
    if (!p || this.ed.readOnly) return null;
    const content = p === this.#current ? this.ed.doc.toJSON() : structuredClone(p.content);
    return this.add({ name: `${p.name} copy`, content, index: this.#list.indexOf(p) + 1 });
  }

  rename(id, name) {
    const p = this.#find(id), next = this.#clean(name);
    if (!p || !next || next === p.name || this.ed.readOnly) return;
    p.name = next;
    this.#changed(true);
  }

  /** Put a page at another place among the tabs. */
  move(id, index) {
    const from = this.#list.findIndex((p) => p.id === id);
    const to = Math.max(0, Math.min(index, this.#list.length - 1));
    if (from < 0 || from === to || this.ed.readOnly) return;
    this.#list.splice(to, 0, ...this.#list.splice(from, 1));
    this.#changed(true);
  }

  /**
   * Remove a page (never the last one); its neighbour is shown instead. Returns what
   * `restore` needs to bring it back, undo history included (also sent as `removed` with
   * the `pages` event, so the app can offer it).
   */
  remove(id = this.current) {
    const index = this.#list.findIndex((p) => p.id === id);
    if (index < 0 || this.#list.length < 2 || this.ed.readOnly) return null;
    const page = this.#list[index];
    if (page === this.#current) this.#go(this.#list[index + 1] ?? this.#list[index - 1]);
    this.#list.splice(index, 1);
    const removed = { page, index, name: page.name };
    this.#changed(true, { removed });
    return removed;
  }

  /** Bring back a removed page, where it was, and show it. */
  restore({ page, index }) {
    if (this.#list.includes(page) || this.ed.readOnly) return;
    this.#list.splice(Math.min(index, this.#list.length), 0, page);
    this.#go(page);
    this.#changed(true);
  }

  /** Replace what the page on show holds (a template dropped on an empty page). Not undoable; the caller frames it. */
  fill(content) {
    if (this.ed.readOnly) return;
    Object.assign(this.#current, { content, camera: null, view: null, history: undefined });
    this.#show({ fit: false });
    this.#changed(true);
  }

  #clean(name) {
    return String(name ?? '').trim().slice(0, NAME_MAX);
  }

  // ───────────────────────────── persistence

  /** Whether no page holds anything. */
  get empty() {
    return this.#list.every((p) => (p === this.#current ? this.ed.doc.nodes.size === 0 : !p.content?.nodes?.length));
  }

  /**
   * Replace everything with a document: `{ pages: [{ id, name, nodes, edges, flows }], page }`,
   * or a single diagram `{ nodes, edges, flows }`. A page's `camera` and `view` are restored
   * with it. `fit: false` leaves the camera alone for the page shown first (the caller frames it).
   */
  load(json = {}, { fit = true } = {}) {
    const pages = Array.isArray(json.pages) && json.pages.length ? json.pages : [{ ...json, id: undefined, name: FIRST_PAGE }];
    const ids = new Set();
    this.#list = pages.map((p, i) => {
      const id = p.id != null && !ids.has(p.id) ? p.id : uid('p');
      ids.add(id);
      return this.#page({
        id, name: this.#clean(p.name) || `Page ${i + 1}`, content: { nodes: p.nodes, edges: p.edges, flows: p.flows },
        camera: p.camera ?? null, view: p.view ?? null,
      });
    });
    this.#current = this.#find(json.page) ?? this.#list[0];
    this.ed.history.swap();
    this.#show({ fit });
    this.#changed(false);
  }

  /**
   * The whole document. One page that was never named is written as a plain diagram, as
   * before pages existed. `state` adds each page's camera and open view (for autosave).
   */
  toJSON({ state = false } = {}) {
    const { ed } = this, head = { format: 'archie', version: 1 };
    const page = (p) => {
      const live = p === this.#current;
      const { nodes = [], edges = [], flows = [] } = live ? ed.doc.toJSON() : p.content ?? {};
      const camera = live ? { x: ed.camera.x, y: ed.camera.y, zoom: ed.camera.zoom } : p.camera;
      const view = live ? ed.viewRoot : p.view;
      return {
        nodes, edges, ...(flows.length ? { flows } : {}),
        ...(state && camera ? { camera } : {}), ...(state && view != null ? { view } : {}),
      };
    };
    if (this.#list.length === 1 && this.#current.name === FIRST_PAGE) return { ...head, ...page(this.#current) };
    return { ...head, pages: this.#list.map((p) => ({ id: p.id, name: p.name, ...page(p) })), page: this.#current.id };
  }

  #changed(edit, more = {}) {
    this.ed.emit('pages', { edit, ...more });
    this.ed.invalidate();
  }
}
