import type { Box, Item, Point } from '../core/types';

// Organization chart trunks. Connectors stored with `trunk: true` that leave the same node share
// one line: down from the bottom center of that node, along one horizontal bus, and down into the
// top center of each report. Reports stacked in one column hang from a vertical spine instead, each
// on a short stub into its left side. Everything is derived from the stored positions, so a trunk
// follows drags, survives reload and undo, and exports as drawn. A connector whose ends no longer
// fit a trunk, or whose trunk would cross another node, is routed as an ordinary elbow.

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
