import { expect, it } from 'vitest';
import { connectorLabel, createDoc, routeConnector, routePage, type Item } from '../src/core';
import { exportSVG } from '../src/porter';

function flow() {
  const d = createDoc();
  d.apply(
    [
      { op: 'add', item: { id: 'a', kind: 'rect', x: 0, y: 0 } },
      { op: 'add', item: { id: 'b', kind: 'rect', x: 520, y: 0 } },
      { op: 'add', item: { id: 'ab', kind: 'arrow', from: 'a', to: 'b', text: 'Send' } },
    ],
    { origin: 'agent:test' },
  );
  return d;
}
const block: Item = { kind: 'rect', id: 'block', x: 225, y: 0, w: 180, h: 110 };
it('isolates routes, bounds and labels per page even when exporting the whole document', () => {
  const d = flow();
  const first = { page: 'p_main' };
  const select = { ...first, kind: 'connector', within: { x: 175, y: 40, w: 350, h: 30 } };
  const before = d.describe({ ...first, freeSpace: true });
  const exportLine = () => {
    const svg = exportSVG(d.toJSON({ compact: false }), d.query());
    const start = svg.indexOf('<g data-ad-id="ab"');
    return svg.slice(start, svg.indexOf('</g>', start));
  };
  const svg = exportLine();
  expect(svg).toContain('Send');
  expect(d.query(select)).toHaveLength(1);
  d.apply([{ op: 'page.add', page: { id: 'elsewhere', name: 'Elsewhere', items: [block] } }]);
  expect(d.query(select)).toHaveLength(1);
  expect(d.describe({ ...first, freeSpace: true })).toBe(before);
  expect(exportLine()).toBe(svg);
});
it('inherits visibility through groups for layout, warnings, routing and queries', () => {
  const d = flow();
  const before = routePage(d.query());
  d.apply([
    {
      op: 'add',
      item: {
        id: 'g',
        kind: 'group',
        hidden: true,
        children: [{ kind: 'group', id: 'nested', children: [block] }],
      },
    },
  ]);
  expect(d.query({ hidden: true }).map((i) => i.id)).toEqual(['g', 'nested', 'block']);
  expect(routePage(d.toJSON({ compact: false }).pages[0].items)).toEqual(before);
  const added = d.apply(
    [{ op: 'add', item: { kind: 'rect', id: 'c' }, place: { rightOf: 'a', gap: 45 } }],
    { origin: 'agent:test' },
  );
  expect(added).toMatchObject({ ok: true, warnings: [] });
  expect(d.get('c')!.x).toBe(225);
});
it('invalidates public mutable lookups even when endpoint and label objects retain identity', () => {
  const map = new Map(
    flow()
      .query()
      .map((i) => [i.id, i]),
  );
  const line = map.get('ab')!;
  const before = routeConnector(line, map);
  const label = connectorLabel(line, map);
  map.set('block', block);
  routeConnector(line, map);
  if (line.to && 'item' in line.to) line.to.item = 'block';
  line.text!.value = 'A much longer updated label';
  expect(routeConnector(line, map)).not.toEqual(before);
  expect(routeConnector(line, map)).toEqual(routeConnector(line, new Map(map)));
  expect(connectorLabel(line, map)).not.toEqual(label);
  expect(connectorLabel(line, map)).toEqual(connectorLabel(line, new Map(map)));
});

it('refreshes labels after in-place edits to free ends, anchors and waypoints', () => {
  const map = new Map(
    flow()
      .query()
      .map((i) => [i.id, i]),
  );
  const line = map.get('ab')!;
  const free = { x: 640, y: 30 };
  const anchor: [number, number] = [1, 0.5];
  line.from = { item: 'a', anchor };
  line.to = free;
  const check = () => {
    const fresh = new Map(map);
    expect(routeConnector(line, map)).toEqual(routeConnector(line, fresh));
    expect(connectorLabel(line, map)).toEqual(connectorLabel(line, fresh));
    return connectorLabel(line, map);
  };
  const initial = check();
  free.y = 420;
  expect(check()).not.toEqual(initial);
  anchor[1] = 0.1;
  check();
  line.waypoints = [[640, 60]];
  const firstBend = check();
  line.waypoints[0][1] = -420;
  expect(check()).not.toEqual(firstBend);
});

it('hides an external mark with its target group and restores it on undo', () => {
  const d = createDoc();
  expect(
    d.apply([
      { op: 'add', item: { kind: 'group', id: 'g', children: [block] } },
      { op: 'add', item: { kind: 'mark', id: 'marker', target: 'block', mark: 'circle' } },
    ]).ok,
  ).toBe(true);
  d.apply([{ op: 'set', id: 'g', patch: { hidden: true } }]);
  expect(d.query({ hidden: false })).toHaveLength(0);
  expect(d.undo()).toBe(true);
  expect(d.query({ kind: 'mark', hidden: false })).toHaveLength(1);
});
