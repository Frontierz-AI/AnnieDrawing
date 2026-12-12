import { describe, expect, it } from 'vitest';
import { createDoc, type DocModel, type Item, type Op } from '../src/core';
import { node, o1, o2, o3, o5, o6, o7, o8 } from './helpers/org';
import type { Point } from '../src/core/types';
import { routeConnector } from '../src/geo/router';
import { exportSVG } from '../src/porter';
import { FELLOW, FOUNDERZ, fitZoom, measure, VIEWPORT } from './helpers/scenarios';

const ORG = { ...FELLOW, layout: { shape: 'org' as const } };
const CALL = { w: 920, h: 455 };

function chart(...batches: Op[][]) {
  const doc = createDoc(undefined, FOUNDERZ);
  const results = batches.map((batch) => doc.apply(batch, ORG));
  for (const result of results) expect(result.errors).toEqual([]);
  return { doc, results };
}
const itemsOf = (doc: DocModel) => doc.toJSON({ compact: false }).pages[0].items;
const near = (a: number, b: number) => Math.abs(a - b) <= 1;
const horizontals = (points: Point[]) =>
  points.slice(1).flatMap((p, i) => (p.y === points[i].y && p.x !== points[i].x ? [p.y] : []));

/**
 * The trunk checks of the request, for every manager with two or more solid reporting lines into
 * one row below it. Returns the managers checked.
 */
function trunks(doc: DocModel): string[] {
  const items = itemsOf(doc);
  const byId = new Map(items.map((item) => [item.id, item]));
  const families = new Map<string, Item[]>();
  for (const item of items)
    if (item.kind === 'connector' && (item.style?.dash ?? 'solid') === 'solid') {
      const from = (item.from as { item: string }).item;
      families.set(from, [...(families.get(from) ?? []), item]);
    }
  const checked: string[] = [];
  for (const [id, family] of families) {
    const parent = byId.get(id)!;
    const children = family.map((link) => byId.get((link.to as { item: string }).item)!);
    if (family.length < 2 || new Set(children.map((child) => child.y)).size > 1) continue;
    checked.push(id);
    const cx = parent.x + parent.w / 2,
      bottom = parent.y + parent.h;
    const levels = new Set<number>();
    family.forEach((link, i) => {
      const points = routeConnector(link, items).points;
      const child = children[i];
      expect(near(points[0].x, cx) && near(points[0].y, bottom), `${link.id} leaves`).toBe(true);
      const end = points.at(-1)!;
      expect(near(end.x, child.x + child.w / 2) && near(end.y, child.y), `${link.id} enters`).toBe(
        true,
      );
      horizontals(points).forEach((y) => levels.add(y));
    });
    expect([...levels].length, `${id} levels`).toBe(1);
    const [level] = levels;
    expect(level).toBeGreaterThan(bottom);
    expect(level).toBeLessThan(children[0].y);
    const mid =
      (children[0].x + children[0].w / 2 + children.at(-1)!.x + children.at(-1)!.w / 2) / 2;
    expect(near(cx, mid), `${id} centered`).toBe(true);
    const xs = children.map((child) => child.x);
    expect(xs, `${id} order`).toEqual([...xs].sort((a, b) => a - b));
  }
  return checked;
}

const segments = (points: Point[]) => points.slice(1).map((p, i) => [points[i], p] as const);
const overlap = ([a, b]: readonly [Point, Point], [c, d]: readonly [Point, Point]) =>
  (a.y === b.y && c.y === d.y && a.y === c.y
    ? Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) -
      Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x))
    : a.x === b.x && c.x === d.x && a.x === c.x
      ? Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) -
        Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y))
      : 0) > 0.5;

/**
 * The second-line checks of the 0.9.1 request: at most three bends, no segment on a trunk or on
 * another second line, nothing above the root row or left of the leftmost box.
 */
function secondLines(doc: DocModel, root: string) {
  const items = itemsOf(doc),
    byId = new Map(items.map((item) => [item.id, item]));
  const routes = items
    .filter((item) => item.kind === 'connector')
    .map((item) => ({ item, points: routeConnector(item, items).points }));
  const top = byId.get(root)!.y,
    left = Math.min(...items.filter((item) => item.kind === 'rect').map((item) => item.x));
  const dashed = routes.filter((r) => r.item.style?.dash);
  for (const dash of dashed) {
    const id = dash.item.id;
    expect(dash.points.length - 2, `${id} bends`).toBeLessThanOrEqual(3);
    for (const point of dash.points) {
      expect(point.y, `${id} above the root row`).toBeGreaterThanOrEqual(top);
      expect(point.x, `${id} left of the chart`).toBeGreaterThanOrEqual(left);
    }
    for (const other of routes.filter((r) => r.item.trunk || (r.item.style?.dash && r !== dash)))
      for (const one of segments(dash.points))
        for (const segment of segments(other.points))
          expect(overlap(one, segment), `${id} on ${other.item.id}`).toBe(false);
  }
  return dashed.length;
}

const node9 = [
  node('gm', 'General manager'),
  node('ops', 'Operations'),
  node('sales', 'Sales'),
  node('fin', 'Finance'),
  node('cs', 'Customer service'),
  node('it', 'IT'),
  node('wh', 'Warehouse'),
  node('tr', 'Transport'),
  node('pl', 'Planning'),
  ...(
    [
      ['a1', 'gm', 'ops'],
      ['a2', 'gm', 'sales'],
      ['a3', 'gm', 'fin'],
      ['a4', 'gm', 'cs'],
      ['a5', 'gm', 'it'],
      ['b1', 'ops', 'wh'],
      ['b2', 'ops', 'tr'],
      ['b3', 'ops', 'pl'],
    ] as const
  ).map(([id, from, to]): Op => ({ op: 'add', item: { id, kind: 'arrow', from, to } })),
  {
    op: 'add',
    item: {
      id: 'd1',
      kind: 'arrow',
      from: 'cs',
      to: 'sales',
      style: { dash: 'dashed' },
      text: { value: 'Client escalations' },
    },
  } as Op,
];
const label = (id: string, value: string): Op => ({ op: 'set', id, patch: { text: { value } } });
const leads = [
  label('gm', 'General manager — Morgan'),
  label('ops', 'Operations — Pieter, about 140 people'),
  label('sales', 'Sales — Lotte, 12 people'),
  label('fin', 'Finance — Ahmed, 8 people'),
  label('cs', 'Customer service — Sanne, 20 people'),
  label('it', 'IT — Bram, 6 people'),
];

function clean(doc: DocModel) {
  const result = measure(doc);
  expect(result.through).toEqual([]);
  expect(result.overlaps).toEqual([]);
  return result;
}

describe('organization chart layout', () => {
  it('o1 hangs three reports from one trunk', () => {
    const { doc } = chart(o1);
    expect(trunks(doc)).toEqual(['ceo']);
    clean(doc);
    const items = itemsOf(doc);
    for (const link of items.filter((item) => item.kind === 'connector')) {
      expect(link.trunk).toBe(true);
      expect(link.heads).toEqual({ end: 'none' });
    }
  });

  it('o2 centers the manager over an unbalanced tree and reads at 0.6 or more', () => {
    const { doc } = chart(o2);
    expect(trunks(doc)).toEqual(['gm', 'adm']);
    expect(clean(doc).zoom).toBeGreaterThanOrEqual(0.6);
  });

  it('o2 in a call-sized board stacks the leaf reports on a spine', () => {
    const doc = createDoc(undefined, FOUNDERZ);
    doc.apply(o2, { ...ORG, viewport: CALL });
    expect(trunks(doc)).toEqual(['gm']);
    const { bounds } = clean(doc);
    expect(fitZoom(bounds, CALL)).toBeGreaterThanOrEqual(0.49);
    const items = itemsOf(doc),
      byId = new Map(items.map((item) => [item.id, item]));
    const adm = byId.get('adm')!;
    for (const [id, to] of [
      ['b1', 'legal'],
      ['b2', 'proc'],
      ['b3', 're'],
      ['b4', 'maint'],
    ]) {
      const points = routeConnector(byId.get(id)!, items).points,
        child = byId.get(to)!;
      expect(points).toEqual([
        { x: adm.x + adm.w / 2, y: adm.y + adm.h },
        { x: adm.x + adm.w / 2, y: child.y + child.h / 2 },
        { x: child.x, y: child.y + child.h / 2 },
      ]);
    }
  });

  it('o3 keeps the batch order and places second-line boxes outside the rows', () => {
    const { doc } = chart(o3);
    expect(trunks(doc)).toContain('gm');
    clean(doc);
    const items = itemsOf(doc),
      byId = new Map(items.map((item) => [item.id, item]));
    const row = ['fin', 'hr', 'sales', 'ops', 'mkt', 'adm'].map((id) => byId.get(id)!);
    expect(row.map((item) => item.x)).toEqual(row.map((item) => item.x).sort((a, b) => a - b));
    const gm = byId.get('gm')!;
    for (const id of ['cfo', 'ghr']) expect(byId.get(id)!.y, id).toBe(gm.y);
    for (const id of ['d1', 'd2']) expect(byId.get(id)!.trunk).toBeUndefined();
    // No dashed segment lies on a trunk, and no solid connector goes above the root row.
    const routes = items
      .filter((item) => item.kind === 'connector')
      .map((item) => ({ item, points: routeConnector(item, items).points }));
    expect(secondLines(doc, 'gm')).toBe(2);
    for (const route of routes.filter((r) => !r.item.style?.dash))
      for (const point of route.points) expect(point.y).toBeGreaterThanOrEqual(gm.y + gm.h);
  });

  it('o5 puts nine reports on one trunk', () => {
    const { doc } = chart(o5);
    expect(trunks(doc)).toEqual(['ceo']);
    clean(doc);
  });

  it('o6 centers every manager over three levels', () => {
    const { doc } = chart(o6);
    expect(trunks(doc)).toContain('ceo');
    clean(doc);
  });

  it('o7 adds a seventh report to the trunk in a later batch and lists what moved', () => {
    const { doc, results } = chart(o2, o7);
    expect(trunks(doc)).toContain('gm');
    clean(doc);
    const items = itemsOf(doc),
      byId = new Map(items.map((item) => [item.id, item]));
    const row = ['fin', 'hr', 'sales', 'ops', 'mkt', 'adm', 'it'].map((id) => byId.get(id)!);
    expect(new Set(row.map((item) => item.y)).size).toBe(1);
    expect(row.map((item) => item.x)).toEqual(row.map((item) => item.x).sort((a, b) => a - b));
    expect(results[1].moved).toEqual(expect.arrayContaining(['fin', 'adm']));
    expect(results[1].moved).not.toContain('gm');
  });

  it('o7 keeps a report a person moved, and still reaches it', () => {
    const doc = createDoc(undefined, FOUNDERZ);
    doc.apply(o2, ORG);
    const hr = doc.get('hr')!;
    doc.apply([{ op: 'set', id: 'hr', patch: { y: hr.y + 160 } }], { origin: 'user' });
    const result = doc.apply(o7, ORG);
    expect(result.moved).not.toContain('hr');
    expect(doc.get('hr')!.y).toBe(hr.y + 160);
    clean(doc);
  });

  it('o7 keeps a locked report where it is', () => {
    const doc = createDoc(undefined, FOUNDERZ);
    doc.apply(o2, ORG);
    const fin = doc.get('fin')!;
    doc.apply([{ op: 'set', id: 'fin', patch: { locked: true } }], { origin: 'user' });
    const result = doc.apply(o7, ORG);
    expect(result.moved).not.toContain('fin');
    expect(doc.get('fin')!.x).toBe(fin.x);
    clean(doc);
  });

  it('moves a report to another manager when a later batch moves its reporting line', () => {
    const doc = createDoc(undefined, FOUNDERZ);
    doc.apply(o2, ORG);
    const result = doc.apply(
      [
        { op: 'remove', id: 'b1' },
        { op: 'add', item: { id: 'b5', kind: 'arrow', from: 'gm', to: 'legal' } },
      ],
      ORG,
    );
    expect(result.ok).toBe(true);
    expect(result.moved).toContain('legal');
    expect(doc.get('legal')!.y).toBe(doc.get('fin')!.y);
    expect(doc.get('b5')!.trunk).toBe(true);
    expect(trunks(doc)).toEqual(['gm', 'adm']);
    clean(doc);
  });

  it('keeps unconnected nodes out of the chart', () => {
    const { doc } = chart([
      { op: 'add', item: { id: 'title', kind: 'text', text: { value: 'Michel hotels' } } },
      ...o1,
      node('note', 'Open question: who owns IT?'),
    ]);
    const ceo = doc.get('ceo')!,
      title = doc.get('title')!;
    expect(title.y + title.h).toBeLessThanOrEqual(ceo.y);
    // Not fitted as a chart box: it keeps the default height of a grown agent box.
    expect(doc.get('note')!.h).toBe(110);
    clean(doc);
  });

  it('o8 reads reporting lines drawn upward and puts the manager on top', () => {
    const { doc } = chart(o8);
    const items = itemsOf(doc),
      byId = new Map(items.map((item) => [item.id, item]));
    for (const id of ['a', 'b', 'c', 'd'])
      expect(byId.get(id)!.y).toBeGreaterThan(byId.get('ceo')!.y);
    for (const id of ['x1', 'x2', 'x3', 'x4']) {
      expect((byId.get(id)!.from as { item: string }).item).toBe('ceo');
      // Sent without heads, so neither end draws one after the reversal.
      expect(byId.get(id)!.heads).toEqual({ end: 'none' });
    }
    expect(trunks(doc)).toEqual(['ceo']);
  });

  it('reloads to the same routes', () => {
    const { doc } = chart(o3);
    const saved = doc.toJSON();
    const items = itemsOf(doc),
      again = itemsOf(createDoc(saved, FOUNDERZ));
    const route = (list: Item[]) =>
      list
        .filter((item) => item.kind === 'connector')
        .map((item) => routeConnector(item, list).points);
    expect(route(again)).toEqual(route(items));
  });

  it('exports the trunks as drawn', () => {
    const { doc } = chart(o1);
    const json = doc.toJSON(),
      items = json.pages[0].items;
    const svg = exportSVG(json, items);
    for (const link of items.filter((item) => item.kind === 'connector')) {
      const d = routeConnector(link, items)
        .points.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`)
        .join(' ');
      expect(svg).toContain(d);
    }
  });

  it('undo and redo restore the chart and its trunks', () => {
    const { doc } = chart(o2, o7);
    const after = JSON.stringify(itemsOf(doc));
    doc.undo();
    expect(doc.get('it')).toBeUndefined();
    doc.redo();
    expect(JSON.stringify(itemsOf(doc))).toBe(after);
  });

  it('a person dragging a report above its manager gets an ordinary elbow for that line', () => {
    const { doc } = chart(o1);
    const ceo = doc.get('ceo')!;
    doc.apply([{ op: 'set', id: 'b', patch: { y: ceo.y - 200 } }], { origin: 'user' });
    const items = itemsOf(doc),
      link = items.find((item) => item.id === 'x2')!;
    const points = routeConnector(link, items).points;
    expect(points[0].y).not.toBe(ceo.y + ceo.h);
    clean(doc);
    // The other two reports still share the trunk.
    const ceoBottom = { x: ceo.x + ceo.w / 2, y: ceo.y + ceo.h };
    for (const id of ['x1', 'x3'])
      expect(
        routeConnector(
          items.find((item) => item.id === id)!,
          items,
        ).points[0],
      ).toEqual(ceoBottom);
  });
});

describe('organization chart corrections', () => {
  for (const viewport of [VIEWPORT, CALL])
    for (const hint of [true, false])
      it(`longer labels lay the chart out again at ${viewport.w}x${viewport.h}, ${hint ? 'with' : 'without'} the hint`, () => {
        const doc = createDoc(undefined, FOUNDERZ);
        doc.apply(node9, { ...ORG, viewport });
        const first = JSON.stringify(itemsOf(doc));
        const result = doc.apply(leads, hint ? { ...ORG, viewport } : { ...FELLOW, viewport });
        expect(result.errors).toEqual([]);
        expect(result.moved?.length).toBeGreaterThan(0);
        expect(result.moved).not.toContain('gm');
        expect(trunks(doc)).toContain('gm');
        clean(doc);
        const row = ['ops', 'sales', 'fin', 'cs', 'it'].map((id) => doc.get(id)!);
        expect(new Set(row.map((item) => item.y)).size).toBe(1);
        expect(new Set(row.map((item) => item.h)).size).toBe(1);
        expect(row.map((item) => item.x)).toEqual(row.map((item) => item.x).sort((a, b) => a - b));
        // A label that keeps its box size moves nothing.
        const same = doc.apply([label('fin', 'Finance — Ahmed, 9 people')], FELLOW);
        expect(same.moved ?? []).toEqual([]);
        doc.undo();
        doc.undo();
        expect(JSON.stringify(itemsOf(doc))).toBe(first);
      });

  for (const viewport of [VIEWPORT, CALL])
    it(`second lines run between the rows after a correction at ${viewport.w}x${viewport.h}`, () => {
      const doc = createDoc(undefined, FOUNDERZ);
      doc.apply(o3, { ...ORG, viewport });
      doc.apply(o7, { ...ORG, viewport });
      clean(doc);
      expect(secondLines(doc, 'gm')).toBe(2);
    });

  it('exports copies of the stored connectors with their trunks', () => {
    const { doc } = chart(o3, o7);
    const json = doc.toJSON(),
      items = json.pages[0].items;
    // As `board.export` does: the items to draw are copies, not the stored objects.
    const svg = exportSVG(json, structuredClone(items));
    for (const link of items.filter((item) => item.kind === 'connector')) {
      const d = routeConnector(link, items)
        .points.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`)
        .join(' ');
      expect(svg, link.id).toContain(d);
    }
  });

  it('boxes with only second lines follow the root when the chart is laid out again', () => {
    const doc = createDoc(undefined, FOUNDERZ);
    doc.apply(o3, ORG);
    const gm = doc.get('gm')!;
    doc.apply([{ op: 'set', id: 'gm', patch: { x: gm.x + 400 } }], { origin: 'user' });
    const result = doc.apply(o7, ORG);
    expect(result.moved).toEqual(expect.arrayContaining(['cfo', 'ghr']));
    const root = doc.get('gm')!;
    expect(root.x).toBe(gm.x + 400);
    for (const id of ['cfo', 'ghr']) {
      const box = doc.get(id)!;
      expect(box.y, id).toBe(root.y);
      expect(box.x + box.w, id).toBeLessThan(root.x);
    }
    clean(doc);
    expect(secondLines(doc, 'gm')).toBe(2);
  });

  it('a box a person moved keeps its place, with its second line', () => {
    const doc = createDoc(undefined, FOUNDERZ);
    doc.apply(o3, ORG);
    const cfo = doc.get('cfo')!;
    doc.apply([{ op: 'set', id: 'cfo', patch: { y: cfo.y - 200 } }], { origin: 'user' });
    const result = doc.apply(o7, ORG);
    expect(result.moved).not.toContain('cfo');
    expect(doc.get('cfo')!.y).toBe(cfo.y - 200);
  });

  it('a report added without the hint joins the chart', () => {
    const doc = createDoc(undefined, FOUNDERZ);
    doc.apply(o3, ORG);
    const result = doc.apply(o7, FELLOW);
    expect(result.errors).toEqual([]);
    const link = doc.get('a7')!;
    expect(link.trunk).toBe(true);
    expect(link.heads).toEqual({ end: 'none' });
    expect(doc.get('it')!.y).toBe(doc.get('fin')!.y);
    expect(trunks(doc)).toContain('gm');
    clean(doc);
  });

  it('a batch without the hint leaves charts without trunks and other diagrams alone', () => {
    const doc = createDoc(undefined, FOUNDERZ);
    doc.apply(node9, FELLOW);
    const result = doc.apply(leads, FELLOW);
    expect(result.moved ?? []).toEqual([]);
    expect(itemsOf(doc).some((item) => item.trunk)).toBe(false);
  });

  it('lines drawn from reports to their manager are read upward without the hint', () => {
    const doc = createDoc(undefined, FOUNDERZ);
    doc.apply(o3, ORG);
    const result = doc.apply(
      [
        node('it', 'IT'),
        node('qa', 'Quality'),
        { op: 'add', item: { id: 'u1', kind: 'arrow', from: 'it', to: 'gm' } },
        { op: 'add', item: { id: 'u2', kind: 'arrow', from: 'qa', to: 'gm' } },
      ],
      FELLOW,
    );
    expect(result.errors).toEqual([]);
    for (const id of ['u1', 'u2']) {
      const link = doc.get(id)!;
      expect((link.from as { item: string }).item, id).toBe('gm');
      expect(link.trunk, id).toBe(true);
    }
    expect(doc.get('it')!.y).toBe(doc.get('fin')!.y);
    expect(trunks(doc)).toContain('gm');
    clean(doc);
  });

  it('a second line reaches a stacked report between the rows', () => {
    const doc = createDoc(undefined, FOUNDERZ);
    doc.apply(o2, { ...ORG, viewport: CALL });
    doc.apply(
      [
        node('gl', 'Group legal'),
        {
          op: 'add',
          item: { id: 'd9', kind: 'arrow', from: 'gl', to: 'legal', style: { dash: 'dashed' } },
        },
      ],
      { ...ORG, viewport: CALL },
    );
    clean(doc);
    expect(secondLines(doc, 'gm')).toBe(1);
    // Down from the box, along a gap between rows, into the top of the stacked report.
    const legal = doc.get('legal')!,
      gl = doc.get('gl')!,
      gm = doc.get('gm')!,
      points = routeConnector(doc.get('d9')!, itemsOf(doc)).points;
    expect(points[0].y).toBe(gl.y + gl.h);
    expect(points.at(-1)!.y).toBe(legal.y);
    for (const y of horizontals(points)) expect(y).toBeGreaterThan(gm.y + gm.h);
  });
});

it('lays out generated reporting line ids like named ones and reflows on a line alone', () => {
  const shape = (named: boolean) => {
    const staff = ['A', 'B', 'C', 'D'];
    const { doc } = chart([
      ...staff.map((id) => ({ op: 'add' as const, item: { kind: 'rect', id, text: id } })),
      ...['B', 'C'].map((to) => ({
        op: 'add' as const,
        item: { kind: 'arrow', from: 'A', to, ...(named ? { id: 'A' + to } : {}) },
      })),
    ]);
    expect(trunks(doc)).toEqual(['A']);
    const before = doc.toJSON();
    const result = doc.apply(
      [{ op: 'add', item: { kind: 'arrow', from: 'A', to: 'D', ...(named ? { id: 'AD' } : {}) } }],
      FELLOW,
    );
    expect(doc.get(result.created[0])).toMatchObject({ trunk: true, heads: { end: 'none' } });
    expect(trunks(doc)).toEqual(['A']);
    const after = doc.toJSON();
    expect(doc.undo()).toBe(true);
    expect(doc.toJSON()).toEqual(before);
    expect(doc.redo()).toBe(true);
    expect(doc.toJSON()).toEqual(after);
    expect(
      doc.apply(
        [{ op: 'set', id: 'C', patch: { text: 'Dirección de operaciones y atención al cliente' } }],
        FELLOW,
      ).ok,
    ).toBe(true);
    expect(trunks(doc)).toEqual(['A']);
    return itemsOf(doc).map((item) => (item.kind === 'connector' ? { ...item, id: '' } : item));
  };
  expect(shape(false)).toEqual(shape(true));
});
