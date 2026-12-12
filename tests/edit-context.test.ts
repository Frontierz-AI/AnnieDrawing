import { describe, expect, it } from 'vitest';
import { runTool } from '../src/agent';
import { createDoc, type Op } from '../src/core';

const ops: Op[] = [{ op: 'add', item: { kind: 'rect', id: 'a' } }];

describe('agent read and write context', () => {
  it('wraps the three read shapes only on request, and guards a commit', async () => {
    const doc = createDoc();
    const context = doc.context;
    expect(context).toMatchObject({ pageId: doc.toJSON().pages[0].id, revision: 0 });
    for (const name of ['board_describe', 'board_read', 'board_query']) {
      const result = await runTool(doc, name);
      expect(await runTool(doc, name, { withContext: true })).toEqual({ context, result });
    }
    const input = { ops, expectedContext: context };
    expect(await runTool(doc, 'board_apply', input)).toMatchObject({ ok: true });
    expect(await runTool(doc, 'board_apply', input)).toMatchObject({
      ok: false,
      errors: [{ code: 'STALE_REVISION' }],
    });
    expect(doc.query()).toHaveLength(1);
    expect(doc.toJSON()).not.toHaveProperty('sessionId');
  });

  it('rejects a stale session even at the same revision and page', () => {
    const doc = createDoc();
    const expectedContext = doc.context;
    doc.load(doc.toJSON());
    expect(doc.context.sessionId).not.toBe(expectedContext.sessionId);
    for (const options of [{}, { dryRun: true }, { lenient: true }]) {
      expect(doc.apply(ops, { ...options, expectedContext })).toMatchObject({
        ok: false,
        errors: [{ code: 'STALE_CONTEXT' }],
      });
    }
    const before = doc.context;
    doc.clear();
    expect(doc.context.sessionId).not.toBe(before.sessionId);
    expect(doc.revision).toBe(0);
  });

  it('reports the original field path to JS and tools before resolving ids', async () => {
    const doc = createDoc();
    const malformed = [...ops, { op: 'add', item: { kind: 'rect', w: -1 } }] as Op[];
    expect(doc.apply(malformed, { origin: 'agent:a' }).errors[0]).toMatchObject({
      index: 1,
      message: expect.stringContaining('ops[1].item.w'),
    });
    expect(await runTool(doc, 'board_apply', { ops: malformed })).toMatchObject({
      error: { code: 'INVALID_INPUT', message: expect.stringContaining('ops[1].item.w') },
    });
    const batch = [
      { op: 'page.add' },
      ...ops,
      { op: 'add', item: { kind: 'group', children: 'broken' } },
      { op: 'add', item: { kind: 'arrow', from: 'a', to: 5 } },
      { op: 'set', id: 'missing', patch: { x: 1 } },
      ...ops,
    ] as Op[];
    expect(doc.apply(batch, { origin: 'agent:a' }).ok).toBe(false);
    expect(doc.query()).toHaveLength(0);
    const result = doc.apply(batch, { origin: 'agent:a', lenient: true });
    expect(result.created).toEqual(['a', 'a_1']);
    expect(result.skipped?.map((i) => i.index)).toEqual([0, 2, 3, 4]);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ index: 5, code: 'ID_REMAPPED' }),
    );
  });
});

it('rejects cyclic tool input before traversing a nested item schema', async () => {
  const item: { kind: string; children: unknown[] } = { kind: 'group', children: [] };
  item.children.push(item);
  const doc = createDoc();
  expect(await runTool(doc, 'board_apply', { ops: [{ op: 'add', item }] })).toMatchObject({
    ok: false,
    error: { code: 'INVALID_INPUT', message: expect.stringContaining('Circular') },
  });
  expect(doc.revision).toBe(0);
});

it('checks the final layout of lenient adds before committing any out-of-bounds coordinates', () => {
  const doc = createDoc();
  doc.apply([{ op: 'add', item: { kind: 'rect', id: 'limit', x: 1000000, y: 1000000 } }]);
  const before = doc.toJSON();
  const result = doc.apply(
    [
      { op: 'remove', id: 'missing' },
      { op: 'add', item: { kind: 'rect', id: 'b' } },
    ],
    { origin: 'agent:test', lenient: true },
  );
  expect(result).toMatchObject({
    ok: false,
    created: [],
    skipped: [{ index: 0 }],
    errors: [{ index: 1, code: 'INVALID_DOCUMENT' }],
  });
  expect(doc.toJSON()).toEqual(before);
});
