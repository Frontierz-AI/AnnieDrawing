import { PLACE_KEYS } from '../core/item';
import { LIMITS } from '../core/schema';
import { LABEL_BOX_KINDS } from '../core/textFit';
import type { Box, Item, NewItem, Op, Page, Placement } from '../core/types';
import { flattenItems, visibleItems } from '../geo/page';
import type { BatchEdge, BatchLinks } from './place';

const AGENT_NODE_KINDS = new Set(['rect', 'ellipse', 'diamond', 'note']);
const AGENT_FILLS = ['teal', 'sky', 'violet', 'amber', 'rose', 'coral', 'moss'];

/** One relation on `item.place` becomes `op.place` and is not stored. Valid `gap` and `align` stay. */
export function takeItemPlace(item: Item): Placement | undefined {
  const raw = item.place;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const source = raw as Record<string, unknown>;
  const relations = PLACE_KEYS.filter((key) => {
    const value = source[key];
    return typeof value === 'string' && value.length > 0;
  });
  if (relations.length !== 1) return;
  delete item.place;
  const key = relations[0];
  const place: Placement = { [key]: source[key] as string };
  const gap = source.gap;
  if (typeof gap === 'number' && Number.isFinite(gap) && gap >= 0 && gap <= LIMITS.maxCoordinate)
    place.gap = gap;
  if (source.align === 'start' || source.align === 'middle' || source.align === 'end')
    place.align = source.align;
  return place;
}

function overlapArea(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function sameLabelSlot(a: Box, b: Box): boolean {
  const smaller = Math.min(a.w * a.h, b.w * b.h);
  const larger = Math.max(a.w * a.h, b.w * b.h);
  // 2/5 is 40%. Multiply so the boundary stays exact for integer sizes.
  if (!(smaller > 0) || smaller * 5 < larger * 2) return false;
  return overlapArea(a, b) * 2 >= smaller;
}

function labeledBox(item: Item): Box | undefined {
  const value = item.text?.value;
  if (!LABEL_BOX_KINDS.has(item.kind) || typeof value !== 'string' || !value.trim()) return;
  return { x: item.x, y: item.y, w: item.w, h: item.h };
}

/** Last labeled node on the page that shares this grown box. */
export function labelStackAnchor(item: Item, existing: () => Item[]): string | undefined {
  const box = labeledBox(item);
  if (!box) return;
  const items = existing();
  for (let i = items.length - 1; i >= 0; i--) {
    const other = items[i],
      otherBox = labeledBox(other);
    if (other.id !== item.id && otherBox && sameLabelSlot(box, otherBox)) return other.id;
  }
}

/** Persist omitted agent fills and elbow routes so export, undo, and later edits keep them. */
function agentDefaults(item: Item, nextColor: () => string): void {
  if (AGENT_NODE_KINDS.has(item.kind)) {
    // Advance for every node so later omitted fills stay stable around explicit colors.
    const fill = nextColor();
    if (item.style?.fill === undefined) item.style = { fill, fillMode: 'tint', ...item.style };
  }
  if (item.kind === 'connector' && item.route === undefined) item.route = 'elbow';
  item.children?.forEach((child) => agentDefaults(child, nextColor));
}
/** Same-batch connector directions, in arrow order, so placement can tell an inserted step from a sibling. */
export function batchLinks(ops: Op[]): { links: BatchLinks; edges: BatchEdge[] } {
  const links = new Map<string, Set<string>>();
  const edges: BatchEdge[] = [];
  const visit = (item: NewItem | Item) => {
    // Arrows usually arrive without ids; the edge only needs its endpoints.
    if ((item.kind === 'connector' || item.kind === 'arrow') && item.from && item.to) {
      const from =
          typeof item.from === 'string'
            ? item.from
            : 'item' in item.from
              ? item.from.item
              : undefined,
        to = typeof item.to === 'string' ? item.to : 'item' in item.to ? item.to.item : undefined;
      if (from && to) {
        if (!links.has(from)) links.set(from, new Set());
        links.get(from)!.add(to);
        edges.push([from, to]);
      }
    }
    item.children?.forEach(visit);
  };
  for (const op of ops) if (op.op === 'add') visit(op.item);
  return { links, edges };
}

/** Consecutive top-level appends share a page scan. A structural edit invalidates it. */
export function pageAdditions(page: Page, pending?: ReadonlySet<string>) {
  let contents: Item[] | undefined, visible: Item[] | undefined, colorIndex: number | undefined;
  const all = () => (contents ??= flattenItems(page.items));
  const obstaclesIn = (items: Item[]) =>
    visibleItems(items).filter((entry) => !pending?.has(entry.id));
  const nextColor = () => {
    colorIndex ??= all().filter((entry) => AGENT_NODE_KINDS.has(entry.kind)).length;
    return AGENT_FILLS[colorIndex++ % AGENT_FILLS.length];
  };
  return {
    all,
    obstacles: () => (visible ??= obstaclesIn(page.items)),
    defaults: (item: Item) => agentDefaults(item, nextColor),
    appended(item: Item, added: Item[]) {
      contents?.push(...added);
      visible?.push(...obstaclesIn([item]));
    },
  };
}
