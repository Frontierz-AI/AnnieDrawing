import type { AnnieDoc, DescribeOptions, Item } from '../core/types';
import { hiddenIds, PageGeometry } from '../geo/page';
import type { DocumentIndex } from '../core/documentIndex';
import { boundsOf, itemBounds } from '../geo/box';
import { DEFAULT_STYLE } from '../core/defaults';
import { tableSummary } from '../core/table';
import { isOverlay } from '../core/mark';
const number = (n: number) => Math.round(n * 10) / 10;
const title = (i: Item) => i.name ?? i.text?.value;
const quote = (s: string) => JSON.stringify(s.length > 160 ? `${s.slice(0, 157)}…` : s);
/**
 * Ids, kinds, and colors come from the document, which is untrusted. A plain token prints as it is;
 * anything with spaces, commas, quotes, or line breaks is quoted so it cannot fake a line or a field.
 */
const token = (s: string) => (/^[\w.:#-]{1,160}$/.test(s) ? s : quote(s));
export interface ItemStamp {
  revision: number;
  structure?: number;
  origin: string;
  /** Origin that created the item in this session; absent for items that predate the session. */
  creator?: string;
  kind: string;
  page: string;
}
export interface DescribeSession {
  written: Map<string, ItemStamp>;
  removed: Map<string, ItemStamp>;
  slots?: DocumentIndex['slots'];
}
export function describeDoc(
  doc: AnnieDoc,
  options: DescribeOptions = {},
  session?: DescribeSession,
): string {
  const pages = doc.pages.filter((page, index) =>
      options.page ? page.id === options.page : options.scope === 'page' ? index === 0 : true,
    ),
    detail = options.detail ?? 'normal',
    limit = options.maxItems ?? 100,
    since = options.since,
    selected = new Set(options.selection ?? []),
    scoped = options.ids ? new Set(options.ids) : undefined,
    lines: string[] = [];
  let shown = 0;
  const emitted = new Set<string>();
  const changed =
    since !== undefined && session
      ? (id: string) => {
          const stamp = session.written.get(id);
          return !!stamp && stamp.revision > since;
        }
      : () => true;
  const includePresent = (item: Item) => {
    if (options.scope === 'selection' && !selected.has(item.id)) return false;
    if (scoped && !scoped.has(item.id)) return false;
    return changed(item.id);
  };
  const removals = new Map<string, [string, ItemStamp][]>();
  if (since !== undefined && session && options.scope !== 'selection' && !scoped) {
    const page = options.page ?? (options.scope === 'page' ? pages[0]?.id : undefined);
    for (const [id, stamp] of session.removed) {
      if (stamp.revision <= since || (page && page !== stamp.page)) continue;
      if (!removals.has(stamp.page)) removals.set(stamp.page, []);
      removals.get(stamp.page)!.push([id, stamp]);
    }
  }
  const listRemovals = (gone: [string, ItemStamp][], deletedPage = false) => {
    const count = Math.min(gone.length, Math.max(0, limit - shown));
    for (const [id, stamp] of gone
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, count)) {
      const kind = detail === 'brief' ? '' : ' ' + token(stamp.kind);
      lines.push(
        `removed ${token(id)}${kind}${deletedPage ? ' from page ' + token(stamp.page) : ''}`,
      );
    }
    shown += count;
    const unlisted = gone.length - count;
    if (unlisted)
      lines.push(
        `${unlisted} more removal${unlisted === 1 ? '' : 's'} not listed. Increase maxItems for detail.`,
      );
  };
  const annotation = (id: string) => {
    const stamp = session?.written.get(id);
    const slot =
      since !== undefined && stamp?.structure && stamp.structure > since && session?.slots?.get(id);
    const structure = slot
      ? `, index ${slot.index} in ${slot.parent ? 'group ' + token(slot.parent) : 'page ' + token(slot.page)}`
      : '';
    return (
      structure + (detail !== 'brief' && stamp?.creator?.startsWith('agent:') ? ', by agent' : '')
    );
  };
  /** Stroke and dash when they differ from the default, quoted like fills. */
  const lineStyle = (item: Item) =>
    `${item.style?.stroke && item.style.stroke !== DEFAULT_STYLE.stroke ? `, stroke ${token(item.style.stroke)}` : ''}${item.style?.dash && item.style.dash !== DEFAULT_STYLE.dash ? `, dash ${token(item.style.dash)}` : ''}`;
  let any = false;
  for (const page of pages) {
    const lookup = PageGeometry.from(page.items);
    const all = [...lookup.values()];
    const hidden = hiddenIds(all);
    const items = all.filter(includePresent);
    const gone = removals.get(page.id) ?? [];
    removals.delete(page.id);
    if (since !== undefined && !items.length && !gone.length) continue;
    any = true;
    const count = items.length + gone.length;
    lines.push(
      `Page ${quote(page.name)} (${token(page.id)}): ${count} item${count === 1 ? '' : 's'}.${selected.size && since === undefined ? ` Selection: ${[...selected].map(token).join(', ')}.` : ''}`,
    );
    if (!items.length && !gone.length) {
      lines.push('An empty board, ready for your first idea.');
      continue;
    }
    const sorted = items
      .filter((i) => i.kind !== 'connector' && !isOverlay(i))
      .sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const item of sorted) {
      if (shown >= limit) continue;
      shown++;
      emitted.add(item.id);
      const b = itemBounds(item, lookup),
        label = title(item);
      let line = `${token(item.id)} ${token(item.kind)}${item.kind === 'image' && item.pending === true ? ' (pending)' : ''}${item.kind === 'table' ? tableSummary(item, quote) : ''}${label ? ` ${quote(label)}` : ''}`;
      if (detail !== 'brief')
        line += ` at (${number(b.x)},${number(b.y)}) ${number(b.w)}×${number(b.h)}${item.style?.fill ? `, fill ${token(item.style.fill)}` : ''}${lineStyle(item)}${hidden.has(item.id) ? ', hidden' : ''}${item.locked ? ', locked' : ''}`;
      if (item.children?.length)
        line += ` contains ${item.children.map((i) => token(i.id)).join(', ')}`;
      if (detail === 'full' && item.data)
        line += ` [${Object.entries(item.data)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, value]) => `data.${token(key)}=${JSON.stringify(value)}`)
          .join(', ')}]`;
      lines.push(line + annotation(item.id));
    }
    const connections = items.filter((i) => i.kind === 'connector');
    if (connections.length) {
      lines.push('Connections:');
      for (const item of connections) {
        if (shown >= limit) continue;
        shown++;
        emitted.add(item.id);
        const endpoint = (p: Item['from']) =>
          !p ? 'unset' : 'item' in p ? token(p.item) : `(${number(p.x)},${number(p.y)})`;
        const line = `  ${token(item.id)}: ${endpoint(item.from)} → ${endpoint(item.to)}${title(item) ? ` ${quote(title(item)!)}` : ''} (${item.route ?? 'straight'})`;
        lines.push(line + (detail !== 'brief' ? lineStyle(item) : '') + annotation(item.id));
      }
    }
    const marks = items.filter(isOverlay);
    if (marks.length) {
      lines.push('Marks:');
      for (const item of marks) {
        if (shown >= limit) continue;
        shown++;
        emitted.add(item.id);
        const b = itemBounds(item, lookup),
          target = String(item.target);
        let line = `  ${token(item.id)}: ${token(item.mark ?? 'highlight')} on ${token(target)}${item.match ? ` ${quote(item.match)}` : ''}${lookup.has(target) ? '' : ' (target missing)'}`;
        if (detail !== 'brief')
          line += ` at (${number(b.x)},${number(b.y)}) ${number(b.w)}×${number(b.h)}${item.style?.fill ? `, fill ${token(item.style.fill)}` : ''}${lineStyle(item)}`;
        lines.push(line + annotation(item.id));
      }
    }
    listRemovals(gone);
    if (options.relations && detail !== 'brief') {
      const relations: string[] = [];
      for (let i = 0; i < Math.min(sorted.length, 20); i++) {
        const a = sorted[i],
          b = sorted[i + 1];
        if (!b) continue;
        const gap = b.x - a.x - a.w;
        if (gap >= 0 && Math.abs(a.y - b.y) < 5)
          relations.push(
            `${token(a.id)} is left of ${token(b.id)}, tops aligned, gap ${number(gap)}`,
          );
      }
      if (relations.length) lines.push(`Layout: ${relations.join('; ')}.`);
    }
    if (options.freeSpace) {
      const space = all.filter((item) => !isOverlay(item) && !hidden.has(item.id));
      if (space.length) {
        const b = boundsOf(space, lookup);
        lines.push(
          `Free space: right of content from x=${number(b.x + b.w + 40)}; below content from y=${number(b.y + b.h + 40)}.`,
        );
      }
    }
    const omitted = items.filter((item) => !emitted.has(item.id));
    if (omitted.length) {
      const clusters = new Map<string, number>();
      for (const item of omitted) {
        const key = `near (${Math.floor(item.x / 600) * 600},${Math.floor(item.y / 600) * 600})`;
        clusters.set(key, (clusters.get(key) ?? 0) + 1);
      }
      lines.push(
        `${omitted.length} more items not listed: ${[...clusters]
          .slice(0, 8)
          .map(([key, count]) => `${count} ${key}`)
          .join(
            '; ',
          )}${clusters.size > 8 ? `; ${clusters.size - 8} more clusters` : ''}.${options.overflowHint ? ' Use query() or increase maxItems for detail.' : ''}`,
      );
    }
  }
  if (removals.size) {
    any = true;
    listRemovals([...removals.values()].flat(), true);
  }
  if (since !== undefined && !any) return `No changes since revision ${since}.`;
  return lines.join('\n');
}
