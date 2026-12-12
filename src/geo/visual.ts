import type { Box, Item } from '../core/types';
import { itemBounds, type ItemLookup } from './box';
import { union } from './fit';
import { connectorLabel, routeConnector, type OutlineResolver } from './router';

export const dotRadius = (stroke: number) => Math.max(3, stroke * 2);
export const arrowLength = (stroke: number) => Math.max(10, stroke * 4.5);

/** Bounds for framing and culling. Labels and arrowheads never become routing obstacles. */
export function visualBounds(item: Item, lookup: ItemLookup, outline?: OutlineResolver): Box {
  if (item.kind !== 'connector') return itemBounds(item, lookup, outline);
  const { bounds, points } = routeConnector(item, lookup, outline);
  const label = connectorLabel(item, lookup, outline);
  const stroke = item.style?.strokeWidth ?? 2;
  const boxes = [
    {
      x: bounds.x - stroke / 2,
      y: bounds.y - stroke / 2,
      w: bounds.w + stroke,
      h: bounds.h + stroke,
    },
  ];
  if (label) boxes.push(label);
  for (const end of ['start', 'end'] as const) {
    const head = item.heads?.[end] ?? (end === 'end' ? 'arrow' : 'none');
    if (head === 'none') continue;
    const r = head === 'dot' ? dotRadius(stroke) : arrowLength(stroke) + stroke / 2;
    const point = end === 'start' ? points[0] : points.at(-1)!;
    boxes.push({ x: point.x - r, y: point.y - r, w: 2 * r, h: 2 * r });
  }
  return union(boxes);
}
