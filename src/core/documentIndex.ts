import { clone } from './defaults';
import type { AnnieDoc, Item, Op, Page } from './types';

interface Slot {
  page: string;
  depth: number;
  parent?: string;
  index: number;
}

export interface DocumentIndex {
  items: Map<string, Item>;
  slots: Map<string, Slot>;
}

export function indexDoc(doc: AnnieDoc): DocumentIndex {
  const items = new Map<string, Item>(),
    slots = new Map<string, Slot>();
  const visit = (list: Item[], page: string, depth: number, parent?: string) => {
    list.forEach((item, index) => {
      items.set(item.id, item);
      slots.set(item.id, { page, parent, index, depth });
      if (item.children) visit(item.children, page, depth + 2, item.id);
    });
  };
  for (const page of doc.pages) visit(page.items, page.id, 4);
  return { items, slots };
}

function copyPages(doc: AnnieDoc) {
  const pages = new Map<string, Page>();
  return {
    get(id: string) {
      let page = pages.get(id);
      if (!page) {
        const source = doc.pages.find((entry) => entry.id === id)!;
        page = { ...source, items: source.items.slice() };
        pages.set(id, page);
      }
      return page;
    },
    snapshot: () => ({ ...doc, pages: doc.pages.map((page) => pages.get(page.id) ?? page) }),
  };
}

// The browser owns a separate rendering snapshot. Replace only the roots on edited paths.
// Earlier snapshots may still be in use by an asynchronous export.
export function updateSnapshot(view: AnnieDoc, changed: DocumentIndex): AnnieDoc {
  const pages = copyPages(view);
  for (const [id, item] of changed.items) {
    const { parent, page, index } = changed.slots.get(id)!;
    if (!parent) pages.get(page).items[index] = clone(item);
  }
  return pages.snapshot();
}

const localFields = new Set([
  'x',
  'y',
  'w',
  'h',
  'rotation',
  'style',
  'locked',
  'hidden',
  'name',
  'text',
]);

/**
 * A field edit cannot change membership, references or stacking. Copy each containing list once.
 * Structural edits and layout, which can mutate siblings, use a full draft.
 */
export function localDraft(doc: AnnieDoc, index: DocumentIndex, ops: Op[], agent: boolean) {
  const ids = new Set<string>();
  for (const op of ops) {
    if (op.op !== 'set' || !index.items.has(op.id)) return;
    if (
      Object.keys(op.patch).some(
        (key) => !localFields.has(key) || (agent && (key === 'text' || key === 'w' || key === 'h')),
      )
    )
      return;
    ids.add(op.id);
  }
  const pages = copyPages(doc);
  const lists = new Map<string, Item[]>();
  const copy = (id: string): Item[] => {
    const known = lists.get(id);
    if (known) return known;
    const { page, parent } = index.slots.get(id)!;
    let list: Item[];
    if (parent) {
      const siblings = copy(parent);
      const at = index.slots.get(parent)!.index;
      const group = siblings[at];
      if (group === index.items.get(parent))
        siblings[at] = { ...group, children: group.children!.slice() };
      list = siblings[at].children!;
    } else list = pages.get(page).items;
    lists.set(id, list);
    return list;
  };
  for (const id of ids) copy(id);
  const position = (id: string) => {
    const slot = index.slots.get(id)!;
    const list = lists.get(id)!;
    return { list, item: list[slot.index], index: slot.index, page: pages.get(slot.page) };
  };
  return {
    doc: pages.snapshot(),
    position,
    changes: () => ({
      slots: index.slots,
      items: new Map([...lists.keys()].map((id) => [id, position(id).item])),
    }),
  };
}
