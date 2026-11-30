import { expect, test, type Page } from '@playwright/test';
import type { Op } from '../src/core';
import { o3, o7 } from './helpers/org';

// Organization charts on the Founderz mount: the camera after `org` batches and the exported
// routes, at the request's two board sizes.

const ORG = { origin: 'agent:fellow', layout: { shape: 'org' } };
const SIZES = {
  wide: { width: 1280, height: 760 },
  call: { width: 920, height: 455 },
};

async function mount(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?blank');
  await page.waitForFunction(() => !!window.__anniedrawing?.[0]);
  await page.evaluate(async () => {
    for (const board of [...(window.__anniedrawing ?? [])]) board.destroy();
    document.body.innerHTML = '<main id="org-fixture" style="position:fixed;inset:0"></main>';
    const { createFellowBoard } = await import('/src/fellow.ts' as string);
    const board = createFellowBoard(document.querySelector('#org-fixture')!, {
      fellowName: 'Annie',
      theme: 'light',
      ui: { menu: false, export: ['png', 'svg'], pages: false },
      exposeGlobal: true,
    });
    await board.ready;
  });
}

const apply = (page: Page, ops: Op[], options: Record<string, unknown> = ORG) =>
  page.evaluate(
    ({ ops, options }) => {
      const board = window.__anniedrawing![0];
      return board.apply(ops, { ...options, expectedRevision: board.revision });
    },
    { ops, options },
  );

/** Wait for the arrival to end and the camera to rest. */
async function settle(page: Page) {
  await expect(page.locator('.annie-agent-cursor, .annie-agent-pending')).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            const board = window.__anniedrawing![0];
            const before = JSON.stringify(board.view.viewport);
            setTimeout(() => resolve(JSON.stringify(board.view.viewport) === before), 300);
          }),
      ),
    )
    .toBe(true);
}

/** Boxes of the page that are not fully inside the viewport. */
const outOfView = (page: Page) =>
  page.evaluate(() => {
    const board = window.__anniedrawing![0],
      view = board.view.viewport;
    return board.items
      .filter((item) => item.kind === 'rect')
      .filter((item) => {
        const box = board.boundsOf([item.id]);
        return (
          box.x < view.x - 0.5 ||
          box.y < view.y - 0.5 ||
          box.x + box.w > view.x + view.w + 0.5 ||
          box.y + box.h > view.y + view.h + 0.5
        );
      })
      .map((item) => item.id);
  });

/** Connectors whose exported path differs from the path the stage draws. */
const exportMismatches = (page: Page) =>
  page.evaluate(async () => {
    const board = window.__anniedrawing![0];
    const svg = new DOMParser().parseFromString(
      (await board.export('svg')) as string,
      'image/svg+xml',
    );
    const d = (root: ParentNode, id: string) =>
      root.querySelector(`[data-ad-id="${id}"] path`)?.getAttribute('d');
    return board.items
      .filter((item) => item.kind === 'connector')
      .filter((item) => !d(document, item.id) || d(document, item.id) !== d(svg, item.id))
      .map((item) => item.id);
  });

for (const [name, size] of Object.entries(SIZES)) {
  test(`an org chart and its correction are revealed whole at ${name} size`, async ({ page }) => {
    await mount(page, size);
    expect((await apply(page, o3)).ok).toBe(true);
    await settle(page);
    expect(await outOfView(page)).toEqual([]);
    expect(await exportMismatches(page)).toEqual([]);
    const correction = await apply(page, o7);
    expect(correction.ok).toBe(true);
    expect(correction.moved?.length).toBeGreaterThan(0);
    await settle(page);
    expect(await outOfView(page)).toEqual([]);
    expect(await exportMismatches(page)).toEqual([]);
  });
}

test('a correction that only lengthens labels reveals the laid-out chart', async ({ page }) => {
  await mount(page, SIZES.call);
  expect((await apply(page, o3)).ok).toBe(true);
  await settle(page);
  const result = await apply(
    page,
    [
      {
        op: 'set',
        id: 'fin',
        patch: { text: { value: 'Finance — Ahmed, about 20 at headquarters' } },
      },
    ],
    { origin: 'agent:fellow' },
  );
  expect(result.moved?.length).toBeGreaterThan(0);
  await settle(page);
  expect(await outOfView(page)).toEqual([]);
});

test('after a pan, org batches leave the camera alone', async ({ page }) => {
  await mount(page, SIZES.call);
  expect((await apply(page, o3)).ok).toBe(true);
  await settle(page);
  await page.mouse.move(400, 250);
  await page.mouse.wheel(0, 120);
  await settle(page);
  const before = await page.evaluate(() => window.__anniedrawing![0].view.viewport);
  expect((await apply(page, o7)).ok).toBe(true);
  await settle(page);
  expect(await page.evaluate(() => window.__anniedrawing![0].view.viewport)).toEqual(before);
});

test('a five-step flow keeps the created reveal', async ({ page }) => {
  await mount(page, SIZES.call);
  const steps = ['Ask', 'Draft', 'Review', 'Approve', 'Send'];
  const ops: Op[] = [
    ...steps.map((value, i): Op => ({
      op: 'add',
      item: { id: `s${i}`, kind: 'rect', text: { value } },
    })),
    ...steps.slice(1).map((_, i): Op => ({
      op: 'add',
      item: { id: `l${i}`, kind: 'arrow', from: `s${i}`, to: `s${i + 1}` },
    })),
  ];
  expect((await apply(page, ops, { origin: 'agent:fellow' })).ok).toBe(true);
  await settle(page);
  // The created reveal never goes below its lowest zoom.
  expect(await page.evaluate(() => window.__anniedrawing![0].view.zoom)).toBeGreaterThanOrEqual(
    0.6 - 1e-6,
  );
});
