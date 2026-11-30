import type { Box, Item, Point } from '../core/types';

// Organization chart trunks. Connectors stored with `trunk: true` that leave the same node share
// one line: down from the bottom center of that node, along one horizontal bus, and down into the
// top center of each report. Reports stacked in one column hang from a vertical spine instead, each
// on a short stub into its left side. Everything is derived from the stored positions, so a trunk
// follows drags, survives reload and undo, and exports as drawn. A connector whose ends no longer
// fit a trunk, or whose trunk would cross another node, is routed as an ordinary elbow.
//
// Second lines (dashed or dotted elbows into or out of a trunk tree) run between the rows: down
// from the upper box, along the gap above the lower box's bus, and down into the lower box's top
// beside its trunk entry. When no such route is clear they are routed as ordinary elbows.

/** Highest the bus sits above the reports: half the default row gap of an organization chart. */
export const TRUNK_DROP = 36;
/** Horizontal room between a spine and a stacked report; the organization layout uses the same. */
export const TRUNK_STUB = 24;
/** Least vertical room between a node and a report for the report to hang from its trunk. */
const ROOM = 8;

/** One trunk candidate: a connector's position in the pass, its two end ids, and their boxes. */
export interface TrunkEnd {
  index: number;
  from: string;
  to: string;
  parent: Box;
  child: Box;
}

/** Whether a connector asks for a trunk route: bound, unrotated ends with automatic sides. */
export function wantsTrunk(item: Item): boolean {
  const automatic = (end: Item['from']) =>
    !!end && 'item' in end && !end.anchor && (!end.side || end.side === 'auto');
  return (
    item.kind === 'connector' &&
    item.trunk === true &&
    !item.hidden &&
    item.route === 'elbow' &&
    !item.waypoints?.length &&
    automatic(item.from) &&
    automatic(item.to)
  );
}

/**
 * Trunk routes by connector index. `blocked(points, from, to)` reports whether a route passes
 * through a node other than its two ends; such a connector gets no trunk route.
 */
export function trunkRoutes(
  ends: TrunkEnd[],
  blocked: (points: Point[], from: string, to: string) => boolean,
): Map<number, Point[]> {
  const routes = new Map<number, Point[]>();
  const families = new Map<string, TrunkEnd[]>();
  for (const end of ends) {
    if (end.from === end.to) continue;
    // A report that does not sit below its manager is not on the trunk.
    if (end.child.y < end.parent.y + end.parent.h + ROOM) continue;
    families.set(end.from, [...(families.get(end.from) ?? []), end]);
  }
  for (const family of families.values()) {
    const { parent } = family[0],
      x = parent.x + parent.w / 2,
      bottom = parent.y + parent.h;
    const column = [...family].sort((a, b) => a.child.y - b.child.y);
    const stacked =
      family.length > 1 &&
      family.every((end) => end.child.x >= x + ROOM) &&
      column.every((end, i) => !i || end.child.y >= column[i - 1].child.y + column[i - 1].child.h);
    const top = Math.min(...family.map((end) => end.child.y));
    const level = Math.max((bottom + top) / 2, top - TRUNK_DROP);
    for (const end of family) {
      const { child } = end,
        cx = child.x + child.w / 2,
        cy = child.y + child.h / 2;
      const points = stacked
        ? [
            { x, y: bottom },
            { x, y: cy },
            { x: child.x, y: cy },
          ]
        : Math.abs(cx - x) < 1
          ? [
              { x, y: bottom },
              { x, y: child.y },
            ]
          : [
              { x, y: bottom },
              { x, y: level },
              { x: cx, y: level },
              { x: cx, y: child.y },
            ];
      if (!blocked(points, end.from, end.to)) routes.set(end.index, points);
    }
  }
  return routes;
}

/** Whether a connector may take a second-line route: a dashed or dotted automatic elbow. */
export function wantsSecond(item: Item): boolean {
  return (
    item.kind === 'connector' &&
    item.trunk !== true &&
    (item.style?.dash ?? 'solid') !== 'solid' &&
    !item.hidden &&
    item.route === 'elbow' &&
    !item.waypoints?.length &&
    automatic(item.from) &&
    automatic(item.to)
  );
}

function automatic(end: Item['from']) {
  return !!end && 'item' in end && !end.anchor && (!end.side || end.side === 'auto');
}

/** Where trunks meet a node: the bus above it, and whether a trunk leaves its bottom center. */
export interface TrunkNodes {
  /** Report id to its manager's bottom edge and its bus level (undefined when it hangs straight). */
  incoming: Map<string, { parentBottom: number; level?: number }>;
  /** Manager ids with a trunk leaving their bottom center. */
  outgoing: Set<string>;
  /** Reports stacked on a spine: in the tree, with their top free. */
  stacked: Set<string>;
  /** Every trunk segment, for the overlap check. */
  segments: [Point, Point][];
}

/** How the trunks of `routes` meet their nodes. */
export function trunkNodes(ends: TrunkEnd[], routes: Map<number, Point[]>): TrunkNodes {
  const nodes: TrunkNodes = {
    incoming: new Map(),
    outgoing: new Set(),
    stacked: new Set(),
    segments: [],
  };
  for (const end of ends) {
    const points = routes.get(end.index);
    if (!points) continue;
    for (let i = 1; i < points.length; i++) nodes.segments.push([points[i - 1], points[i]]);
    nodes.outgoing.add(end.from);
    // A stacked report enters from the side: its top stays free, like a box with no trunk.
    if (points.length === 3) {
      nodes.stacked.add(end.to);
      continue;
    }
    nodes.incoming.set(end.to, {
      parentBottom: end.parent.y + end.parent.h,
      level: points.length === 4 ? points[1].y : undefined,
    });
  }
  return nodes;
}

/**
 * Second-line routes by connector index, for connectors with at least one end in a trunk tree
 * whose boxes sit on different rows. Each avoids the trunk entries and shares no segment with a
 * trunk; `crowd` counts the nodes a route passes close to, and is infinite through a node.
 */
export function secondRoutes(
  ends: TrunkEnd[],
  trunks: TrunkNodes,
  crowd: (points: Point[], from: string, to: string) => number,
): Map<number, Point[]> {
  const routes = new Map<number, Point[]>();
  const tree = (id: string) =>
    trunks.incoming.has(id) || trunks.outgoing.has(id) || trunks.stacked.has(id);
  // Second lines keep off the trunks and off each other.
  const taken = [...trunks.segments];
  // Halfway between each manager and its bus: the gaps above the rows of every chart.
  const gaps = [
    ...new Set(
      [...trunks.incoming.values()].flatMap(({ parentBottom, level }) =>
        level !== undefined && level - parentBottom >= ROOM * 2 ? [(parentBottom + level) / 2] : [],
      ),
    ),
  ];
  for (const end of ends) {
    if (end.from === end.to || (!tree(end.from) && !tree(end.to))) continue;
    // The connector runs from `upper` down to `lower`, or the reverse.
    const down = end.parent.y + end.parent.h + ROOM <= end.child.y;
    const up = end.child.y + end.child.h + ROOM <= end.parent.y;
    if (!down && !up) continue;
    const [upperId, lowerId] = down ? [end.from, end.to] : [end.to, end.from];
    const [upper, lower] = down ? [end.parent, end.child] : [end.child, end.parent];
    const bottom = upper.y + upper.h;
    const into = trunks.incoming.get(lowerId);
    const levels: number[] = [];
    if (into?.level !== undefined) {
      const ceiling = Math.max(bottom, into.parentBottom);
      if (into.level - ceiling >= ROOM * 2) levels.push((ceiling + into.level) / 2);
      if (lower.y - into.level >= ROOM * 2) levels.push((into.level + lower.y) / 2);
    } else levels.push((bottom + lower.y) / 2, lower.y - ROOM * 2);
    // A box several rows down may be reached along the gap above any row in between.
    levels.push(...gaps);
    const ux = upper.x + upper.w / 2,
      lx = lower.x + lower.w / 2;
    const starts = beside(upper, trunks.outgoing.has(upperId), lx),
      targets = beside(lower, !!into, ux);
    // The clear route that passes fewest nodes closely, then crosses fewest trunks, then meets
    // centers, then the shortest.
    let best: { points: Point[]; score: number[] } | undefined;
    for (const level of levels) {
      if (level <= bottom || level >= lower.y) continue;
      for (const sx of starts)
        for (const tx of targets) {
          const points =
            Math.abs(sx - tx) < 1
              ? [
                  { x: tx, y: bottom },
                  { x: tx, y: lower.y },
                ]
              : [
                  { x: sx, y: bottom },
                  { x: sx, y: level },
                  { x: tx, y: level },
                  { x: tx, y: lower.y },
                ];
          if (!down) points.reverse();
          if (shares(points, taken)) continue;
          const near = crowd(points, end.from, end.to);
          if (!Number.isFinite(near)) continue;
          // A box without a trunk is met at its center unless that is crowded.
          const off =
            +(sx !== starts[0] && starts.length > 2) + +(tx !== targets[0] && targets.length > 2);
          const score = [near, crossings(points, trunks.segments), off, Math.abs(sx - tx)];
          if (!best || better(score, best.score)) best = { points, score };
        }
    }
    if (!best) continue;
    routes.set(end.index, best.points);
    for (let i = 1; i < best.points.length; i++) taken.push([best.points[i - 1], best.points[i]]);
  }
  return routes;
}

/** Whether `score` is lower than `than`, comparing entries in order. */
function better(score: number[], than: number[]): boolean {
  for (let i = 0; i < score.length; i++) if (score[i] !== than[i]) return score[i] < than[i];
  return false;
}

/**
 * Where a second line may meet `box`: its center first, or near either end when the center is
 * crowded. With a trunk at the center, either side of it, as close to `toward` as allowed.
 */
function beside(box: Box, trunk: boolean, toward: number): number[] {
  const center = box.x + box.w / 2,
    margin = Math.min(16, box.w / 4);
  if (!trunk) return [center, box.x + margin, box.x + box.w - margin];
  return [
    Math.min(center - margin, Math.max(box.x + margin, toward)),
    Math.min(box.x + box.w - margin, Math.max(center + margin, toward)),
  ];
}

/** Points where a route crosses trunk segments; trunks of one manager share their bus. */
function crossings(points: Point[], segments: [Point, Point][]): number {
  const seen = new Set<string>();
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    for (const [c, d] of segments) {
      const [h, v] =
        a.y === b.y && c.x === d.x
          ? [
              [a, b],
              [c, d],
            ]
          : a.x === b.x && c.y === d.y
            ? [
                [c, d],
                [a, b],
              ]
            : [];
      if (!h || !v) continue;
      const y = h[0].y,
        x = v[0].x;
      if (
        x > Math.min(h[0].x, h[1].x) &&
        x < Math.max(h[0].x, h[1].x) &&
        y > Math.min(v[0].y, v[1].y) &&
        y < Math.max(v[0].y, v[1].y)
      )
        seen.add(`${x},${y}`);
    }
  }
  return seen.size;
}

/** Whether a route runs along a trunk segment for more than a pixel. */
function shares(points: Point[], segments: [Point, Point][]): boolean {
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    for (const [c, d] of segments) {
      if (a.y === b.y && c.y === d.y && Math.abs(a.y - c.y) < 1) {
        const overlap =
          Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) -
          Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
        if (overlap > 1) return true;
      } else if (a.x === b.x && c.x === d.x && Math.abs(a.x - c.x) < 1) {
        const overlap =
          Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) -
          Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
        if (overlap > 1) return true;
      }
    }
  }
  return false;
}

/**
 * The organization charts that hold any of `ids`: every node joined to them by `trunk` lines,
 * those lines, and the boxes and lines of their second lines. Empty when no id is in a chart.
 */
export function chartIds(items: Item[], ids: Iterable<string>): string[] {
  const end = (point: Item['from']) => (point && 'item' in point ? point.item : undefined);
  const links = items.filter(
    (item) => item.kind === 'connector' && !item.hidden && end(item.from) && end(item.to),
  );
  const trunkOf = new Map<string, Item[]>();
  for (const link of links)
    if (link.trunk === true)
      for (const id of [end(link.from)!, end(link.to)!])
        trunkOf.set(id, [...(trunkOf.get(id) ?? []), link]);
  const start = new Set<string>();
  const byLink = new Map(links.map((link) => [link.id, link]));
  for (const id of ids) {
    if (trunkOf.has(id)) start.add(id);
    const link = byLink.get(id);
    if (link?.trunk === true) start.add(end(link.from)!);
  }
  const chart = new Set<string>();
  const queue = [...start];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (chart.has(id)) continue;
    chart.add(id);
    for (const link of trunkOf.get(id) ?? []) {
      chart.add(link.id);
      queue.push(end(link.from)!, end(link.to)!);
    }
  }
  if (!chart.size) return [];
  // Second lines, and the boxes beside the chart that only have them.
  for (const link of links) {
    if (link.trunk === true) continue;
    const [from, to] = [end(link.from)!, end(link.to)!];
    if (!chart.has(from) && !chart.has(to)) continue;
    chart.add(link.id);
    for (const id of [from, to]) if (!trunkOf.has(id)) chart.add(id);
  }
  return [...chart];
}
