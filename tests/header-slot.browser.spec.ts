import { expect, test, type Page } from '@playwright/test';

const HOST_UI = { menu: false, export: ['png', 'svg'], pages: false };

/** A host with a control of its own between two siblings; the control goes to `ui.headerEnd`. */
async function mount(
  page: Page,
  { ui = {}, hostStyle = '', theme = 'light', entry = 'createBoard' } = {},
) {
  await page.goto('/?blank');
  await page.waitForFunction(() => !!window.__anniedrawing?.[0]);
  await page.evaluate(
    async ({ ui, hostStyle, theme, entry }) => {
      for (const board of [...(window.__anniedrawing ?? [])]) board.destroy();
      document.body.innerHTML = `<style>
          .host-close { align-self: stretch; aspect-ratio: 1; min-height: 40px; padding: 0;
            color: var(--ad-ui-text); background: var(--ad-ui-bg);
            border: 1px solid var(--ad-ui-border); box-shadow: var(--ad-shadow); }
          .host-close:hover { background: var(--ad-ui-surface); }
        </style>
        <main id="slot-fixture" style="position:fixed;inset:0;${hostStyle}"><i id="before"></i><button class="host-close" aria-label="Close"></button><i id="after"></i></main>`;
      const host = document.querySelector<HTMLElement>('#slot-fixture')!;
      const slot = host.querySelector<HTMLElement>('.host-close')!;
      slot.addEventListener(
        'click',
        () => (slot.dataset.clicks = `${+(slot.dataset.clicks ?? 0) + 1}`),
      );
      const module = await import(
        (entry === 'createFellowBoard' ? '/src/fellow.ts' : '/src/board.ts') as string
      );
      module[entry](host, { exposeGlobal: true, theme, ui: { ...ui, headerEnd: slot } });
    },
    { ui, hostStyle, theme, entry },
  );
}

/** Boxes relative to the board (none for a hidden control), and the header's children in order. */
function layout(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector('.annie-root')!.getBoundingClientRect();
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element || getComputedStyle(element).display === 'none') return undefined;
      const rect = element.getBoundingClientRect();
      return { x: rect.x - root.x, y: rect.y - root.y, w: rect.width, h: rect.height };
    };
    const header = document.querySelector('.annie-header')!;
    return {
      board: { w: root.width, h: root.height },
      header: box('.annie-header')!,
      brand: box('.annie-brand'),
      controls: box('.annie-chrome'),
      slot: box('.host-close')!,
      order: [...header.children].map((child) => child.getAttribute('aria-label')),
      overflow: header.scrollWidth - header.clientWidth,
    };
  });
}

for (const [width, height, size, inset] of [
  [390, 700, 48, 12],
  [920, 455, 40, 8],
] as const) {
  test(`a host element lines up with Board controls at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mount(page, {
      ui: HOST_UI,
      hostStyle: '--ad-header-inset-end:100px',
      entry: 'createFellowBoard',
    });
    const { board, controls, slot, order } = await layout(page);
    expect(order).toEqual(['Board controls', 'Close']);
    expect(controls).toMatchObject({ w: size, h: size });
    // Stretched to the row with an aspect ratio of 1, it is the size of Board controls.
    expect(slot).toMatchObject({ y: controls!.y, w: size, h: size });
    expect(slot.x - (controls!.x + controls!.w)).toBe(8);
    expect(board.w - (slot.x + slot.w)).toBe(inset + 100);
  });
}

test('alone in the header, a host element keeps its size and the rest of the top edge is the board', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await mount(page, { ui: HOST_UI, hostStyle: '--ad-header-inset-end:100px' });
  const { board, header, controls, slot } = await layout(page);
  expect(controls).toBeUndefined();
  expect(slot).toMatchObject({ w: 40, h: 40 });
  expect(header.h).toBe(40);
  expect(board.w - (slot.x + slot.w)).toBe(24 + 100);
  const inside = async (x: number) => {
    await page.mouse.move(x, header.y + header.h / 2);
    return (await page.evaluate(() => window.__anniedrawing![0].getPointer()))?.inside;
  };
  for (const x of [30, 640, slot.x - 20, slot.x + slot.w + 20])
    expect(await inside(x), `pointer at ${x}`).toBe(true);
  expect(await inside(slot.x + slot.w / 2)).toBe(false);
});

test('beside the menu on a desktop board, a host element takes the height of the row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await mount(page);
  const { board, brand, controls, slot } = await layout(page);
  expect(controls).toBeUndefined();
  expect(brand).toMatchObject({ x: 24, h: 46 });
  expect(slot).toMatchObject({ y: brand!.y, w: 46, h: 46 });
  expect(board.w - (slot.x + slot.w)).toBe(24);
  // A short desktop board has a smaller menu: the element keeps its size and the two share a center.
  await page.setViewportSize({ width: 1280, height: 600 });
  const short = await layout(page);
  expect(short.brand!.h).toBe(36);
  expect(short.slot).toMatchObject({ y: short.header.y, w: 40, h: 40 });
  expect(short.brand!.y + 18).toBe(short.slot.y + 20);
});

for (const width of [390, 360]) {
  test(`the menu, Board controls and a host element fit a ${width}px board`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await mount(page);
    const { board, brand, controls, slot, order, overflow } = await layout(page);
    expect(order).toEqual(['Board menu', 'Board controls', 'Close']);
    expect(brand!.x).toBe(12);
    expect(brand!.x + brand!.w).toBeLessThan(controls!.x);
    expect(slot.x - (controls!.x + controls!.w)).toBe(8);
    expect(board.w - (slot.x + slot.w)).toBe(12);
    expect(overflow).toBe(0);
  });
}

test('destroy returns a host element to its place', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await mount(page, { ui: HOST_UI });
  const children = () =>
    page.evaluate(() =>
      [...document.querySelector('#slot-fixture')!.children].map(
        (child) => child.id || child.className,
      ),
    );
  expect(await children()).toEqual(['before', 'after', 'annie-root']);
  await page.evaluate(() => window.__anniedrawing![0].destroy());
  expect(await children()).toEqual(['before', 'host-close', 'after']);
  // A host that makes a new board in the same container finds its element there again.
  const again = await page.evaluate(async () => {
    const host = document.querySelector<HTMLElement>('#slot-fixture')!;
    const { createBoard } = await import('/src/board.ts' as string);
    const board = createBoard(host, { ui: { headerEnd: host.querySelector('.host-close') } });
    const placed = !!host.querySelector('.annie-header > .host-close');
    board.destroy();
    const loose = document.createElement('button');
    createBoard(host, { ui: { headerEnd: loose } }).destroy();
    const detached = !loose.parentNode;
    // An element the host takes back while the board lives stays where the host put it.
    const last = createBoard(host, { ui: { headerEnd: loose } });
    document.body.append(loose);
    last.destroy();
    const kept = loose.parentNode === document.body;
    loose.remove();
    return { placed, detached, kept };
  });
  expect(again).toEqual({ placed: true, detached: true, kept: true });
  expect(await children()).toEqual(['before', 'host-close', 'after']);
});

test('a press on a host element closes an open menu and still clicks it', async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await mount(page, { ui: HOST_UI });
  const slot = page.getByRole('button', { name: 'Close', exact: true });
  const controls = page.getByRole('button', { name: 'Board controls', exact: true });
  await controls.click();
  const menu = page.getByRole('group', { name: 'Board controls', exact: true });
  await expect(menu).toBeVisible();
  await slot.click();
  await expect(menu).toBeHidden();
  await expect(slot).toHaveAttribute('data-clicks', '1');
  // The host element follows Board controls in the tab order.
  await controls.focus();
  // Safari reaches buttons with Option+Tab unless full keyboard access is on.
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await expect(slot).toBeFocused();
});

for (const theme of ['light', 'dark'] as const) {
  test(`a host element reads the chrome's colors in the ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await mount(page, { theme });
    const look = (selector: string) =>
      page.evaluate((selector) => {
        const style = getComputedStyle(document.querySelector(selector)!);
        return [style.color, style.backgroundColor, style.borderTopColor, style.boxShadow];
      }, selector);
    const controls = await look('.annie-chrome');
    expect(controls[1]).toBe(theme === 'dark' ? 'rgb(25, 54, 56)' : 'rgb(255, 255, 255)');
    expect(await look('.host-close')).toEqual(controls);
    const hover = async (name: string) => {
      const control = page.getByRole('button', { name, exact: true });
      await control.hover();
      return control.evaluate((element) => getComputedStyle(element).backgroundColor);
    };
    expect(await hover('Close')).toBe(await hover('Board controls'));
  });
}
