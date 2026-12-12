import type { Board } from '../board';
import { addParent } from '../core/item';
import { tableRows } from '../core/table';
import type { ApplyIssue, Op } from '../core/types';
import { measureText } from './measure';

export const locked = { code: 'LOCKED', message: 'Unlock the selection before editing it.' };

function writesDraft(board: Board, editor: HTMLElement, { id, patch }: Extract<Op, { op: 'set' }>) {
  if (editor.closest<HTMLElement>('[data-ad-id]')?.dataset.adId !== id) return false;
  const cell = editor.dataset.adCell;
  if (!cell)
    return (
      typeof patch.text === 'string' ||
      (Object.hasOwn(patch, 'text') && (!patch.text || Object.hasOwn(patch.text, 'value')))
    );
  if (Object.keys(patch.cells ?? {}).some((key) => key.split(',').map(Number).join(',') === cell))
    return true;
  if (!Object.hasOwn(patch, 'rows')) return false;
  const [r, c] = cell.split(',').map(Number);
  return (
    tableRows({ rows: patch.rows as string[][] })[r]?.[c] !== tableRows(board.get(id)!)[r]?.[c]
  );
}

export function prepareBoardOp(
  board: Board,
  editor: HTMLElement | undefined,
  op: Op,
  origin: string,
): Op | Omit<ApplyIssue, 'index'> {
  const parent = op.op === 'add' ? addParent(op) : op.op === 'reparent' ? op.parent : undefined;
  if (origin === 'user') {
    if (op.op === 'set' && op.patch.locked === false && Object.keys(op.patch).length === 1)
      return op;
    if (parent && board.isLocked(parent)) return locked;
    if (
      (op.op === 'set' || op.op === 'remove' || op.op === 'order' || op.op === 'reparent') &&
      board.isLocked(op.id)
    )
      return locked;
  }
  if (editor && op.op === 'set' && writesDraft(board, editor, op))
    return {
      code: 'EDIT_CONFLICT',
      message: `Finish editing ${op.id} before changing its open text or cell.`,
    };

  const agent = origin.startsWith('agent:');
  if (op.op === 'add') {
    let item = op.item;
    if (item.kind === 'text' && (item.autoWidth ?? agent)) {
      const label = typeof item.text === 'string' ? { value: item.text } : item.text;
      item = {
        ...item,
        autoWidth: true,
        ...(label && measureText(board.host.ownerDocument, label)),
      };
    }
    return { ...op, item, ...(!op.page && !parent ? { page: board.pageId } : {}) };
  }
  if (op.op === 'set' && (op.patch.text || op.patch.autoWidth)) {
    const item = board.get(op.id);
    if (item?.kind === 'text' && (op.patch.autoWidth ?? item.autoWidth ?? agent)) {
      const label = op.patch.text;
      const text = { ...item.text, ...(typeof label === 'string' ? { value: label } : label) };
      if (text.value !== undefined)
        return {
          ...op,
          patch: {
            ...op.patch,
            ...measureText(board.host.ownerDocument, { ...text, value: text.value }),
          },
        };
    }
  }
  return op;
}
