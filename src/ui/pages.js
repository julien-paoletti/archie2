import { commandItem, h, popover, svg, ui } from './dom.js';

const DRAG_THRESHOLD = 5;

/**
 * Bottom-left: a tab per page. Click one to show it, double-click to rename it, drag it to
 * reorder, right-click for the rest; "+" adds a page. Returns the footer row holding the
 * tabs, so the hints can sit next to them.
 */
export function createPageTabs(editor, root) {
  const pages = editor.pages;
  const strip = h('div', { class: 'tabs-strip', role: 'tablist', 'aria-label': 'Pages' });
  const add = h('button', { class: 'btn tab-add', type: 'button', 'aria-label': 'New page', 'data-tip': 'New page', onclick: () => editor.run('page.add') },
    svg(ui.plus, { size: 16 }));
  const bar = h('div', { class: 'panel tabs' }, strip, add);
  const footer = h('div', { class: 'footer' }, bar);
  root.append(footer);

  let renaming = null;
  // A drag ends with a click on the tab: not a request to show it.
  let dragged = false;

  const render = () => {
    const list = pages.list;
    bar.classList.toggle('single', list.length < 2);
    strip.replaceChildren(...list.map((p, i) => (p.id === renaming ? nameField(p) : tab(p, i))));
    strip.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const tab = (p, index) => {
    const el = h('button', {
      class: 'tab' + (p.id === pages.current ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': String(p.id === pages.current),
      onclick: () => { if (!dragged) pages.open(p.id); },
      ondblclick: () => rename(p.id),
      oncontextmenu: (e) => menu(e, p.id, index),
      onpointerdown: (e) => drag(e, el, p.id, index),
    }, h('span', { class: 'tab-name' }, p.name));
    return el;
  };

  const rename = (id) => {
    if (editor.readOnly) return;
    renaming = id;
    render();
    const input = strip.querySelector('.tab-input');
    input?.focus();
    input?.select();
  };

  /** The tab being renamed: a text field in its place. Enter or leaving it keeps the name, Esc doesn't. */
  const nameField = (p) => {
    const done = (keep) => {
      if (renaming !== p.id) return;
      renaming = null;
      if (keep) pages.rename(p.id, input.value);
      render();
    };
    const fit = () => (input.size = Math.max(4, input.value.length + 1));
    const input = h('input', {
      class: 'tab-input', value: p.name, maxlength: '100', spellcheck: 'false', 'aria-label': 'Page name',
      oninput: fit,
      onblur: () => done(true),
      onkeydown: (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') done(true);
        else if (e.key === 'Escape') done(false);
      },
    });
    fit();
    return h('div', { class: 'tab on editing' }, input);
  };

  const menu = (e, id, index) => {
    if (editor.readOnly) return;
    pages.open(id);
    const cmd = (c, icon, opts) => commandItem(editor, c, icon, opts);
    popover(e.currentTarget, [
      cmd('page.rename', 'edit'), cmd('page.duplicate', 'copy'),
      ['back', 'Move left', () => pages.move(id, index - 1), null, { disabled: index === 0 }],
      ['dirLR', 'Move right', () => pages.move(id, index + 1), null, { disabled: index === pages.count - 1 }],
      '-',
      cmd('page.delete', 'trash', { danger: true }),
    ], 'above');
  };

  /** Drag a tab sideways: the others make room, and it lands where it is dropped. */
  const drag = (e, el, id, from) => {
    if (e.button !== 0 || editor.readOnly || pages.count < 2) return;
    const tabs = [...strip.children];
    const rects = tabs.map((t) => t.getBoundingClientRect());
    const mid = (i) => rects[i].left + rects[i].width / 2;
    const step = rects[from].width + 2;
    let to = null;
    const move = (ev) => {
      const dx = Math.max(rects[0].left - rects[from].left, Math.min(rects.at(-1).right - rects[from].right, ev.clientX - e.clientX));
      if (to === null && Math.abs(dx) < DRAG_THRESHOLD) return;
      if (to === null) el.classList.add('dragging');
      to = from;
      // It takes the place of the furthest tab its leading edge has gone halfway across.
      for (let i = 0; i < from; i++) if (rects[from].left + dx < mid(i)) { to = i; break; }
      for (let i = tabs.length - 1; i > from; i--) if (rects[from].right + dx > mid(i)) { to = i; break; }
      tabs.forEach((t, i) => {
        t.style.transform = i === from ? `translateX(${dx}px)` : i >= to && i < from ? `translateX(${step}px)` : i <= to && i > from ? `translateX(${-step}px)` : '';
      });
    };
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      if (to === null) return;
      dragged = true;
      setTimeout(() => (dragged = false));
      pages.move(id, to);
      render();
    };
    el.setPointerCapture(e.pointerId);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };

  editor.on('pages', render);
  editor.on('rename-page', rename);
  render();
  return footer;
}
