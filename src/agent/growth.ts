import { labeledBoxSize, LABEL_BOX_KINDS } from '../core/textFit';
import type { ApplyIssue, Box, Item, Page } from '../core/types';
import { isOverlay } from '../core/mark';
import { visibleItems } from '../geo/page';
import { itemBounds, overlaps } from '../geo/box';
import { labelSpan } from '../geo/label';
import { isFlowNode, makeRoom, type PlaceShift } from './place';

/** A correction keeps its natural size in free space. Only collisions introduced by growth matter. */
export function allowGrowth(
  items: Item[],
  byId: Map<string, Item>,
  resized: ReadonlyMap<string, Item>,
  sized: ReadonlySet<string>,
  movable: (item: Item) => boolean,
  gap: number,
  resize: (item: Item, size: Pick<Box, 'w' | 'h'>) => void,
  shift: (move: PlaceShift) => void,
) {
  const chart = new Set<string>();
  for (const line of items)
    if (line.trunk)
      for (const end of [line.from, line.to]) if (end && 'item' in end) chart.add(end.item);
  const nodes = items.filter(isFlowNode);
  const canShift = (item: Item) => movable(item) && !chart.has(item.id) && isFlowNode(item);
  for (const [id, before] of resized) {
    const item = byId.get(id);
    if (
      !item ||
      chart.has(id) ||
      sized.has(id) ||
      item.rotation ||
      !isFlowNode(item) ||
      item.x !== before.x ||
      item.y !== before.y ||
      (item.w <= before.w && item.h <= before.h)
    )
      continue;
    const hits = (box: Box) =>
      nodes.filter((other) => {
        if (other === item) return false;
        const bounds = itemBounds(other);
        return overlaps(box, bounds) && !overlaps(before, bounds);
      });
    let blockers = hits(item);
    if (!blockers.length) continue;
    if (item.w > before.w && item.kind !== 'text' && LABEL_BOX_KINDS.has(item.kind) && item.text) {
      const fit = labeledBoxSize(item.kind, item.text, before.w, before.h, true);
      const wrapped = {
        x: item.x,
        y: item.y,
        w: before.w,
        h: Math.max(before.h, Math.ceil(fit.h)),
      };
      const vertical = hits(wrapped);
      if (
        fit.w <= before.w + 1e-6 &&
        (vertical.length === 0 ||
          (vertical.every(canShift) &&
            (vertical.length < blockers.length || blockers.some((node) => !canShift(node)))))
      ) {
        resize(item, wrapped);
        blockers = vertical;
      }
    }
    for (const other of blockers) {
      const box = itemBounds(other);
      if (!canShift(other) || !overlaps(item, box)) continue;
      const axis = box.x >= before.x + before.w ? 'x' : 'y';
      let clearance = gap;
      for (const link of items) {
        if (
          link.kind !== 'connector' ||
          !link.text ||
          !link.from ||
          !link.to ||
          !('item' in link.from) ||
          !('item' in link.to)
        )
          continue;
        const { item: a } = link.from,
          { item: b } = link.to;
        if ((a === id && b === other.id) || (b === id && a === other.id))
          clearance = Math.max(clearance, labelSpan(link.text, axis === 'x'));
      }
      const moves = makeRoom(item, other, box, id, axis, 1, clearance, items, byId, canShift);
      // A pinned neighbor further down the lane must not inherit the collision.
      const moving = new Set(moves.map((move) => move.id));
      const safe = moves.every(({ id, dx, dy }) => {
        const node = byId.get(id)!;
        if (node.kind === 'connector') return movable(node);
        const old = itemBounds(node);
        const next = { ...old, x: old.x + dx, y: old.y + dy };
        return nodes.every(
          (fixed) =>
            moving.has(fixed.id) ||
            !overlaps(next, itemBounds(fixed)) ||
            overlaps(old, itemBounds(fixed)),
        );
      });
      if (safe) moves.forEach(shift);
    }
  }
}

/** Report a pair once per affected item. Only new collisions matter for a resize. */
export function overlapWarnings(
  pages: Page[],
  added: Map<string, number>,
  moved: Map<string, number>,
  resized: Map<string, number>,
  previous: ReadonlyMap<string, Item>,
): ApplyIssue[] {
  const warnings: ApplyIssue[] = [];
  if (!added.size && !moved.size && !resized.size) return warnings;
  for (const page of pages) {
    const boxes = visibleItems(page.items)
      .filter((item) => item.kind !== 'connector' && !item.children?.length && !isOverlay(item))
      .map((item) => ({ id: item.id, box: itemBounds(item) }));
    for (const { id, box } of boxes) {
      const index = moved.get(id) ?? added.get(id) ?? resized.get(id);
      if (index === undefined) continue;
      const before = !moved.has(id) && !added.has(id) && previous.get(id);
      const other = boxes.find((candidate) => {
        if (candidate.id === id || !overlaps(box, candidate.box)) return false;
        const old = before && previous.get(candidate.id);
        return !before || !old || !overlaps(itemBounds(before), itemBounds(old));
      });
      if (other)
        warnings.push({
          index,
          code: 'OVERLAPS_EXISTING',
          message: `Item ${id}${moved.has(id) ? ', moved to make room,' : ''} overlaps ${other.id}.`,
        });
    }
  }
  return warnings;
}
