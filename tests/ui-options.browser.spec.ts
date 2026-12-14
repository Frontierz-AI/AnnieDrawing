import { expect, test, type Page } from '@playwright/test';

async function mount(page: Page, options: Record<string, unknown> = {}, hostStyle = 'inset:0') {
  await page.goto('/?blank');
  await page.waitForFunction(() => !!window.__anniedrawing?.[0]);
  await page.evaluate(
    async ({ options, hostStyle }) => {
      for (const board of [...(window.__anniedrawing ?? [])]) board.destroy();
      document.body.innerHTML = `<main id="ui-fixture" style="position:fixed;${hostStyle}"></main>`;
      const { createBoard } = await import('/src/board.ts' as string);
      createBoard(document.querySelector('#ui-fixture')!, { exposeGlobal: true, ...options });
    },
    { options, hostStyle },
  );
}

/** Toolbar children in order: a control's name, or `|` for a divider. */
function toolbarItems(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.annie-toolbar > :not(input)')].map(
      (child) => child.getAttribute('aria-label') ?? '|',
    ),
  );
}

test('an imported board offers PNG and SVG export and keeps the AnnieDrawing menu', async ({
  page,
}) => {
  await mount(page);
  await expect(page.getByRole('button', { name: 'Board menu', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('button', { name: 'PNG Image', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'SVG Image', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'AnnieDoc format', exact: true })).toHaveCount(0);
});

test('hosts can hide the AnnieDrawing menu and the export control', async ({ page }) => {
  await mount(page, { ui: { menu: false, export: false } });
  await expect(page.getByRole('button', { name: 'Board menu', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Select', exact: true })).toBeVisible();
  expect((await toolbarItems(page)).slice(-2)).toEqual(['Sticky note', 'Add image']);
});

test('export closes the toolbar after a divider and names itself in a tooltip', async ({
  page,
}) => {
  await mount(page, { ui: { menu: false, export: ['png', 'svg'], pages: false } });
  expect((await toolbarItems(page)).slice(-3)).toEqual(['Add image', '|', 'Export']);
  const trigger = page.getByRole('button', { name: 'Export', exact: true });
  const tooltip = trigger.locator('.annie-tooltip');
  await expect(tooltip).toBeHidden();
  await trigger.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText('Export');
});

test('the export menu opens beside its toolbar item and stays inside a small host', async ({
  page,
}) => {
  await mount(
    page,
    { ui: { menu: false, export: ['png', 'svg'], pages: false } },
    'left:40px;top:40px;width:1100px;height:360px;overflow:hidden',
  );
  const trigger = page.getByRole('button', { name: 'Export', exact: true });
  await trigger.click();
  const menu = page.getByRole('group', { name: 'Export', exact: true });
  await expect(menu.getByRole('button')).toHaveCount(2);
  // The menu opens where the tooltip would be.
  await expect(trigger.locator('.annie-tooltip')).toBeHidden();
  const anchor = (await trigger.boundingBox())!;
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThan(anchor.x + anchor.width);
  expect(box.x + box.width).toBeLessThanOrEqual(1140);
  expect(box.y).toBeGreaterThanOrEqual(40);
  expect(box.y + box.height).toBeLessThanOrEqual(400);
});

test('a host without the menu and page chips keeps the top edge for itself', async ({ page }) => {
  await mount(page, { ui: { menu: false, export: ['png', 'svg'], pages: false } });
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.querySelector('.annie-header')!.getBoundingClientRect().height,
    ),
  ).toBe(0);
  const { width } = page.viewportSize()!;
  for (const x of [30, width / 2, width - 30]) {
    await page.mouse.move(x, 30);
    expect(
      await page.evaluate(() => window.__anniedrawing![0].getPointer()),
      `pointer at ${x}`,
    ).toMatchObject({ inside: true });
  }
});

test('hosts can offer AnnieDoc and choose dark appearance', async ({ page }) => {
  await mount(page, { theme: 'dark', ui: { export: ['png', 'svg', 'json'] } });
  await expect(page.locator('.annie-root')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('button', { name: 'AnnieDoc format', exact: true })).toBeVisible();
});

test('auto appearance follows the system color scheme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await mount(page, { theme: 'auto' });
  await expect(page.locator('.annie-root')).toHaveAttribute('data-theme', 'dark');
});

test('a single export format downloads without opening a menu', async ({ page }) => {
  await mount(page, { ui: { menu: false, export: ['png'] } });
  await expect(page.getByRole('button', { name: 'Board menu', exact: true })).toHaveCount(0);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Export', exact: true })).toHaveCount(0);
  expect((await download).suggestedFilename()).toMatch(/\.png$/);
});
