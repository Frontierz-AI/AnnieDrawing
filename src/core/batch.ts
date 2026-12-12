import { flattenItems } from '../geo/page';
import { clone } from './defaults';
import { itemId, uniqueItemId } from './ids';
import { PLACE_KEYS } from './item';
import { OpSchema, schemaError } from './schema';
import type { ApplyIssue, EndpointInput, Item, NewItem, Op } from './types';

interface IndexedOp {
  index: number;
  value: Op;
}
export type PrepareOp = (op: Op, origin: string) => Op | Omit<ApplyIssue, 'index'>;

/** Keep input indices through structural validation, ID assignment and browser checks. */
export function prepareBatch(
  ops: Op[],
  origin: string,
  existing: ReadonlyMap<string, Item>,
  prepare?: PrepareOp,
) {
  const valid: IndexedOp[] = [],
    failures: ApplyIssue[] = [];
  for (const [index, value] of ops.entries()) {
    const message = schemaError(OpSchema, value, `ops[${index}]`);
    if (message) failures.push({ index, code: 'INVALID_OP', message });
    else valid.push({ index, value });
  }
  const creates =
    origin.startsWith('agent:') &&
    valid.some(
      ({ value }) =>
        value.op === 'add' ||
        value.op === 'page.add' ||
        (value.op === 'set' && value.patch.children),
    );
  const warnings = creates ? remapAgentCreateIds(existing, valid) : [];
  const batch: Op[] = [],
    source: number[] = [];
  for (const { index, value } of valid) {
    // Measurement and editor conflicts must refer to the ID that will actually be edited.
    const op = prepare?.(value, origin) ?? value;
    if ('op' in op) {
      batch.push(op);
      source.push(index);
    } else failures.push({ ...op, index });
  }
  return { batch, source, warnings, failures };
}

/**
 * Agent creates keep colliding ids by storing `id_1`, `id_2`, … and rewriting
 * same-batch place (including `place` on the item), parent, and endpoint refs.
 */
function remapAgentCreateIds(
  existing: ReadonlyMap<string, Item>,
  batch: IndexedOp[],
): ApplyIssue[] {
  const taken = new Set(existing.keys());
  const alias = new Map<string, string>();
  // A remove, or a set that replaces children, frees those ids for later creates in the batch.
  const release = (items: Item[] | undefined) =>
    flattenItems(items ?? []).forEach((item) => taken.delete(item.id));
  const warnings: ApplyIssue[] = [];
  const claim = (requested: string, index: number) => {
    const id = uniqueItemId(requested, taken);
    taken.add(id);
    if (!alias.has(requested)) alias.set(requested, id);
    if (id !== requested)
      warnings.push({
        index,
        code: 'ID_REMAPPED',
        message: `Item id ${requested} was already in use; stored as ${id}.`,
      });
    return id;
  };
  const assignTree = (item: NewItem | Item, index: number) => {
    if (item.id) item.id = claim(item.id, index);
    item.children?.forEach((child) => assignTree(child, index));
  };
  const rewriteId = (id: string | undefined | null) => (id && alias.has(id) ? alias.get(id)! : id);
  const rewriteEndpoint = (value: EndpointInput | undefined) => {
    if (typeof value === 'string') return rewriteId(value) ?? value;
    if (value && 'item' in value) return { ...value, item: rewriteId(value.item) ?? value.item };
    return value;
  };
  const rewritePlace = (place: unknown) => {
    if (!place || typeof place !== 'object') return;
    const record = place as Record<string, unknown>;
    for (const key of PLACE_KEYS) {
      const target = record[key];
      if (typeof target !== 'string') continue;
      const next = rewriteId(target);
      if (typeof next === 'string') record[key] = next;
    }
  };
  const rewriteTree = (item: NewItem | Item) => {
    if ('from' in item && item.from !== undefined)
      (item as NewItem).from = rewriteEndpoint(item.from as EndpointInput);
    if ('to' in item && item.to !== undefined)
      (item as NewItem).to = rewriteEndpoint(item.to as EndpointInput);
    if ('place' in item) rewritePlace(item.place);
    if (typeof item.target === 'string') item.target = rewriteId(item.target) ?? item.target;
    item.children?.forEach(rewriteTree);
  };
  // In batch order, so an op before a create still refers to the item already on the board.
  for (const entry of batch) {
    const { index } = entry;
    const op = clone(entry.value);
    entry.value = op;
    if (op.op === 'add') {
      op.item.id ??= itemId();
      assignTree(op.item, index);
      rewriteTree(op.item);
      if (op.parent) op.parent = rewriteId(op.parent)!;
      rewritePlace(op.place);
    } else if (op.op === 'page.add') {
      op.page.items?.forEach((item) => assignTree(item, index));
      op.page.items?.forEach(rewriteTree);
    } else if (op.op === 'set') {
      op.id = rewriteId(op.id)!;
      if (op.patch.from !== undefined) op.patch.from = rewriteEndpoint(op.patch.from);
      if (op.patch.to !== undefined) op.patch.to = rewriteEndpoint(op.patch.to);
      if (typeof op.patch.target === 'string') op.patch.target = rewriteId(op.patch.target);
      if (Array.isArray(op.patch.children)) {
        release(existing.get(op.id)?.children);
        op.patch.children.forEach((child) => assignTree(child, index));
        op.patch.children.forEach(rewriteTree);
      }
    } else if (op.op === 'remove') {
      op.id = rewriteId(op.id)!;
      if (existing.has(op.id)) release([existing.get(op.id)!]);
    } else if (op.op === 'order') op.id = rewriteId(op.id)!;
    else if (op.op === 'reparent') {
      op.id = rewriteId(op.id)!;
      if (op.parent) op.parent = rewriteId(op.parent)!;
    }
  }
  return warnings;
}
