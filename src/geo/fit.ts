import type { Box } from '../core/types';

type Size = Pick<Box, 'w' | 'h'>;

export function usableSize({ w, h }: Size, padding = 96): Size {
  return {
    w: Math.max(120, w - Math.min(2 * padding, w * 0.3)),
    h: Math.max(120, h - Math.min(2 * padding, h * 0.35)),
  };
}

export function fitZoom(box: Box, viewport: Size, padding = 96, min = 0.05, max = 1.5) {
  const { w, h } = usableSize(viewport, padding);
  return Math.max(min, Math.min(max, w / Math.max(1, box.w), h / Math.max(1, box.h)));
}

export const union = (boxes: Box[]): Box => {
  let [x, y, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    x = Math.min(x, b.x);
    y = Math.min(y, b.y);
    right = Math.max(right, b.x + b.w);
    bottom = Math.max(bottom, b.y + b.h);
  }
  return { x, y, w: right - x, h: bottom - y };
};
/** Signed gap along the best separating axis. */
export const apart = (a: Box, b: Box) =>
  Math.max(b.x - a.x - a.w, a.x - b.x - b.w, b.y - a.y - a.h, a.y - b.y - b.h);

/** Place the next diagram on the side that keeps both diagrams most legible. */
export function diagramOffset(area: Box, existing: Box[], gap: number, zoom: (box: Box) => number) {
  if (!existing.length) return { dx: -area.x, dy: -area.y };
  const content = union(existing),
    space = gap * 1.5;
  const right = { ...area, x: content.x + content.w + space, y: content.y };
  const below = { ...area, x: content.x, y: content.y + content.h + space };
  const at = zoom(union([content, below])) > zoom(union([content, right])) + 1e-3 ? below : right;
  return { dx: at.x - area.x, dy: at.y - area.y };
}
