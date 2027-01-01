// Verify that scrolling hides the scrubber and scrolling back restores it.
const assert = require("node:assert/strict");
module.exports = async function checkScroll(page, shot) {
  const previous = await page.evaluate(() => {
    const state = { minHeight: document.body.style.minHeight, x: window.scrollX, y: window.scrollY };
    document.body.style.minHeight = "3000px";
    window.scrollTo(0, 0);
    return state;
  });
  try {
    const bar = page.locator("#player.on");
    await bar.waitFor();
    const original = (await bar.boundingBox()).height;
    await page.evaluate(() => window.scrollTo(0, 170));
    await page.waitForSelector("#player.compact-reduced");
    await page.waitForTimeout(260);
    assert.ok((await bar.boundingBox()).height < original - 20);
    for (const selector of [".plwave-seek", "#plseek", ".ptime"])
      assert.equal(await bar.locator(selector).first().isVisible(), false, selector);
    for (const id of ["plplay", "pllike", "plsave"])
      assert.ok(await bar.locator("#" + id).isVisible(), id);
    if (shot) await shot("reduced");
    await page.evaluate(() => window.scrollTo(0, 110));
    await page.waitForSelector("#player:not(.compact-reduced)");
    await page.waitForTimeout(260);
    assert.equal((await bar.boundingBox()).height, original);
    assert.ok(await bar.locator("#plseek").isVisible());
  } finally {
    await page.evaluate(({ minHeight, x, y }) => {
      document.body.style.minHeight = minHeight;
      window.scrollTo(x, y);
    }, previous);
  }
};
