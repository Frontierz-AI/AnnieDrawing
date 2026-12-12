import type { AnnieDoc, Item, Query } from '../core/types';
import { clone, storedKind } from '../core/defaults';
import { hiddenIds, PageGeometry } from '../geo/page';
import { contains, flattenItems, itemBounds } from '../geo/box';
/** Filters combine with AND. A `RegExp` `g`/`y` flag is stripped so lastIndex cannot skip matches. */
export function queryDoc(doc: AnnieDoc, selector: Query = {}): Item[] {
  const kinds =
    selector.kind &&
    (Array.isArray(selector.kind) ? selector.kind : [selector.kind]).map(storedKind);
  const pattern =
    selector.text instanceof RegExp
      ? new RegExp(selector.text.source, selector.text.flags.replace(/[gy]/g, ''))
      : undefined;
  return doc.pages.flatMap((page) => {
    if (selector.page && selector.page !== page.id) return [];
    const lookup = PageGeometry.from(page.items);
    const items = selector.inside
      ? flattenItems(lookup.get(selector.inside)?.children ?? [])
      : [...lookup.values()];
    const hidden = selector.hidden === undefined ? undefined : hiddenIds(lookup.values());
    return items
      .filter((item) => {
        if (kinds && !kinds.includes(item.kind)) return false;
        if (selector.text) {
          const value = [item.text?.value, item.name, ...(item.rows?.flat() ?? [])]
            .filter(Boolean)
            .join(' ');
          if (
            typeof selector.text === 'string'
              ? !value.toLowerCase().includes(selector.text.toLowerCase())
              : !pattern!.test(value)
          )
            return false;
        }
        if (
          (hidden && hidden.has(item.id) !== selector.hidden) ||
          (selector.locked !== undefined && !!item.locked !== selector.locked)
        )
          return false;
        if (selector.within && !contains(selector.within, itemBounds(item, lookup))) return false;
        if (
          selector.data &&
          Object.entries(selector.data).some(
            ([key, value]) => JSON.stringify(item.data?.[key]) !== JSON.stringify(value),
          )
        )
          return false;
        if (selector.connectedTo) {
          const outgoing =
              item.from && 'item' in item.from && item.from.item === selector.connectedTo,
            incoming = item.to && 'item' in item.to && item.to.item === selector.connectedTo;
          const direction = selector.direction ?? 'both';
          if (
            !(direction === 'out' ? outgoing : direction === 'in' ? incoming : outgoing || incoming)
          )
            return false;
        }
        return true;
      })
      .map(clone);
  });
}
