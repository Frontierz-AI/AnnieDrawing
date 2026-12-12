import type { ChangeLog, ChangeSlice, DocModel, Item } from './types';
import type { ItemStamp } from '../agent/describe';
import type { DocumentIndex } from './documentIndex';
import { clone } from './defaults';
import { itemId } from './ids';
import { LIMITS } from './schema';

export const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const geometry = (item: Item) => [item.x, item.y, item.w, item.h, item.rotation ?? 0].join();

/** Session data lives outside the portable document. Loading a drawing starts a new session. */
export class Session {
  readonly id = itemId();
  revision = 0;
  readonly written = new Map<string, ItemStamp>();
  readonly removed = new Map<string, ItemStamp>();
  private log: ChangeSlice[] = [];
  private placed = new Set<string>();

  agentPlaced(id: string) {
    return this.placed.has(id);
  }

  commit(
    slice: Omit<ChangeSlice, 'revision'>,
    before: DocumentIndex,
    after: DocumentIndex,
    pinned?: ReadonlySet<string>,
    restore?: ReadonlyMap<string, boolean>,
  ) {
    const { origin, ops } = slice;
    const revision = ++this.revision;
    const placements = new Map<string, boolean>();
    const structural = new Set(
      ops.flatMap((op) => (op.op === 'order' || op.op === 'reparent' ? [op.id] : [])),
    );
    for (const [id, item] of after.items) {
      const prev = before.items.get(id);
      const slot = after.slots.get(id)!;
      const changedOrder = structural.has(id);
      if (!changedOrder && equal(prev, item)) continue;
      const gone = this.removed.get(id);
      const prior = this.written.get(id);
      const creator = prev ? prior?.creator : gone ? gone.creator : origin;
      this.written.set(id, {
        revision,
        origin,
        kind: item.kind,
        page: slot.page,
        creator,
        structure: changedOrder ? revision : prior?.structure,
      });
      this.removed.delete(id);
      if (!prev || geometry(prev) !== geometry(item)) {
        const previous = this.placed.has(id);
        const onlySize = prev && prev.x === item.x && prev.y === item.y;
        const placed =
          restore?.get(id) ??
          (origin.startsWith('agent:') && !pinned?.has(id) && (!onlySize || previous));
        if (prev) placements.set(id, previous);
        if (placed) this.placed.add(id);
        else this.placed.delete(id);
      }
    }
    // A local draft shares the slot map and contains only changed branches.
    if (before.slots !== after.slots)
      for (const [id, item] of before.items) {
        if (after.items.has(id)) continue;
        const creator = this.written.get(id)?.creator;
        this.written.delete(id);
        placements.set(id, this.placed.delete(id));
        this.removed.set(id, {
          revision,
          origin,
          kind: item.kind,
          page: before.slots.get(id)!.page,
          creator,
        });
      }
    this.log.push({ ...slice, revision, ops: clone(ops) });
    if (this.log.length > LIMITS.maxSessionLog) this.log.shift();
    return { revision, placements };
  }

  changesSince(since: number, options?: Parameters<DocModel['changesSince']>[1]): ChangeLog {
    const cursor = this.revision;
    if (!Number.isFinite(since) || since >= cursor) return { cursor, since, changes: [] };
    const oldest = this.log[0];
    if (oldest && since + 1 < oldest.revision)
      return { cursor, since, changes: [], truncated: true };
    const origin = options?.origin;
    const changes = this.log.filter(
      (slice) =>
        slice.revision > since &&
        (origin === undefined ||
          (origin === 'agent' ? slice.origin.startsWith('agent:') : slice.origin === origin)),
    );
    return { cursor, since, changes: clone(changes) };
  }
}
