import type { Box, Item } from '../core/types';
import { compactLabeledBoxSize } from '../core/textFit';
import { itemBounds } from '../geo/box';
import { TRUNK_STUB } from '../geo/trunk';
import type { PlaceShift } from './place';

// Organization charts: `layout: { shape: 'org' }` on an `agent:` batch. Solid connectors are
// reporting lines and dashed or dotted ones are second lines. Each node's manager is the source of
// its first solid incoming connector. The chart is a tidy top-down tree: one row per level, every
// manager centered over its reports, reports in the order their reporting lines were sent, and no
// two subtrees interleaved. When the chart would read below the zoom budget, managers whose
// reports have no reports of their own stack them in one column. Reporting lines the batch creates
// are stored with `trunk: true`, and the router draws them as one trunk per manager (geo/trunk.ts).
// A tree that already has trunks is an organization chart without the hint: an `agent:` batch that
// resizes one of its boxes, or adds a report to it, lays it out again.

/** Widest label line of a chart box before it wraps. */
const LABEL_WIDTH = 220;
const MIN_W = 150;
const MIN_H = 56;
/** Vertical gap between stacked reports. */
const STACK_GAP = 16;
/** Zoom the chart should read at; below it, leaf reports stack. */
const READABLE = 0.6;

export interface OrgLayout {
  /** Flattened page items after the batch ops. Nodes and connectors are changed in place. */
  items: Item[];
  /** Nodes waiting for the layout, in batch order. */
  fresh: string[];
  /** Ids the batch's adds create. */
  batch: ReadonlySet<string>;
  /** Nodes whose `w` or `h` the batch sent: their size stays. */
  sized: ReadonlySet<string>;
  /** Existing nodes the batch resized, with their size before it. */
  resized: ReadonlyMap<string, { w: number; h: number }>;
  /** No `org` hint: only trees that already have trunks are charts. */
  implicit: boolean;
  /** Connectors sent with `heads`: their heads stay. */
  headed: ReadonlySet<string>;
  /** Whether an item is a layout node, and not one that follows another node. */
  isNode: (item: Item) => boolean;
  /** Whether an existing node may move: an agent placed it and nobody moved it since. */
  movable: (item: Item) => boolean;
  shift: (shift: PlaceShift) => void;
  /** Change the size of an existing node. */
  resize: (id: string, size: { w?: number; h?: number }) => void;
  gap: number;
  /** Zoom at which the camera's fit shows a box. */
  zoom: (box: Box) => number;
}

export interface OrgResult {
  /** Fresh nodes the chart did not take, for the ordinary layout. */
  rest: string[];
  /** Connectors whose stored fields changed. */
  connectors: Set<string>;
}

const solid = (item: Item) => (item.style?.dash ?? 'solid') === 'solid';
const automatic = (end: Item['from']) =>
  !!end && 'item' in end && !end.anchor && (!end.side || end.side === 'auto');
const endId = (end: Item['from']) => (end && 'item' in end ? end.item : undefined);
const union = (boxes: Box[]): Box => {
  let [x, y, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    x = Math.min(x, b.x);
    y = Math.min(y, b.y);
    right = Math.max(right, b.x + b.w);
    bottom = Math.max(bottom, b.y + b.h);
  }
  return { x, y, w: right - x, h: bottom - y };
};
const apart = (a: Box, b: Box) =>
  Math.max(b.x - a.x - a.w, a.x - b.x - b.w, b.y - a.y - a.h, a.y - b.y - b.h);

/** A laid-out subtree: centers relative to its root's center, and its extent on each row below. */
interface Shape {
  /** Node id, center offset across, and row offset from the subtree root. */
  members: [id: string, dx: number, row: number][];
  left: number[];
  right: number[];
}

export function layoutOrg(input: OrgLayout): OrgResult {
  const { items, batch } = input;
  const S = Math.max(Math.min(input.gap, 32), input.gap * 0.4);
  // Charts are wider than flows: siblings sit closer than the flow gap, rows one gap apart.
  const H = Math.round(S * 0.75),
    V = Math.max(48, S);
  const byId = new Map(items.map((item) => [item.id, item]));
  const fresh = new Set(input.fresh.filter((id) => byId.has(id)));
  const node = (id?: string) => {
    const item = id ? byId.get(id) : undefined;
    return item && input.isNode(item) ? item : undefined;
  };
  const changed = new Set<string>();
  const links = items.filter(
    (item) =>
      item.kind === 'connector' &&
      !item.hidden &&
      endId(item.from) !== endId(item.to) &&
      node(endId(item.from)) &&
      node(endId(item.to)),
  );

  // Reporting lines drawn from each report to its manager: every node reports to at most one
  // other and someone has two or more reports. They are stored from manager to report. Without
  // the hint, only lines that touch a tree with trunks are read this way.
  const sent = links.filter((link) => batch.has(link.id) && solid(link));
  const trunked = new Set(
    links.flatMap((link) => (link.trunk ? [endId(link.from)!, endId(link.to)!] : [])),
  );
  const drawn = input.implicit
    ? sent.filter((link) => trunked.has(endId(link.from)!) || trunked.has(endId(link.to)!))
    : sent;
  const outs = new Map<string, number>(),
    ins = new Map<string, number>();
  for (const link of drawn) {
    outs.set(endId(link.from)!, (outs.get(endId(link.from)!) ?? 0) + 1);
    ins.set(endId(link.to)!, (ins.get(endId(link.to)!) ?? 0) + 1);
  }
  if (
    drawn.length > 1 &&
    [...outs.values()].every((n) => n === 1) &&
    [...ins.values()].some((n) => n > 1)
  )
    for (const link of drawn) {
      [link.from, link.to] = [link.to, link.from];
      if (link.heads) link.heads = { start: link.heads.end, end: link.heads.start };
      changed.add(link.id);
    }

  // Each node's manager: the source of its first solid incoming line that closes no loop.
  const manager = new Map<string, Item>();
  const above = (id: string, target: string) => {
    for (let at: string | undefined = id; at; at = endId(manager.get(at)?.from))
      if (at === target) return true;
    return false;
  };
  for (const link of links) {
    const from = endId(link.from)!,
      to = endId(link.to)!;
    if (solid(link) && !manager.has(to) && !above(from, to)) manager.set(to, link);
  }
  const reports = new Map<string, string[]>();
  for (const link of links) {
    const to = endId(link.to)!;
    if (manager.get(to) === link)
      reports.set(endId(link.from)!, [...(reports.get(endId(link.from)!) ?? []), to]);
  }
  const inTree = (id: string) => manager.has(id) || reports.has(id);
  const rootOf = (id: string) => {
    let at = id;
    while (manager.has(at)) at = endId(manager.get(at)!.from)!;
    return at;
  };

  const hasTrunk = (root: string) => {
    let found = false;
    walk(root, (id) => (found ||= !!manager.get(id)?.trunk));
    return found;
  };
  const charts = (root: string) => !input.implicit || hasTrunk(root);

  // Trees to lay out: those holding a fresh node or a reporting line of this batch, and trees
  // with trunks whose boxes the batch resized.
  const touched = new Set<string>();
  for (const id of fresh) if (inTree(id) && charts(rootOf(id))) touched.add(rootOf(id));
  for (const link of sent)
    if (manager.get(endId(link.to)!) === link && charts(rootOf(endId(link.from)!)))
      touched.add(rootOf(endId(link.from)!));
  const inChart = (id?: string) => !!id && inTree(id) && touched.has(rootOf(id));
  // A fresh node with only second lines sits beside the root of the tree it points at.
  const outside = new Map<string, [root: string, target: Item]>();
  for (const id of fresh) {
    if (inTree(id)) continue;
    for (const link of links) {
      const other =
        endId(link.from) === id
          ? endId(link.to)
          : endId(link.to) === id
            ? endId(link.from)
            : undefined;
      if (other && inTree(other) && charts(rootOf(other))) {
        outside.set(id, [rootOf(other), byId.get(other)!]);
        break;
      }
    }
  }
  for (const link of links) {
    if (!batch.has(link.id)) continue;
    // Without the hint, only lines of the charts this batch lays out change.
    if (
      input.implicit &&
      !inChart(endId(link.from)) &&
      !inChart(endId(link.to)) &&
      !outside.has(endId(link.from)!) &&
      !outside.has(endId(link.to)!)
    )
      continue;
    if (
      manager.get(endId(link.to)!) === link &&
      link.route === 'elbow' &&
      !link.waypoints?.length &&
      automatic(link.from) &&
      automatic(link.to) &&
      !link.trunk
    ) {
      link.trunk = true;
      changed.add(link.id);
    }
    // An organization chart has no arrowheads unless the batch asked for them. A line stored
    // reversed carries the alias arrow at its start, so both ends are cleared.
    if (!input.headed.has(link.id) && (link.heads?.end !== 'none' || link.heads.start)) {
      link.heads = { end: 'none' };
      changed.add(link.id);
    }
  }
  const linked = new Set(links.flatMap((link) => [endId(link.from), endId(link.to)]));
  const first = byId.get(input.fresh[0]);
  const caption =
    first?.kind === 'text' && !linked.has(first.id) && fresh.has(first.id) ? first.id : undefined;

  // Nodes that stay: locked, moved by a person, or placed by this batch's own coordinates.
  const stays = (id: string) => !fresh.has(id) && (batch.has(id) || !input.movable(byId.get(id)!));
  // Fresh boxes, and boxes the batch resized, fit their labels at a chart width; explicit sizes
  // stay. A chart whose resized boxes end at their old size is left as it is.
  const fits = (id: string) =>
    !input.sized.has(id) && (fresh.has(id) || (input.resized.has(id) && !stays(id)));
  const fit = (id: string) => {
    const item = byId.get(id)!;
    if (!fits(id) || !item.text?.value.trim()) return;
    if (item.kind !== 'rect' && item.kind !== 'note') return;
    const size = compactLabeledBoxSize(item.kind, item.text, LABEL_WIDTH);
    const w = Math.max(MIN_W, Math.ceil(size.w)),
      h = Math.max(MIN_H, Math.ceil(size.h));
    if (fresh.has(id)) [item.w, item.h] = [w, h];
    else if (w !== item.w || h !== item.h) input.resize(id, { w, h });
  };
  const resizedRoots = new Set<string>();
  for (const id of input.resized.keys())
    if (byId.has(id) && inTree(id) && hasTrunk(rootOf(id))) resizedRoots.add(rootOf(id));
  for (const id of input.resized.keys()) if (resizedRoots.has(rootOf(id))) fit(id);
  // A box that keeps its width and still fits its row keeps its size: the chart stays as it is.
  for (const [id, size] of input.resized) {
    if (!resizedRoots.has(rootOf(id))) continue;
    const item = byId.get(id)!;
    if (item.w !== size.w || item.h > size.h) touched.add(rootOf(id));
    else if (item.h !== size.h) input.resize(id, { h: size.h });
  }
  const charted = new Set<string>();
  for (const root of touched) walk(root, (id) => charted.add(id));
  for (const id of [...charted, ...outside.keys()]) if (fresh.has(id)) fit(id);

  function walk(id: string, visit: (id: string, depth: number) => void, depth = 0) {
    visit(id, depth);
    for (const child of reports.get(id) ?? []) walk(child, visit, depth + 1);
  }

  /** Tidy layout of a forest, with the given managers' leaf reports stacked. Relative boxes. */
  function tidy(roots: string[], stacked: ReadonlySet<string>) {
    // Fresh boxes take the height of their row, so the boxes of a row line up top and bottom.
    const depth = new Map<string, number>(),
      even: number[] = [];
    for (const root of roots)
      walk(root, (id, d) => {
        depth.set(id, d);
        const parent = endId(manager.get(id)?.from);
        if (!parent || !stacked.has(parent)) even[d] = Math.max(even[d] ?? 0, byId.get(id)!.h);
      });
    const rowH = [...even];
    const height = (id: string) => {
      const parent = endId(manager.get(id)?.from);
      return !input.sized.has(id) && !stays(id) && !(parent && stacked.has(parent))
        ? even[depth.get(id)!]
        : byId.get(id)!.h;
    };
    for (const id of stacked) {
      const kids = reports.get(id)!;
      const total =
        kids.reduce((sum, kid) => sum + byId.get(kid)!.h, 0) + STACK_GAP * (kids.length - 1);
      const d = depth.get(id)! + 1;
      rowH[d] = Math.max(rowH[d] ?? 0, total);
    }
    const shape = (id: string): Shape => {
      const { w } = byId.get(id)!;
      const kids = reports.get(id) ?? [];
      if (!kids.length) return { members: [[id, 0, 0]], left: [-w / 2], right: [w / 2] };
      if (stacked.has(id)) {
        const widest = Math.max(...kids.map((kid) => byId.get(kid)!.w));
        return {
          members: [
            [id, 0, 0],
            ...kids.map((kid): [string, number, number] => [
              kid,
              TRUNK_STUB + byId.get(kid)!.w / 2,
              1,
            ]),
          ],
          left: [-w / 2, 0],
          right: [w / 2, TRUNK_STUB + widest],
        };
      }
      const row = place(kids.map(shape));
      const mid = (row.offsets[0] + row.offsets.at(-1)!) / 2;
      return {
        members: [
          [id, 0, 0],
          ...row.members.map(([m, dx, r]): [string, number, number] => [m, dx - mid, r + 1]),
        ],
        left: [-w / 2, ...row.left.map((x) => x - mid)],
        right: [w / 2, ...row.right.map((x) => x - mid)],
      };
    };
    /** Subtrees side by side in order, each as close to the previous ones as their rows allow. */
    const place = (shapes: Shape[]) => {
      const left: number[] = [],
        right: number[] = [],
        offsets: number[] = [],
        members: Shape['members'] = [];
      for (const next of shapes) {
        let at = -Infinity;
        next.left.forEach((x, k) => {
          if (right[k] !== undefined) at = Math.max(at, right[k] + H - x);
        });
        if (!Number.isFinite(at)) at = 0;
        offsets.push(at);
        next.left.forEach((x, k) => (left[k] = Math.min(left[k] ?? Infinity, at + x)));
        next.right.forEach((x, k) => (right[k] = Math.max(right[k] ?? -Infinity, at + x)));
        for (const [m, dx, r] of next.members) members.push([m, dx + at, r]);
      }
      return { left, right, offsets, members };
    };
    const forest = place(roots.map(shape));
    const top = [0];
    for (let d = 1; d < rowH.length; d++) top[d] = top[d - 1] + (rowH[d - 1] ?? 0) + V;
    const boxes = new Map<string, Box>();
    const stackY = new Map<string, number>();
    for (const [id, dx] of forest.members) {
      const item = byId.get(id)!,
        d = depth.get(id)!,
        parent = endId(manager.get(id)?.from);
      const h = height(id);
      let y = top[d];
      if (parent && stacked.has(parent)) {
        y = stackY.get(parent) ?? top[d];
        stackY.set(parent, y + h + STACK_GAP);
      }
      boxes.set(id, { x: dx - item.w / 2, y, w: item.w, h });
    }
    return boxes;
  }

  /** The layout that reads best: as is, or with leaf reports stacked when that reads larger. */
  function best(roots: string[]) {
    const candidates = new Set<string>();
    for (const root of roots)
      walk(root, (id) => {
        const kids = reports.get(id) ?? [];
        if (kids.length > 1 && kids.every((kid) => !reports.has(kid))) candidates.add(id);
      });
    let boxes = tidy(roots, new Set());
    let zoom = input.zoom(union([...boxes.values()]));
    if (zoom < READABLE && candidates.size) {
      const stacked = tidy(roots, candidates),
        next = input.zoom(union([...stacked.values()]));
      if (next > zoom + 1e-3) [boxes, zoom] = [stacked, next];
    }
    return boxes;
  }

  /** Fresh second-line boxes beside the root row, on the side of their target. */
  function besides(root: Box, list: [string, Item][], boxes: Map<string, Box>, blockers: Box[]) {
    const center = root.x + root.w / 2;
    const cx = (item: Item) => {
      const box = boxes.get(item.id) ?? itemBounds(item);
      return box.x + box.w / 2;
    };
    for (const side of [-1, 1]) {
      const group = list
        .filter(([, target]) => (cx(target) < center ? -1 : 1) === side)
        .sort((a, b) => side * (cx(a[1]) - cx(b[1])));
      let edge = side < 0 ? root.x : root.x + root.w;
      for (const [id] of group) {
        const { w, h } = byId.get(id)!;
        let box = { x: side < 0 ? edge - H - w : edge + H, y: root.y, w, h };
        for (let step = 0; step < 64; step++) {
          const hit = [...blockers, ...boxes.values()].find((other) => apart(box, other) < H / 2);
          if (!hit) break;
          box = { ...box, x: side < 0 ? hit.x - H - w : hit.x + hit.w + H };
        }
        boxes.set(id, box);
        edge = side < 0 ? box.x : box.x + box.w;
      }
    }
  }

  const done = new Set<string>();
  const move = (id: string, box: Box) => {
    const item = byId.get(id)!;
    item.x = Math.round(box.x);
    item.y = Math.round(box.y);
    if (fresh.has(id)) item.h = Math.round(box.h);
    done.add(id);
  };
  /** Existing boxes with only second lines, all into the tree of `root`, that may move. */
  const besideOf = (root: string) => {
    const members = new Set<string>();
    walk(root, (id) => members.add(id));
    const list: [string, Item][] = [];
    for (const item of items) {
      if (!input.isNode(item) || fresh.has(item.id) || inTree(item.id) || stays(item.id)) continue;
      const others = links.flatMap((link) =>
        endId(link.from) === item.id
          ? [endId(link.to)!]
          : endId(link.to) === item.id
            ? [endId(link.from)!]
            : [],
      );
      if (others.length && others.every((other) => members.has(other)))
        list.push([item.id, byId.get(others[0])!]);
    }
    return list;
  };
  const outsideOf = (root: string) =>
    [...outside]
      .filter(([, [r]]) => r === root)
      .map(([id, [, target]]): [string, Item] => [id, target]);

  // Trees that already have nodes on the page are laid out again around their highest existing node.
  const roots = [...touched];
  const newRoots = roots.filter((root) => {
    let all = true;
    walk(root, (id) => (all &&= fresh.has(id)));
    return all;
  });
  for (const root of roots) {
    if (newRoots.includes(root)) continue;
    const boxes = best([root]);
    // The chart keeps its highest existing node in place, unless keeping a node that stays in
    // place instead is what avoids covering it: the candidate that covers fewest nodes, then
    // moves the least, wins.
    let top: string | undefined,
      shallow = Infinity;
    const fixed: string[] = [];
    walk(root, (id, d) => {
      if (!fresh.has(id) && d < shallow) [top, shallow] = [id, d];
      if (stays(id)) fixed.push(id);
    });
    const shiftFor = (anchor: string) => {
      const item = byId.get(anchor)!,
        at = boxes.get(anchor)!;
      return { dx: item.x - at.x, dy: item.y - at.y };
    };
    const score = ({ dx, dy }: { dx: number; dy: number }) => {
      let covered = 0,
        travel = 0;
      for (const [id, box] of boxes) {
        if (stays(id)) continue;
        const target = { ...box, x: box.x + dx, y: box.y + dy };
        covered += fixed.filter((other) => apart(target, itemBounds(byId.get(other)!)) < 0).length;
        if (!fresh.has(id))
          travel += Math.abs(target.x - byId.get(id)!.x) + Math.abs(target.y - byId.get(id)!.y);
      }
      return [covered, travel];
    };
    let { dx, dy } = shiftFor(top!),
      [covered, travel] = score({ dx, dy });
    for (const anchor of fixed) {
      const shift = shiftFor(anchor),
        [c, t] = score(shift);
      if (c < covered || (c === covered && t < travel))
        [{ dx, dy }, covered, travel] = [shift, c, t];
    }
    for (const [id, box] of boxes) {
      const target = { ...box, x: box.x + dx, y: box.y + dy };
      if (fresh.has(id)) move(id, target);
      else if (!stays(id)) {
        const item = byId.get(id)!,
          sx = Math.round(target.x - item.x),
          sy = Math.round(target.y - item.y);
        if (sx || sy) input.shift({ id, dx: sx, dy: sy });
        // Rows share their height, so a box grows with the tallest box of its row.
        if (Math.round(box.h) !== item.h) input.resize(id, { h: Math.round(box.h) });
      }
    }
  }
  // Second lines of trees already on the page: fresh boxes, and with a tree laid out again, the
  // boxes an agent placed beside it that only have second lines into it.
  const beside = new Set<string>();
  for (const root of [...roots, ...[...outside.values()].map(([r]) => r)]) {
    if (newRoots.includes(root) || beside.has(root)) continue;
    beside.add(root);
    const list = outsideOf(root);
    if (touched.has(root)) list.push(...besideOf(root));
    if (!list.length) continue;
    const boxes = new Map<string, Box>();
    const placing = new Set(list.map(([id]) => id));
    const blockers = items
      .filter(
        (item) =>
          input.isNode(item) && !placing.has(item.id) && (!fresh.has(item.id) || done.has(item.id)),
      )
      .map((item) => itemBounds(item));
    besides(itemBounds(byId.get(root)!), list, boxes, blockers);
    for (const [id, box] of boxes) {
      if (fresh.has(id)) move(id, box);
      else {
        const item = byId.get(id)!,
          sx = Math.round(box.x - item.x),
          sy = Math.round(box.y - item.y);
        if (sx || sy) input.shift({ id, dx: sx, dy: sy });
      }
    }
  }
  // A new chart, with its second lines and title, goes below or right of the page content.
  if (newRoots.length) {
    const order = input.fresh.filter((id) => newRoots.includes(id));
    const boxes = best(order);
    for (const root of order) besides(boxes.get(root)!, outsideOf(root), boxes, []);
    if (caption) {
      const area = union([...boxes.values()]),
        item = byId.get(caption)!;
      boxes.set(caption, { x: area.x, y: area.y - S / 2 - item.h, w: item.w, h: item.h });
    }
    const area = union([...boxes.values()]);
    const existing = items
      .filter(
        (item) =>
          input.isNode(item) && (!fresh.has(item.id) || done.has(item.id)) && !boxes.has(item.id),
      )
      .map((item) => itemBounds(item));
    let dx = -area.x,
      dy = -area.y;
    if (existing.length) {
      const content = union(existing),
        space = input.gap * 1.5;
      const right = { x: content.x + content.w + space, y: content.y },
        below = { x: content.x, y: content.y + content.h + space };
      const zoom = (at: { x: number; y: number }) =>
        input.zoom(union([content, { ...area, ...at }]));
      const at = zoom(below) > zoom(right) + 1e-3 ? below : right;
      dx = at.x - area.x;
      dy = at.y - area.y;
    }
    for (const [id, box] of boxes) move(id, { ...box, x: box.x + dx, y: box.y + dy });
  }
  return {
    rest: input.fresh.filter((id) => fresh.has(id) && !done.has(id)),
    connectors: changed,
  };
}
