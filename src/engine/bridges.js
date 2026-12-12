/**
 * Bridges: where two links cross, one hops over the other with a small arc, so a crossing
 * never reads as a junction.
 *
 * The more horizontal line hops (the usual drawing convention); between two lines leaning the
 * same way, the one drawn later does. Only straight segments hop: a curved link is hopped over.
 */

export const BRIDGE_RADIUS = 5;
const CORNER = 12;      // the renderer rounds bends with up to this radius: no hop inside one
const END = 14;         // room for an arrowhead at either end of a link
const NEAR = 4;         // a crossing this close to the other line's bend or end is a touch, not a crossing

/**
 * @param routes  routes in drawing order (see routing.js for their shape)
 * @returns Map<route, Map<segmentIndex, [{ from, to }]>>: per segment of `route.points`, the
 *   stretches to hop over, as distances from the segment's start to the first and last line
 *   crossed (equal for a single line). Lines crossed close together share one longer bridge.
 */
export function lineBridges(routes, radius = BRIDGE_RADIUS) {
  const segs = [];
  routes.forEach((route, ri) => {
    const angular = route.kind !== 'bezier' && !route.smooth;
    const pts = angular ? route.points : route.poly ?? route.points;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 0.01) continue;
      segs.push({
        route, ri, si: i, a, len, angular, ux: (b.x - a.x) / len, uy: (b.y - a.y) / len,
        first: i === 0, last: i === pts.length - 2,
        x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y),
      });
    }
  });
  segs.sort((p, q) => p.x0 - q.x0);

  // Can `s` hop at distance `d` along it? Not inside a rounded bend, nor under an arrowhead.
  const hops = (s, d) => s.angular
    && d >= radius + (s.first ? END : CORNER) && s.len - d >= radius + (s.last ? END : CORNER);
  // Is `s` really crossed at `d`, rather than touched at a bend or at its end?
  const crossed = (s, d) => (s.angular || s.first ? d >= NEAR : d >= 0) && (s.angular || s.last ? s.len - d >= NEAR : s.len - d > 0);

  const found = new Map();
  const add = (s, d) => {
    let bySeg = found.get(s.route);
    if (!bySeg) found.set(s.route, bySeg = new Map());
    const list = bySeg.get(s.si);
    if (list) list.push(d);
    else bySeg.set(s.si, [d]);
  };

  // Sweep along x: only segments whose spans overlap are compared.
  for (let i = 0; i < segs.length; i++) {
    const p = segs[i];
    for (let j = i + 1; j < segs.length && segs[j].x0 <= p.x1; j++) {
      const q = segs[j];
      if (q.ri === p.ri || q.y0 > p.y1 || q.y1 < p.y0) continue;
      const cross = p.ux * q.uy - p.uy * q.ux;
      if (Math.abs(cross) < 1e-6) continue;   // parallel: a shared corridor, not a crossing
      const dx = q.a.x - p.a.x, dy = q.a.y - p.a.y;
      const dp = (dx * q.uy - dy * q.ux) / cross, dq = (dx * p.uy - dy * p.ux) / cross;
      if (dp < 0 || dp > p.len || dq < 0 || dq > q.len) continue;
      const lean = Math.abs(p.ux) - Math.abs(q.ux);
      const [over, od, under, ud] = (Math.abs(lean) > 0.01 ? lean > 0 : p.ri > q.ri) ? [p, dp, q, dq] : [q, dq, p, dp];
      if (hops(over, od) && crossed(under, ud)) add(over, od);
      else if (hops(under, ud) && crossed(over, od)) add(under, ud);
    }
  }

  for (const bySeg of found.values()) {
    for (const [si, list] of bySeg) {
      list.sort((a, b) => a - b);
      const spans = [];
      for (const d of list) {
        const span = spans[spans.length - 1];
        if (span && d - span.to < 2 * radius + 3) span.to = d;
        else spans.push({ from: d, to: d });
      }
      bySeg.set(si, spans);
    }
  }
  return found;
}
