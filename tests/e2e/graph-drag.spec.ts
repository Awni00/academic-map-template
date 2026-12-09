import { expect, test, type Page } from "@playwright/test";

/**
 * Node dragging on the writing map, which ships with `drag: "resettle"`.
 *
 * Both tests start from a cooled simulation on purpose. While the layout is
 * still warm every frame repaints and nodes move on their own, so "the node
 * moved" and "the layout reheated" would both be true with the guards deleted.
 */
type Glyph = { x: number; y: number; a: number; e: number; f: number };
type GlyphWindow = { __glyphs: Glyph[] };

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as GlyphWindow).__glyphs = [];
    const arc = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc = function (
      this: CanvasRenderingContext2D,
      ...args: unknown[]
    ) {
      // Full-opacity arcs are glyphs; the selection glow paints translucent.
      // The first frame can paint nodes the simulation has not placed yet.
      if (
        this.canvas.closest(".graph-canvas") &&
        this.globalAlpha === 1 &&
        typeof args[0] === "number"
      ) {
        const m = this.getTransform();
        const glyphs = (window as unknown as GlyphWindow).__glyphs;
        glyphs.push({ x: args[0], y: args[1] as number, a: m.a, e: m.e, f: m.f });
        if (glyphs.length > 4000) glyphs.splice(0, 2000);
      }
      return (arc as (...rest: unknown[]) => void).apply(this, args);
    } as typeof CanvasRenderingContext2D.prototype.arc;
  });
});

const glyphCount = (page: Page) =>
  page.evaluate(() => (window as unknown as GlyphWindow).__glyphs.length);

const clearGlyphs = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as GlyphWindow).__glyphs = [];
  });

async function waitForCooldown(page: Page) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const before = await glyphCount(page);
    await page.waitForTimeout(700);
    if ((await glyphCount(page)) === before) return;
  }
  throw new Error("graph never stopped repainting; cannot test the cooled case");
}

/**
 * Settle the map and return the circle node standing furthest from any other,
 * with its graph position and its centre in page px, so a press on it is
 * unambiguous.
 */
async function settledNode(page: Page) {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto("/writing");
  const canvas = page.locator(".graph-canvas canvas");
  await expect(canvas).toHaveCount(1, { timeout: 60_000 });
  await expect.poll(() => glyphCount(page)).toBeGreaterThan(20);
  await waitForCooldown(page);
  // A theme flip repaints one static frame, which is exactly one of each glyph.
  await clearGlyphs(page);
  await page.evaluate(() => {
    document.documentElement.dataset.theme =
      document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  });
  await page.waitForTimeout(500);
  const glyphs = await page.evaluate(() => (window as unknown as GlyphWindow).__glyphs);
  const box = (await canvas.boundingBox())!;
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  const placed = glyphs.map((glyph) => ({
    ...glyph,
    zoom: glyph.a / dpr,
    pageX: box.x + (glyph.x * glyph.a + glyph.e) / dpr,
    pageY: box.y + (glyph.y * glyph.a + glyph.f) / dpr
  }));
  const gap = (p: (typeof placed)[number]) =>
    Math.min(
      ...placed
        .filter((q) => q !== p)
        .map((q) => Math.hypot(q.pageX - p.pageX, q.pageY - p.pageY))
    );
  const node = [...placed].sort((p, q) => gap(q) - gap(p))[0];
  await clearGlyphs(page);
  return node;
}

test("a right-button drag leaves the node where it was", async ({ page }) => {
  const node = await settledNode(page);
  await page.mouse.move(node.pageX, node.pageY);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(node.pageX + 60, node.pageY + 60, { steps: 6 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(400);

  // Had it been grabbed, the node would now paint under the pointer.
  const dropped = { x: node.x + 60 / node.zoom, y: node.y + 60 / node.zoom };
  const painted = await page.evaluate(() => (window as unknown as GlyphWindow).__glyphs);
  expect(painted.some((g) => Math.hypot(g.x - dropped.x, g.y - dropped.y) < 0.5)).toBe(false);
});

test("a drag carried away and brought back does not also select", async ({ page }) => {
  const node = await settledNode(page);
  // The map opens with nothing selected, so a title in the panel afterwards
  // means the drag also selected its node.
  const title = page.locator(".preview-pane .node-panel__title");
  await expect(title).toHaveCount(0);

  await page.mouse.move(node.pageX, node.pageY);
  await page.mouse.down();
  await page.mouse.move(node.pageX + 80, node.pageY, { steps: 8 });
  // Released within the click tolerance of the press.
  await page.mouse.move(node.pageX + 2, node.pageY, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);

  // The drag happened: the drop reheated the layout.
  expect(await glyphCount(page)).toBeGreaterThan(0);
  await expect(title).toHaveCount(0);
});
