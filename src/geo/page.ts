import type { Item } from '../core/types';

function collect(items: Item[], visible: boolean): Item[] {
  const out: Item[] = [];
  function walk(list: Item[]) {
    for (const item of list) {
      if (visible && item.hidden) continue;
      out.push(item);
      if (item.children) walk(item.children);
    }
  }
  walk(items);
  return out;
}

export const flattenItems = (items: Item[]) => collect(items, false);
export const visibleItems = (items: Item[]) => collect(items, true);

/** A single page or draft frame. Replace the lookup before changing any of its geometry. */
export class PageGeometry extends Map<string, Item> {
  static from(roots: Item[]) {
    return new PageGeometry(flattenItems(roots).map((item) => [item.id, item]));
  }
}

/** Hidden groups also hide their descendants, including nested groups. */
export function hiddenIds(items: Iterable<Item>) {
  const hidden = new Set<string>();
  const hide = (item: Item) => {
    if (hidden.has(item.id)) return;
    hidden.add(item.id);
    item.children?.forEach(hide);
  };
  const marks: Item[] = [];
  for (const item of items) {
    if (item.hidden) hide(item);
    else if (item.kind === 'mark') marks.push(item);
  }
  for (const mark of marks) if (mark.target && hidden.has(mark.target)) hidden.add(mark.id);
  return hidden;
}
