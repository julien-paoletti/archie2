/**
 * Schema helpers. A node type may declare `variants` (e.g. a boundary that is either a
 * trust boundary or a network zone); `node.data.variant` picks one, falling back to the
 * type's `defaultVariant`. Variant fields (label, color, icon, ...) override the type's.
 */
export function resolveType(schema, node) {
  const t = (has(schema.nodeTypes, node?.type) && schema.nodeTypes[node.type]) || {};
  const key = node?.data?.variant ?? t.defaultVariant;
  const v = has(t.variants, key) ? t.variants[key] : null;
  return v ? { ...t, ...v, typeLabel: t.label } : t;
}

const LIMITS = { items: 50000, id: 200, text: 20000, size: 200000, pages: 200 };
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const num = (v, d, lo = -LIMITS.size, hi = LIMITS.size) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const str = (v, max = LIMITS.text) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));
const has = (obj, key) => typeof key === 'string' && !!obj && Object.hasOwn(obj, key);

// Field checks: each returns the cleaned value, or undefined to drop the field.
const text = (max) => (v) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const oneOf = (...values) => (v) => (values.includes(v) ? v : undefined);
const color = (v) => (typeof v === 'string' && HEX_COLOR.test(v) ? v : undefined);
const points = (v) => {
  const list = Array.isArray(v) ? v.slice(0, 200).filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y)) : [];
  return list.length ? list.map((p) => ({ x: num(p.x, 0), y: num(p.y, 0) })) : undefined;
};
/** Border widths an element can choose (absent: the shape's own). */
export const BORDER_WIDTHS = [2, 3, 4];
/**
 * Where a collapsed module's card sits in the box it folds from, and so which point stays
 * put when it folds and unfolds: `style.collapseTo` (absent: the top left corner).
 */
export const COLLAPSE_ANCHORS = ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'];
/** The anchor as fractions of the box: { x, y }, each 0, 0.5 or 1. */
export function collapseAnchor(node) {
  const i = Math.max(0, COLLAPSE_ANCHORS.indexOf(node?.style?.collapseTo));
  return { x: (i % 3) / 2, y: Math.floor(i / 3) / 2 };
}
const NODE_STYLE = {
  color, textSize: oneOf('sm', 'lg', 'xl'), align: oneOf('center', 'right'), autoWidth: oneOf(false),
  borderWidth: oneOf(...BORDER_WIDTHS), collapseTo: oneOf(...COLLAPSE_ANCHORS.slice(1)),
};
/** A link end pinned on its element's border: a side, and how far along it (0–1). */
const port = (v) => {
  const p = plain(v);
  return ['top', 'right', 'bottom', 'left'].includes(p.side) && Number.isFinite(p.t) ? { side: p.side, t: Math.min(1, Math.max(0, p.t)) } : undefined;
};
const EDGE_STYLE = {
  color, routing: oneOf('curved', 'straight'), points, labelT: (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : undefined),
  sourcePort: port, targetPort: port,
};
const EDGE_DATA = { tech: text(500), bidirectional: oneOf(true) };

/** Keep only the fields `spec` knows, each checked; everything else is dropped. */
function fields(o, spec) {
  const src = plain(o), out = {};
  for (const [k, check] of Object.entries(spec)) {
    if (!Object.hasOwn(src, k)) continue;
    const v = check(src[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * Make diagram JSON from outside (a file, a shared link, storage, the clipboard) safe to load:
 * arrays of plain objects, string ids, finite geometry within bounds, bounded text, known
 * types (retired ones become their successor, unknown ones fall back to the defaults), `data` and `style` reduced to known fields
 * of the right type (colours as #rrggbb), existing parents without cycles, links between
 * existing elements. Throws on something that isn't a diagram at all; otherwise repairs quietly.
 * A document with `pages` comes back as `{ title, pages: [{ id, name, nodes, ... }], page }`.
 */
export function sanitizeDiagram(json, schema) {
  if (!json || typeof json !== 'object') throw new Error('not an Archie diagram (no elements)');
  const head = { title: json.title == null ? null : str(json.title, 300), fileDirty: !!json.fileDirty };
  if (!Array.isArray(json.pages)) return { ...head, ...sanitizePage(json, schema) };
  // Several pages: each is a diagram of its own, with a name and an id the tabs go by.
  const pages = [];
  for (const raw of json.pages.slice(0, LIMITS.pages)) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.nodes)) continue;
    let id = str(raw.id, LIMITS.id);
    for (let n = pages.length + 1; !id || pages.some((p) => p.id === id); n++) id = 'page' + n;
    pages.push({ id, name: str(raw.name, 100).trim() || `Page ${pages.length + 1}`, ...sanitizePage(raw, schema) });
  }
  if (!pages.length) throw new Error('not an Archie diagram (no pages)');
  return { ...head, pages, page: (pages.find((p) => p.id === json.page) ?? pages[0]).id };
}

/** One diagram: a whole single-page document, or a page of one. */
function sanitizePage(json, schema) {
  if (!Array.isArray(json.nodes)) throw new Error('not an Archie diagram (no elements)');
  if (json.nodes.length > LIMITS.items || (json.edges?.length ?? 0) > LIMITS.items) throw new Error('too many elements');
  const nodeData = (t) => ({
    tech: text(500), description: text(LIMITS.text), stereotype: text(200), owner: text(200),
    status: (v) => (has(schema.statuses, v) ? v : undefined),
    variant: (v) => (has(t.variants, v) ? v : undefined),
    links: (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string').slice(0, 50).map((s) => s.slice(0, 2000)) : undefined),
    borderOnly: oneOf(true),
  });
  const ids = new Set();
  const nodes = [];
  for (const raw of json.nodes) {
    if (!raw || typeof raw !== 'object') continue;
    const id = str(raw.id, LIMITS.id);
    if (!id || ids.has(id)) continue;
    ids.add(id);
    const type = has(schema.nodeTypes, raw.type) ? raw.type : has(schema.retiredTypes, raw.type) ? schema.retiredTypes[raw.type] : schema.defaultNodeType;
    const t = schema.nodeTypes?.[type] ?? {};
    nodes.push({
      id, type, parent: raw.parent == null ? null : str(raw.parent, LIMITS.id),
      x: num(raw.x, 0), y: num(raw.y, 0), w: num(raw.w, t.w ?? 160, 1), h: num(raw.h, t.h ?? 80, 1),
      label: str(raw.label), data: fields(raw.data, nodeData(t)), style: fields(raw.style, NODE_STYLE),
      ...(Number.isFinite(raw.z) ? { z: raw.z } : {}),
      ...(raw.collapsed ? { collapsed: true, expanded: raw.expanded && Number.isFinite(raw.expanded.w) ? { w: num(raw.expanded.w, 160, 1), h: num(raw.expanded.h, 80, 1), ...(raw.expanded.dx || raw.expanded.dy ? { dx: num(raw.expanded.dx, 0), dy: num(raw.expanded.dy, 0) } : {}) } : null } : {}),
    });
  }
  // Parents must exist, and following them must never come back round.
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    if (n.parent != null && !byId.has(n.parent)) n.parent = null;
    const seen = new Set([n.id]);
    for (let p = n.parent; p != null; p = byId.get(p)?.parent) {
      if (seen.has(p)) {
        n.parent = null;
        break;
      }
      seen.add(p);
    }
  }
  const edges = [];
  const edgeIds = new Set();
  for (const raw of Array.isArray(json.edges) ? json.edges : []) {
    if (!raw || typeof raw !== 'object' || !byId.has(raw.source) || !byId.has(raw.target)) continue;
    const id = str(raw.id, LIMITS.id);
    if (!id || edgeIds.has(id) || ids.has(id)) continue;
    edgeIds.add(id);
    edges.push({
      id, type: has(schema.edgeTypes, raw.type) ? raw.type : schema.defaultEdgeType,
      source: raw.source, target: raw.target, label: str(raw.label), data: fields(raw.data, EDGE_DATA), style: fields(raw.style, EDGE_STYLE),
    });
  }
  // Flows: steps over existing links only.
  const flows = [];
  for (const raw of Array.isArray(json.flows) ? json.flows.slice(0, 500) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const id = str(raw.id, LIMITS.id);
    if (!id || ids.has(id) || edgeIds.has(id) || flows.some((f) => f.id === id)) continue;
    const steps = (Array.isArray(raw.steps) ? raw.steps.slice(0, 1000) : [])
      .filter((s) => s && edgeIds.has(s.edge))
      .map((s) => ({ edge: s.edge, label: str(s.label, 500), ...(s.reverse ? { reverse: true } : {}) }));
    flows.push({ id, name: str(raw.name, 300), steps });
  }
  const c = json.camera;
  const camera = c && [c.x, c.y, c.zoom].every(Number.isFinite) ? { x: num(c.x, 0), y: num(c.y, 0), zoom: num(c.zoom, 1, 0.02, 8) } : null;
  const view = typeof json.view === 'string' && byId.has(json.view) ? json.view : null;
  return { camera, view, nodes, edges, flows };
}

/** Space between stacked layers. */
export const LAYER_GAP = 20;

/**
 * Room a container keeps around its contents. Most have a header along the top; a type with
 * a `spine` (layers) carries its title down the left edge instead.
 */
export function containerInsets(schema, node, { padding = 28, header = 52 } = {}) {
  const spine = schema.nodeTypes?.[node?.type]?.spine;
  return spine
    ? { left: spine + padding, top: padding, right: padding, bottom: padding }
    : { left: padding, top: header, right: padding, bottom: padding };
}

/** The layer an element belongs to: itself, or the nearest layer around it. */
export function layerOf(doc, id) {
  for (const a of [id, ...doc.ancestors(id)]) {
    const n = doc.nodes.get(a);
    if (n && doc.schema.nodeTypes?.[n.type]?.layer) return n;
  }
  return null;
}

/**
 * The stack a layer is part of, itself included, top to bottom: the sibling layers that
 * overlap it sideways. Their order is simply where they sit, so there is nothing to set.
 */
export function layerStack(doc, layer) {
  return doc.children(layer.parent ?? null)
    .filter((n) => doc.schema.nodeTypes?.[n.type]?.layer && n.x < layer.x + layer.w && n.x + n.w > layer.x)
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

/** A boundary drawn as an outline only: it surrounds things without containing them. */
export function isOverlay(doc, node) {
  const n = typeof node === 'string' ? doc.nodes.get(node) : node;
  return !!n?.data?.borderOnly && !!doc.schema.nodeTypes?.[n.type]?.boundary;
}

/**
 * Boundaries an edge crosses: boundaries holding exactly one of its two ends. Containing
 * boundaries are checked through the tree (any nesting depth); border-only outlines by
 * geometry (the visible end's center inside the outline). Callers checking many edges pass
 * the `overlays` (border-only outlines) once instead of having every call scan all nodes.
 */
export function boundariesCrossed(doc, edge, overlays = null) {
  const chain = (id) => new Set([id, ...doc.ancestors(id)]);
  const a = chain(edge.source), b = chain(edge.target);
  const out = [];
  for (const id of new Set([...a, ...b])) {
    if (a.has(id) && b.has(id)) continue;
    if (id === edge.source || id === edge.target) continue;
    const n = doc.nodes.get(id);
    if (doc.schema.nodeTypes?.[n.type]?.boundary) out.push(n);
  }
  const ends = [edge.source, edge.target].map((id) => doc.nodes.get(doc.visibleAncestor(id))).filter(Boolean);
  if (ends.length === 2) {
    for (const o of overlays ?? doc.nodes.values()) {
      if (!isOverlay(doc, o) || ends.some((e) => e.id === o.id)) continue;
      const inside = ends.map((e) => {
        const c = { x: e.x + e.w / 2, y: e.y + e.h / 2 };
        return c.x > o.x && c.x < o.x + o.w && c.y > o.y && c.y < o.y + o.h;
      });
      if (inside[0] !== inside[1]) out.push(o);
    }
  }
  return out;
}

/** Nodes attached to a bus (shared network) by a link, as the visible nodes standing in for them. */
export function busMembers(doc, busId) {
  const out = new Map();
  for (const e of doc.edgesOf(busId)) {
    const other = doc.visibleAncestor(e.source === busId ? e.target : e.source);
    if (other !== busId) out.set(other, doc.nodes.get(other));
  }
  return [...out.values()].filter(Boolean);
}

/**
 * Hosting containers (`host: true`: servers, VMs, containers...) are drawn and handled as
 * ordinary cards while they are empty and card-sized. Dropping something in turns them into
 * a box; a box emptied later stays a box until it is resized back to card size.
 */
export function showsAsCard(doc, node) {
  const n = typeof node === 'string' ? doc.nodes.get(node) : node;
  const t = n && doc.schema.nodeTypes?.[n.type];
  return !!t?.host && !n.collapsed && !doc.hasChildren(n.id) && n.h <= (t.h ?? 72) * 1.5;
}
