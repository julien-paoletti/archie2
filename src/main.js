import { Editor } from './editor/editor.js';
import { CanvasRenderer } from './render/canvas-renderer.js';
import { themes } from './render/theme.js';
import { Emitter } from './engine/emitter.js';
import { center, overlaps } from './engine/geometry.js';
import { architectureSchema, icons, palette, sampleDiagram } from './domain/architecture.js';
import { bindInput } from './ui/input.js';
import { createGrid } from './ui/grid.js';
import { createLabelEditor } from './ui/label-editor.js';
import { createBreadcrumb, createDock, createFlowPlayer, createHints, createMinimap, createPresentBar, createToaster, createTopBar, createViewControls } from './ui/chrome.js';
import { flowToMermaidSequence } from './domain/formats/sequence.js';
import { createInspector, createSelectionBar } from './ui/inspector.js';
import { createHoverCard } from './ui/hovercard.js';
import { createPageTabs } from './ui/pages.js';
import { createChecks } from './ui/checks.js';
import { createCommandPalette, createContextMenu, createHelp, createImportDialog, createTemplatePicker } from './ui/overlays.js';
import { templates } from './domain/templates.js';
import { extractMermaid, fromMermaid, looksLikeMermaid, toMermaid } from './domain/formats/mermaid.js';
import { toPlantUML } from './domain/formats/plantuml.js';
import { toStructurizr } from './domain/formats/structurizr.js';
import { toMarkdown } from './domain/formats/markdown.js';
import { isEditable, plural } from './ui/dom.js';
import * as files from './ui/files.js';
import { decodeDiagram, encodeDiagram, parseShareHash } from './ui/share.js';
import { sanitizeDiagram } from './engine/schema.js';

const TEXT_FORMATS = {
  mermaid: { name: 'Mermaid', ext: 'mmd', build: toMermaid },
  plantuml: { name: 'PlantUML', ext: 'puml', build: toPlantUML },
  structurizr: { name: 'Structurizr DSL', ext: 'dsl', build: toStructurizr },
  markdown: { name: 'Markdown catalog', ext: 'md', build: toMarkdown },
};

const DOC_KEY = 'archie:document';
/** The diagram a shared link (or a broken save) replaced, kept until the next replacement. */
const BACKUP_KEY = 'archie:backup';
const PREFS_KEY = 'archie:prefs';
const SETTING_KEYS = ['snapToGrid', 'snapToObjects', 'showGrid', 'layoutDirection'];

/** Whether saved diagram JSON holds anything, on any page. */
const hasContent = (json) => (json?.pages ?? [json]).some((p) => p?.nodes?.length > 0);

const read = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
};
const write = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or disabled: the diagram still works, it just won't persist.
  }
};

const prefs = read(PREFS_KEY) ?? {};
const stage = document.getElementById('stage');
const canvas = document.getElementById('canvas');
const root = document.getElementById('ui');

const editor = new Editor({
  schema: architectureSchema,
  settings: Object.fromEntries(SETTING_KEYS.filter((k) => k in (prefs.settings ?? {})).map((k) => [k, prefs.settings[k]])),
});

/** Application shell state (theme, panels, file I/O). The editor itself stays UI-agnostic. */
class App extends Emitter {
  title = 'Untitled architecture';
  theme = prefs.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  inspectorOpen = prefs.inspectorOpen ?? innerWidth > 1100;
  minimapOpen = prefs.minimapOpen ?? true;
  /** The file this diagram is bound to (File System Access API), and whether it has unsaved changes. */
  fileHandle = null;
  fileDirty = false;
  /** Presenting: read-only, chrome hidden. A view-only link presents and never autosaves. */
  presenting = false;
  viewOnly = false;

  get colors() { return themes[this.theme]; }
  get fileName() { return this.fileHandle?.name ?? null; }
  /** What an export of the page on show is called: the title, with the page's name when there are several. */
  get exportTitle() { return editor.pages.count > 1 ? `${this.title} — ${editor.pages.name}` : this.title; }
  get canSaveInPlace() { return files.supported; }

  bindFile(handle, { dirty = false } = {}) {
    this.fileHandle = handle;
    this.fileDirty = !!handle && dirty;
    files.rememberHandle(handle);
    this.emit('file');
    scheduleSave();
  }

  markDirty() {
    if (!this.fileHandle || this.fileDirty) return;
    this.fileDirty = true;
    this.emit('file');
  }

  savePrefs() {
    write(PREFS_KEY, {
      theme: this.theme, inspectorOpen: this.inspectorOpen, minimapOpen: this.minimapOpen,
      settings: Object.fromEntries(SETTING_KEYS.map((k) => [k, editor.settings[k]])),
    });
  }

  setTitle(t, { edit = true } = {}) {
    this.title = t;
    this.emit('title', t);
    document.title = `${t || 'Untitled'} — Archie`;
    if (edit) this.markDirty();
    scheduleSave();
  }

  toggleTheme() {
    this.theme = this.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
    this.savePrefs();
    this.emit('change');
  }

  toggleInspector() {
    this.inspectorOpen = !this.inspectorOpen;
    this.savePrefs();
    this.emit('change');
  }

  toggleMinimap() {
    this.minimapOpen = !this.minimapOpen;
    this.savePrefs();
    this.emit('change');
  }

  /** Add a node from the dock: view center, nudged to the nearest free spot. */
  addNode(type) {
    const t = architectureSchema.nodeTypes[type];
    const c = center(editor.visibleRect());
    const spots = [];
    for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) spots.push([i, j]);
    spots.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
    let at = c;
    for (const [i, j] of spots) {
      const p = { x: c.x + i * (t.w + 40), y: c.y + j * (t.h + 40) };
      const r = { x: p.x - t.w / 2 - 12, y: p.y - t.h / 2 - 12, w: t.w + 24, h: t.h + 24 };
      const busy = editor.doc.index.query(r).some((id) => !editor.doc.isContainer(id) && overlaps(r, editor.doc.nodes.get(id)));
      if (!busy) {
        at = p;
        break;
      }
    }
    editor.createNode(type, at, { edit: true });
  }

  newDiagram() {
    const json = { title: this.title, ...editor.toJSON() };
    editor.load({ nodes: [] }, { fit: false });
    editor.camera.set({ x: -editor.camera.size.w / 2, y: -editor.camera.size.h / 2, zoom: 1 });
    this.setTitle('Untitled architecture', { edit: false });
    this.bindFile(null);
    if (hasContent(json)) toast('New diagram', { action: { label: 'Restore', run: () => restore(json) }, timeout: 6000, icon: 'file' });
  }

  loadSample() {
    this.#openModel(sampleDiagram(), 'E-commerce platform');
  }

  /** Start from a template; the diagram it replaces can be restored from the toast. */
  newFromTemplate(id) {
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    const json = editor.toJSON();
    const title = this.title;
    if (this.#openModel(t.build(), t.title) && hasContent(json)) toast(`New ${t.title.toLowerCase()}`, { action: { label: 'Restore', run: () => restore({ ...json, title }) }, timeout: 6000, icon: 'file' });
  }

  /**
   * Load a model without positions: lay it out and frame it. It becomes the document (true),
   * unless there are several pages and the one on show is empty: then it fills that page
   * and the others stay.
   */
  #openModel(model, title) {
    const fill = editor.pages.count > 1 && !editor.doc.nodes.size;
    if (fill) editor.pages.fill(model);
    else editor.load(model, { fit: false });
    editor.autoLayout({ history: false, animate: false, fit: false });
    editor.fitView({ animate: false });
    if (fill) {
      if (/^Page \d+$/.test(editor.pages.name)) editor.pages.rename(editor.pages.current, title);
      return false;
    }
    this.setTitle(title, { edit: false });
    this.bindFile(null);
    return true;
  }

  stressTest() {
    const nodes = [], edges = [];
    const kinds = ['component', 'service', 'database', 'queue'];
    const t0 = performance.now();
    for (let m = 0; m < 20; m++) {
      nodes.push({ id: `m${m}`, type: 'module', label: `Domain ${m + 1}` });
      for (let i = 0; i < 99; i++) {
        const type = kinds[i % 4];
        nodes.push({ id: `m${m}n${i}`, type, parent: `m${m}`, label: `${architectureSchema.nodeTypes[type].label} ${m + 1}.${i + 1}` });
        if (i > 0) edges.push({ source: `m${m}n${Math.floor(Math.random() * i)}`, target: `m${m}n${i}` });
      }
    }
    for (let k = 0; k < 40; k++) {
      const a = Math.floor(Math.random() * 20), b = (a + 1 + Math.floor(Math.random() * 3)) % 20;
      edges.push({ source: `m${a}n${Math.floor(Math.random() * 99)}`, target: `m${b}n${Math.floor(Math.random() * 99)}`, type: 'async' });
    }
    editor.load({ nodes, edges }, { fit: false });
    editor.autoLayout({ history: false, animate: false, fit: false });
    editor.fitView({ animate: false });
    this.setTitle('Stress test', { edit: false });
    this.bindFile(null);
    toast(`${nodes.length.toLocaleString()} nodes, ${edges.length.toLocaleString()} links laid out in ${Math.round(performance.now() - t0)} ms`, { icon: 'zap' });
  }

  #serialize() {
    return JSON.stringify({ title: this.title, ...editor.toJSON() }, null, 2);
  }

  #download() {
    download(new Blob([this.#serialize()], { type: 'application/json' }), `${slug(this.title)}.archie.json`);
  }

  /** Save: write back into the current file; the first time (or without the API) ask / download. */
  async save() {
    if (!files.supported) return this.#download();
    if (!this.fileHandle) return this.saveAs();
    try {
      await files.writeFile(this.fileHandle, this.#serialize());
      this.fileDirty = false;
      this.emit('file');
      scheduleSave();
      toast(`Saved to ${this.fileName}`, { icon: 'download', timeout: 2200 });
    } catch (err) {
      toast(`Could not save to ${this.fileName}: ${err.message}`, {
        icon: 'x', timeout: 7000, action: { label: 'Save as…', run: () => this.saveAs() },
      });
    }
  }

  /** Save as: pick a new file, which becomes the current one. */
  async saveAs() {
    if (!files.supported) return this.#download();
    try {
      const handle = await files.pickSave(this.fileName ?? `${slug(this.title)}.archie.json`, this.fileHandle ?? undefined);
      if (!handle) return;
      this.bindFile(handle);
      await this.save();
    } catch (err) {
      toast(`Could not save: ${err.message}`, { icon: 'x', timeout: 5000 });
    }
  }

  async openFile() {
    if (!files.supported) {
      const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
      input.onchange = () => input.files[0] && openJSONFile(input.files[0]);
      input.click();
      return;
    }
    try {
      const handle = await files.pickOpen(this.fileHandle ?? undefined);
      if (handle) await openJSONFile(await handle.getFile(), handle);
    } catch (err) {
      toast(`Could not open the file: ${err.message}`, { icon: 'x', timeout: 5000 });
    }
  }

  // Exports cover the selection when there is one (see editor.exportScope), else everything shown.
  async exportPNG() {
    const only = editor.exportScope();
    const blob = await renderer.exportImage({ scale: 2, only });
    if (!blob) return toast('Nothing to export yet', { icon: 'image' });
    download(blob, `${slug(this.exportTitle)}.png`);
    if (only) toast('Exported the selection as PNG', { icon: 'image' });
  }

  /**
   * A WebP: a fraction of the PNG's size. Lossy at 0.92 reads the same as the PNG, even
   * magnified (quality 1 would be lossless, but larger than the PNG).
   */
  async exportWebP() {
    const only = editor.exportScope();
    const blob = await renderer.exportImage({ scale: 2, only, type: 'image/webp', quality: 0.92 });
    if (!blob) return toast('Nothing to export yet', { icon: 'image' });
    // Browsers that cannot encode WebP (older Safari) silently hand back a PNG.
    if (blob.type !== 'image/webp') {
      return toast('This browser cannot save WebP images', { icon: 'x', timeout: 5000, action: { label: 'Export PNG', run: () => this.exportPNG() } });
    }
    download(blob, `${slug(this.exportTitle)}.webp`);
    if (only) toast('Exported the selection as WebP', { icon: 'image' });
  }

  /** The diagram (or the selection) as a PNG image on the clipboard, ready to paste into a doc or a chat. */
  async copyPNG() {
    if (!editor.doc.nodes.size) return toast('Nothing to copy yet', { icon: 'image' });
    try {
      if (!navigator.clipboard?.write || !globalThis.ClipboardItem) throw new Error('this browser cannot copy images');
      const only = editor.exportScope();
      // Hand over the pending blob: Safari only accepts a write started within the key press or click.
      const png = renderer.exportImage({ scale: 2, only }).then((blob) => blob ?? Promise.reject(new Error('nothing to copy')));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      toast(`Copied ${only ? 'the selection ' : ''}as PNG`, { icon: 'copy' });
    } catch (err) {
      toast(`Could not copy the image: ${err.message}`, { icon: 'x', timeout: 5000, action: { label: 'Export PNG', run: () => this.exportPNG() } });
    }
  }

  exportSVG() {
    const only = editor.exportScope();
    const svg = renderer.exportSVG({ only });
    if (!svg) return toast('Nothing to export yet', { icon: 'image' });
    download(new Blob([svg], { type: 'image/svg+xml' }), `${slug(this.exportTitle)}.svg`);
    if (only) toast('Exported the selection as SVG', { icon: 'image' });
  }

  /** The diagram (or the selection) as text: 'mermaid' | 'plantuml' | 'structurizr' | 'markdown'. */
  textOf(format, doc = editor.exportDocument()) {
    const opts = { title: this.exportTitle, direction: editor.settings.layoutDirection };
    return TEXT_FORMATS[format].build(doc, opts);
  }

  exportText(format) {
    const doc = editor.exportDocument();
    if (!doc.nodes.size) return toast('Nothing to export yet', { icon: 'file' });
    const f = TEXT_FORMATS[format];
    download(new Blob([this.textOf(format, doc)], { type: 'text/plain' }), `${slug(this.exportTitle)}.${f.ext}`);
    if (doc !== editor.doc) toast(`Exported the selection as ${f.name}`, { icon: 'file' });
  }

  async copyText(format) {
    try {
      const doc = editor.exportDocument();
      await navigator.clipboard.writeText(this.textOf(format, doc));
      toast(`Copied ${doc !== editor.doc ? 'the selection ' : ''}as ${TEXT_FORMATS[format].name}`, { icon: 'copy' });
    } catch (err) {
      toast(`Could not copy: ${err.message}`, { icon: 'x', timeout: 5000 });
    }
  }

  /** Mermaid flowchart text → elements: added to this diagram, or opened as a new one. */
  importMermaid(text, { replace = false } = {}) {
    const model = fromMermaid(text);
    if (!model.nodes.length) throw new Error('No elements in that flowchart');
    if (replace) {
      const json = editor.toJSON(), title = this.title;
      if (this.#openModel(model, 'Imported diagram') && hasContent(json)) toast('Imported as a new diagram', { action: { label: 'Restore', run: () => restore({ ...json, title }) }, timeout: 6000, icon: 'upload' });
    } else {
      const top = editor.importModel(model);
      toast(`Imported ${plural(model.nodes.length, 'element')} and ${plural(model.edges.length, 'link')}`, { icon: 'upload', action: { label: 'Undo', run: () => editor.undo() } });
      return top;
    }
  }

  openImport() { importDialog.open(); }

  hasBackup() { return hasContent(read(BACKUP_KEY)); }

  /** Bring back the diagram a shared link replaced (the current one becomes the backup). */
  restoreBackup() {
    const backup = read(BACKUP_KEY);
    if (!hasContent(backup)) return;
    write(BACKUP_KEY, { title: this.title, ...editor.toJSON() });
    try {
      restore(backup);
      toast(`Restored ${backup.title || 'your diagram'}`, { icon: 'undo', action: { label: 'Undo', run: () => this.restoreBackup() } });
    } catch (err) {
      toast(`Could not restore: ${err.message}`, { icon: 'x', timeout: 6000 });
    }
  }

  /** A flow as a Mermaid sequence diagram, on the clipboard. */
  async copyFlowSequence(id) {
    try {
      await navigator.clipboard.writeText(flowToMermaidSequence(editor.doc, id));
      toast('Sequence diagram copied (Mermaid)', { icon: 'copy' });
    } catch (err) {
      toast(`Could not copy: ${err.message}`, { icon: 'x', timeout: 5000 });
    }
  }

  /** Present: the diagram alone, read-only, framed. A view-only link can't leave it (Edit a copy instead). */
  present(on = !this.presenting) {
    if (on === this.presenting || (!on && this.viewOnly)) return;
    this.presenting = on;
    editor.setReadOnly(on);
    document.documentElement.classList.toggle('presenting', on);
    this.emit('change');
    editor.setSelection([]);
    editor.fitView();
  }

  /** From a view-only link: keep the diagram as your own, editable (your previous one can be restored). */
  editCopy() {
    this.viewOnly = false;
    history.replaceState(null, '', location.pathname + location.search);
    this.present(false);
    keepAsOwn('Now editing your copy');
  }

  /** Copy a link that carries the whole diagram (`view`: opens read-only, presenting). */
  async shareLink(mode = 'edit') {
    if (editor.pages.empty) return toast('Nothing to share yet', { icon: 'link' });
    try {
      const code = await encodeDiagram({ title: this.title, ...editor.toJSON() });
      const url = `${location.origin}${location.pathname}#${mode === 'view' ? 'v' : 'd'}=${code}`;
      if (url.length > 1_500_000) throw new Error('the diagram is too large for a link; save it as a file instead');
      await navigator.clipboard.writeText(url);
      const size = url.length < 10_000 ? `${url.length.toLocaleString()} characters` : `${Math.round(url.length / 1024)} KB`;
      toast(`${mode === 'view' ? 'View-only link' : 'Link'} copied (${size}). The diagram travels in the link; nothing is uploaded.`, { icon: 'link', timeout: 5000 });
    } catch (err) {
      toast(`Could not copy the link: ${err.message}`, { icon: 'x', timeout: 6000 });
    }
  }

  openTemplates() { templatePicker.open(); }
  openPalette() { palette_.open(); }
  openHelp() { help.open(); }
}

const app = new App();
const renderer = new CanvasRenderer(editor, canvas, { theme: themes[app.theme], icons });

function applyTheme() {
  document.documentElement.dataset.theme = app.theme;
  renderer.setTheme(themes[app.theme]);
}
applyTheme();

// Keep fit/zoom-to framing clear of the floating panels (presenting hides most of them).
const updateInsets = () => {
  // The inspector's width comes from CSS (and its breakpoints): measure it, plus its margins.
  const inspector = document.querySelector('.inspector');
  editor.camera.insets = app.presenting
    ? { top: 72, left: 24, right: 24, bottom: editor.pages.count > 1 ? 60 : 24 }
    : { top: 64, left: 64, right: app.inspectorOpen ? (inspector?.offsetWidth || 288) + 24 : 0, bottom: 58 };
};
app.on('change', updateInsets);
editor.on('pages', updateInsets);
addEventListener('resize', updateInsets);
updateInsets();

const resize = () => {
  const r = stage.getBoundingClientRect();
  renderer.resize(r.width, r.height);
};
new ResizeObserver(resize).observe(stage);
resize();

// Commands first: the UI built below reads the registry (help sheet, tooltips, menus).
const appCommands = [
  { id: 'app.palette', title: 'Command palette', group: 'View', keys: ['mod+k', '/'], run: () => app.openPalette() },
  { id: 'app.help', title: 'Keyboard shortcuts', group: 'View', keys: ['shift+?', '?'], run: () => app.openHelp() },
  { id: 'app.theme', title: 'Toggle dark mode', group: 'View', keys: ['shift+t'], run: () => app.toggleTheme() },
  { id: 'app.inspector', title: 'Toggle inspector', group: 'View', keys: ['i'], run: () => app.toggleInspector() },
  { id: 'app.minimap', title: 'Toggle minimap', group: 'View', keys: ['m'], run: () => app.toggleMinimap() },
  { id: 'file.new', title: 'New diagram', group: 'File', run: () => app.newDiagram() },
  { id: 'file.template', title: 'New from template…', group: 'File', run: () => app.openTemplates() },
  { id: 'file.open', title: 'Open…', group: 'File', keys: ['mod+o'], run: () => app.openFile() },
  { id: 'file.save', title: 'Save', group: 'File', keys: ['mod+s'], run: () => app.save() },
  { id: 'file.saveAs', title: 'Save as…', group: 'File', keys: ['mod+shift+s'], run: () => app.saveAs() },
  // `readOnly: true`: also available while presenting or viewing a shared diagram.
  { id: 'file.png', title: 'Export PNG', group: 'File', keys: ['mod+shift+e'], readOnly: true, run: () => app.exportPNG() },
  { id: 'file.webp', title: 'Export WebP', group: 'File', readOnly: true, run: () => app.exportWebP() },
  { id: 'file.copyPng', title: 'Copy as PNG', group: 'File', keys: ['mod+shift+c'], readOnly: true, run: () => app.copyPNG() },
  { id: 'file.svg', title: 'Export SVG', group: 'File', readOnly: true, run: () => app.exportSVG() },
  ...Object.entries(TEXT_FORMATS).map(([k, f]) => ({ id: 'file.' + k, title: `Export ${f.name}`, group: 'File', readOnly: true, run: () => app.exportText(k) })),
  { id: 'file.copyMermaid', title: 'Copy as Mermaid', group: 'File', readOnly: true, run: () => app.copyText('mermaid') },
  { id: 'file.share', title: 'Copy link to this diagram', group: 'File', run: () => app.shareLink('edit') },
  { id: 'file.shareView', title: 'Copy view-only link', group: 'File', readOnly: true, run: () => app.shareLink('view') },
  { id: 'view.present', title: 'Present (read-only)', group: 'View', keys: ['p'], run: () => app.present() },
  { id: 'file.import', title: 'Import from Mermaid…', group: 'File', run: () => app.openImport() },
  { id: 'file.restoreBackup', title: 'Restore the diagram a link replaced', group: 'File', run: () => app.restoreBackup(), enabled: () => app.hasBackup() },
  { id: 'file.sample', title: 'Load sample architecture', group: 'File', run: () => app.loadSample() },
  { id: 'debug.stress', title: 'Stress test: 2,000 nodes', group: 'File', run: () => app.stressTest() },
];
appCommands.forEach((c) => editor.registerCommand(c));

bindInput(editor, canvas);
createGrid(editor, stage);
createLabelEditor(editor, stage);
createTopBar(editor, app, root, { extras: [createChecks(editor)] });
createPresentBar(editor, app, root);
createFlowPlayer(editor, root);
createBreadcrumb(editor, root);
createDock(editor, app, root, icons);
createMinimap(editor, createViewControls(editor, app, root), app);
createHints(editor, createPageTabs(editor, root));
createInspector(editor, app, root, { icons, palette });
createSelectionBar(editor, app, root, { palette });
createHoverCard(editor, root, { icons });
updateInsets();
createContextMenu(editor, app, { icons });
const toast = createToaster(root);
const palette_ = createCommandPalette(editor, app, { icons });
const help = createHelp(editor);
const templatePicker = createTemplatePicker(app, { icons, templates });
const importDialog = createImportDialog(app, { extract: extractMermaid });



editor.on('layout', () => toast('Auto layout applied', { icon: 'layout', action: { label: 'Undo', run: () => editor.undo() } }));
editor.on('settings', () => app.savePrefs());
editor.on('notice', ({ message, icon }) => toast(message, { icon }));
// Pages are not in the undo history: a deleted one comes back from its toast.
editor.on('pages', ({ removed }) => {
  if (removed) toast(`Deleted ${removed.name}`, { icon: 'trash', timeout: 8000, action: { label: 'Restore', run: () => editor.pages.restore(removed) } });
});
// Esc with nothing left to undo (no selection, no focus): leave the presentation.
editor.on('escape', () => app.present(false));

// ── Clipboard: native events so copy/paste also works across tabs and windows.
document.addEventListener('copy', (e) => {
  if (isEditable(e.target)) return;
  const clip = editor.copy();
  if (!clip) return;
  e.clipboardData.setData('text/plain', JSON.stringify(clip));
  e.preventDefault();
});
document.addEventListener('cut', (e) => {
  if (isEditable(e.target) || editor.readOnly) return;
  const clip = editor.cut();
  if (!clip) return;
  e.clipboardData.setData('text/plain', JSON.stringify(clip));
  e.preventDefault();
});
document.addEventListener('paste', (e) => {
  if (isEditable(e.target) || editor.readOnly) return;
  e.preventDefault();
  const text = e.clipboardData.getData('text/plain');
  // Mermaid flowchart text (or Markdown holding one): import it as elements.
  const mermaid = looksLikeMermaid(text) ? extractMermaid(text) : null;
  if (mermaid) {
    try {
      app.importMermaid(mermaid);
    } catch (err) {
      toast(`Could not import that Mermaid: ${err.message}`, { icon: 'x', timeout: 6000 });
    }
    return;
  }
  let clip = null;
  try {
    const data = JSON.parse(text);
    if (data?.format === 'archie-clip') clip = sanitizeClip(data);
  } catch {
    // Not ours (or not usable): fall back to the in-app clipboard.
  }
  if (clip) editor.clipboard = editor.clipboard ?? clip;
  editor.paste(clip ?? editor.clipboard);
});

/**
 * A clip from the system clipboard may come from anywhere: sanitize it like a file. The
 * parent of a top-level element (outside the clip) is kept, so pasting next to the originals
 * still lands in their module; `insertSnapshot` checks that it exists.
 */
function sanitizeClip(data) {
  const clean = sanitizeDiagram(data, architectureSchema);
  const inClip = new Set(clean.nodes.map((n) => n.id));
  const parents = new Map(data.nodes.filter((n) => typeof n?.parent === 'string' && !inClip.has(n.parent)).map((n) => [n.id, n.parent.slice(0, 200)]));
  for (const n of clean.nodes) if (n.parent == null && parents.has(n.id)) n.parent = parents.get(n.id);
  return { format: 'archie-clip', nodes: clean.nodes, edges: clean.edges };
}

// ── Drag & drop: shapes from the dock, JSON files from the desktop.
stage.addEventListener('dragover', (e) => {
  if ([...e.dataTransfer.types].some((t) => t === 'application/x-archie-type' || t === 'Files')) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }
});
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  if (editor.readOnly) return;
  const type = e.dataTransfer.getData('application/x-archie-type');
  const r = stage.getBoundingClientRect();
  const at = editor.toWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
  if (type) {
    editor.createNode(type, at, { edit: true });
    return;
  }
  // Chromium hands out a file handle for dropped files: Save then writes back to that file.
  const item = [...e.dataTransfer.items].find((i) => i.kind === 'file');
  const pending = files.supported && item?.getAsFileSystemHandle ? item.getAsFileSystemHandle() : null;
  const file = e.dataTransfer.files[0];
  if (!file) return;
  Promise.resolve(pending).catch(() => null).then((handle) => openJSONFile(file, handle?.kind === 'file' ? handle : null));
});

// ── Persistence: autosave the document and the view (never a diagram only being viewed).
let saveTimer = 0;
function scheduleSave() {
  if (app.viewOnly) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    write(DOC_KEY, { title: app.title, fileDirty: app.fileDirty, ...editor.toJSON({ state: true }) });
  }, 400);
}
editor.on('docchange', (e) => {
  if (!e.reset) app.markDirty();
  scheduleSave();
});
editor.on('camera', scheduleSave);
editor.on('view', scheduleSave);
editor.on('pages', ({ edit }) => {
  if (edit) app.markDirty();
  scheduleSave();
});

/** Load diagram JSON from anywhere (storage, file, link): sanitized first, so it can't break the app. */
function restore(raw) {
  const json = sanitizeDiagram(raw, architectureSchema);
  // Each page comes back with its camera and open view, when it has them; else it is framed.
  editor.load(json);
  app.setTitle(json.title ?? 'Untitled architecture', { edit: false });
}

/**
 * The diagram on screen (from a link) replaces the one kept in this browser: keep the
 * previous one restorable from the toast.
 */
function keepAsOwn(message) {
  const previous = read(DOC_KEY);
  // Keep the replaced diagram in its own slot: restorable from the menu, not only from the toast.
  if (hasContent(previous)) write(BACKUP_KEY, previous);
  app.bindFile(null);
  scheduleSave();
  if (hasContent(previous)) {
    toast(message, { icon: 'link', timeout: 12000, action: { label: 'Restore yours', run: () => app.restoreBackup() } });
  } else {
    toast(message, { icon: 'link' });
  }
}

/** Open a diagram file; with a handle (native picker or drop), Save writes back to it. */
async function openJSONFile(file, handle = null) {
  try {
    const json = JSON.parse(await file.text());
    restore({ ...json, camera: null, title: json.title ?? file.name.replace(/\.(archie\.)?json$/, '') });
    app.bindFile(handle);
    toast(`Opened ${file.name}`, { icon: 'upload' });
    return true;
  } catch (err) {
    toast(`Could not open ${file.name}: ${err.message}`, { icon: 'x', timeout: 5000 });
    return false;
  }
}

function download(blob, name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function slug(s) {
  return (s || 'diagram').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'diagram';
}

/** The diagram kept in this browser, else the sample. */
function openSaved() {
  const saved = read(DOC_KEY);
  if (!hasContent(saved)) return app.loadSample();
  try {
    restore(saved);
    // Re-bind the file this diagram was saved to (permission is asked again on the next Save).
    if (files.supported) files.recallHandle().then((h) => h && app.bindFile(h, { dirty: !!saved.fileDirty }));
  } catch (err) {
    // Never let the sample silently overwrite it: keep the saved copy aside and say so.
    console.error('Could not open the saved diagram', err);
    write(BACKUP_KEY, saved);
    app.loadSample();
    toast(`Your saved diagram could not be opened (${err.message}). A copy is kept: menu → Restore.`, { icon: 'x', timeout: 10000 });
  }
}

/** A diagram in the link (#d= editable copy, #v= view only), else the saved one. */
async function start() {
  const shared = parseShareHash(location.hash);
  if (!shared) return openSaved();
  await openShared(shared);
}

async function openShared(shared) {
  try {
    const json = await decodeDiagram(shared.data);
    if (shared.mode === 'view') {
      app.viewOnly = true;
      restore({ ...json, camera: null });
      app.present(true);
    } else {
      restore({ ...json, camera: null });
      history.replaceState(null, '', location.pathname + location.search);
      keepAsOwn('Opened the shared diagram');
    }
  } catch (err) {
    app.viewOnly = false;
    app.present(false);
    openSaved();
    toast(`Could not open the shared link: ${err.message}`, { icon: 'x', timeout: 7000 });
  }
}
start();
// A link pasted into this tab's address bar changes only the hash: open it too.
window.addEventListener('hashchange', () => {
  const shared = parseShareHash(location.hash);
  if (shared) openShared(shared);
});

document.fonts?.ready.then(() => renderer.invalidate());

// Handy for debugging and scripting from the console.
Object.assign(globalThis, { archie: { editor, renderer, app } });
