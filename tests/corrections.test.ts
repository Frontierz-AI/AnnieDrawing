import { describe, expect, it } from 'vitest';
import { createDoc, overlaps, routePage, type Op } from '../src/core';
import { boxesOverlap, FELLOW, measure, ops, run, SCENARIOS, VIEWPORT } from './helpers/scenarios';

const medium = 'Confirmar el pedido con el proveedor';
const long = 'Revisar disponibilidad y condiciones de entrega con el proveedor';
const change: Op[] = [{ op: 'set', id: 'a', patch: { text: long } }];

describe('agent label corrections', () => {
  it('keeps the scenario nodes, routes and labels clear at both viewport sizes', () => {
    for (const viewport of [VIEWPORT, { w: 920, h: 455 }]) {
      for (const entry of SCENARIOS) {
        const { doc } = run(entry, { viewport });
        const nodes = doc
          .query({ kind: ['rect', 'ellipse', 'diamond', 'note'] })
          .filter((item) => item.text?.value);
        for (const { id } of nodes)
          for (const text of ['Confirmar el pedido', medium, long]) {
            const label = [entry.name, viewport.w, id, text].join(' ');
            const before = doc.toJSON();
            const result = doc.apply([{ op: 'set', id, patch: { text } }], { ...FELLOW, viewport });
            expect(result, label).toMatchObject({ ok: true, warnings: [] });
            const { overlaps, through, nodes } = measure(doc, viewport);
            expect(overlaps, label).toEqual([]);
            expect(through, label).toEqual([]);
            for (const { label: box } of routePage(doc.query()))
              if (box)
                expect(
                  nodes.some((node) => boxesOverlap(node, box)),
                  label,
                ).toBe(false);
            expect(doc.undo(), label).toBe(true);
            expect(doc.toJSON(), label).toEqual(before);
          }
      }
    }
  });

  function crowded() {
    const doc = createDoc();
    doc.apply(ops('a:rect "A"', 'b:rect "B"', 'c:rect "C"', 'ab: a > b', 'bc: b > c'), FELLOW);
    const a = doc.get('a')!;
    doc.apply([{ op: 'add', item: { kind: 'rect', id: 'below', x: a.x, y: a.y + a.h + 1 } }]);
    return doc;
  }

  it('opens space downstream as one reversible edit when wrapping alone cannot fit', () => {
    const doc = crowded();
    const before = doc.toJSON();
    const preview = doc.apply(change, { ...FELLOW, dryRun: true });
    expect(doc.toJSON()).toEqual(before);
    const result = doc.apply(change, FELLOW);
    expect(result).toEqual(preview);
    expect(result).toMatchObject({ ok: true, warnings: [], moved: ['b', 'c'] });
    expect(measure(doc).overlaps).toEqual([]);
    const after = doc.toJSON();
    expect(doc.undo()).toBe(true);
    expect(doc.toJSON()).toEqual(before);
    expect(doc.redo()).toBe(true);
    expect(doc.toJSON()).toEqual(after);
  });

  it('restores fixed placement after undo and redo, even when coordinates repeat', () => {
    const doc = crowded();
    const x = doc.get('b')!.x;
    const at = (x: number) => [{ op: 'set' as const, id: 'b', patch: { x } }];
    doc.apply(at(x + 1), FELLOW);
    expect(doc.undo()).toBe(true);
    expect(doc.apply(change, { ...FELLOW, dryRun: true }).moved).toContain('b');
    expect(doc.redo()).toBe(true);
    expect(doc.apply(change, { ...FELLOW, dryRun: true }).moved).toBeUndefined();
    doc.apply(at(x), { origin: 'user' });
    expect(doc.apply(change, FELLOW).moved).toBeUndefined();
    expect(doc.get('b')!.x).toBe(x);
  });

  it('restores automatic placement after undoing a long series of merged drags', () => {
    const doc = crowded();
    const x = doc.get('b')!.x;
    for (let i = 1; i <= 12; i++)
      doc.apply([{ op: 'set', id: 'b', patch: { x: x + i } }], { origin: 'user', merge: true });
    expect(doc.undo()).toBe(true);
    expect(doc.get('b')!.x).toBe(x);
    expect(doc.apply(change, FELLOW).moved).toContain('b');
  });

  it.each(['lock', 'drag', 'explicit', 'no-layout'])(
    'keeps a fixed neighbor and reports both ids (%s)',
    (policy) => {
      const doc = crowded();
      if (policy === 'lock') doc.apply([{ op: 'set', id: 'b', patch: { locked: true } }]);
      if (policy === 'drag' || policy === 'explicit')
        doc.apply([{ op: 'set', id: 'b', patch: { x: doc.get('b')!.x + 1 } }], {
          origin: policy === 'drag' ? 'user' : FELLOW.origin,
        });
      const b = doc.get('b')!;
      const result = doc.apply(change, {
        ...FELLOW,
        ...(policy === 'no-layout' ? { layout: 'none' as const } : {}),
      });
      expect(doc.get('b')).toEqual(b);
      expect(overlaps(doc.get('a')!, b)).toBe(true);
      expect(result).toMatchObject({
        ok: true,
        warnings: [{ code: 'OVERLAPS_EXISTING', index: 0, message: 'Item a overlaps b.' }],
      });
    },
  );
});
