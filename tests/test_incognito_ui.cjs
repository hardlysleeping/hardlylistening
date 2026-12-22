// Activity incognito control and owner-only marks: one account setting, a switch in the
// Activity pane, and an icon on rows that include the viewer's own incognito plays.
const fs = require("fs"), path = require("path"), http = require("http"), assert = require("assert");
const { chromium } = require("./_pw.cjs");
const css = require("./_css.cjs");

const indexHtml = fs.readFileSync(path.join(__dirname, "..", "web", "index.html"), "utf8");
const source = fs.readFileSync(path.join(__dirname, "..", "web", "js", "social-feed.js"), "utf8");
assert(indexHtml.includes("/js/social-feed.js"), "the page must load the file under test");

const feedStart = indexHtml.indexOf('<section id="view-feed" hidden>');
const feedEnd = indexHtml.indexOf('<section id="view-library" hidden>');
assert(feedStart >= 0 && feedEnd > feedStart, "the Feed section must exist in index.html");
const feed = indexHtml.slice(feedStart, feedEnd).replace(' id="view-feed" hidden', ' id="view-feed"');

// The fixture's helpers the page provides; fetch is a controllable stub so the switch's
// in-flight and failure states can be observed without a server.
const helpers = `
window.esc = s => String(s ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('\\"',"&quot;");
window.$ = id => document.getElementById(String(id).replace(/^#/, ""));
window.profileSymbol = () => "";
window.libAll = [];
window.coverArt = t => t.artwork || "";
window.playTrackNow = () => {};
window.openMember = () => {};
window.toasts = [];
window.showToast = msg => { window.toasts.push(String(msg)); };
window.api = async (url, body, options) => {
  const r = await window.fetch(url, {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify(body || {}), ...(options || {})});
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "HTTP " + r.status);
  return data;
};
window.incognito = { current: true, postDelay: 0, postFail: "", requests: [] };
window.fetch = async (url, options = {}) => {
  const method = options.method || "GET";
  const target = String(url);
  if (target.startsWith("/api/listening/incognito")) {
    const body = method === "POST" ? JSON.parse(options.body || "{}") : null;
    window.incognito.requests.push({ url: target, method, body, cache: options.cache || "" });
    if (method === "POST") {
      if (window.incognito.postDelay) await new Promise(r => setTimeout(r, window.incognito.postDelay));
      if (window.incognito.postFail)
        return { ok: false, status: 500, json: async () => ({ error: window.incognito.postFail }) };
      if (body && typeof body.incognito === "boolean") window.incognito.current = body.incognito;
      return { ok: true, status: 200, json: async () => ({ incognito: window.incognito.current }) };
    }
    return { ok: true, status: 200, json: async () => ({ incognito: window.incognito.current }) };
  }
  if (target.startsWith("/api/activity")) return { ok: true, status: 200, json: async () => ({ items: [] }) };
  return { ok: true, status: 200, json: async () => ({}) };
};
`;

const fixture = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>incognito ui</title>
${css.styleTag()}</head><body><main class="wrap">${feed}</main></body></html>`;
const server = () => http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(fixture);
});

(async () => {
  const srv = server();
  await new Promise(r => srv.listen(0, r));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", error => { throw error; });
    await page.goto(`http://127.0.0.1:${srv.address().port}/`, { waitUntil: "load" });
    await page.addScriptTag({ content: `${helpers}\n${source}` });

    // Markup: the switch lives in Activity only, is a labelled switch, and carries a state line.
    const markup = await page.evaluate(() => {
      const button = document.querySelector("#feedpane-activity #incognito-toggle");
      return {
        activity: !!button,
        popular: document.querySelectorAll("#feedpane-popular #incognito-toggle").length,
        profile: document.querySelectorAll("#memberpage #incognito-toggle").length,
        outside: document.querySelectorAll("#view-feed > #incognito-toggle").length,
        role: button?.getAttribute("role"),
        pressed: button?.getAttribute("aria-pressed"),
        text: button?.textContent.replace(/\s+/g, " ").trim(),
        state: document.querySelector("#feedpane-activity .incognito-toggle small")?.textContent || "",
      };
    });
    assert.equal(markup.activity, true, "Activity must contain #incognito-toggle");
    assert.equal(markup.popular, 0, "Popular must not contain the toggle");
    assert.equal(markup.profile, 0, "Profile must not contain the toggle");
    assert.equal(markup.outside, 0, "the toggle belongs inside the Activity pane");
    assert.equal(markup.role, "switch", "the control is a switch");
    assert.equal(markup.pressed, "false", "the initial switch state is off");
    assert(markup.text.includes("Incognito"), "the control names Incognito: " + markup.text);
    assert(markup.state.length > 0, "the switch carries a state line");
    assert(markup.state.toLowerCase().includes("off"), "the default state line says it is off: " + markup.state);

    // Opening Activity fetches the account setting and paints it.
    await page.evaluate(() => loadActivity());
    await page.waitForFunction(() => document.getElementById("incognito-toggle").getAttribute("aria-pressed") === "true");
    const loaded = await page.evaluate(() => ({
      requests: window.incognito.requests,
      pressed: document.getElementById("incognito-toggle").getAttribute("aria-pressed"),
      state: document.querySelector(".incognito-toggle small").textContent,
      checked: document.getElementById("incognito-toggle").getAttribute("aria-checked"),
    }));
    assert(loaded.requests.some(r => r.url === "/api/listening/incognito" && r.method === "GET"),
      "loadActivity must read the incognito setting");
    assert.equal(loaded.pressed, "true");
    assert(String(loaded.checked) === "true", "aria-checked mirrors the switch");
    assert(loaded.state.toLowerCase().includes("on"), "the state line says it is on: " + loaded.state);

    // Clicking saves the opposite value, disables the button while in flight, then flips.
    await page.evaluate(() => {
      window.incognito.requests = [];
      window.incognito.postDelay = 160;
      window.incognito.current = true;
    });
    await page.click("#incognito-toggle");
    const inflight = await page.evaluate(() => ({
      disabled: document.getElementById("incognito-toggle").disabled,
      pressed: document.getElementById("incognito-toggle").getAttribute("aria-pressed"),
    }));
    assert.equal(inflight.disabled, true, "the button is disabled while saving");
    assert.equal(inflight.pressed, "true", "the switch keeps its old state until the server answers");
    await page.waitForFunction(() => {
      const b = document.getElementById("incognito-toggle");
      return !b.disabled && b.getAttribute("aria-pressed") === "false";
    });
    const saved = await page.evaluate(() => ({
      requests: window.incognito.requests,
      state: document.querySelector(".incognito-toggle small").textContent,
      pressed: document.getElementById("incognito-toggle").getAttribute("aria-pressed"),
      current: window.incognito.current,
    }));
    const post = saved.requests.find(r => r.method === "POST");
    assert(post, "clicking must POST the setting");
    assert.deepEqual(post.body, { incognito: false }, "the POST sends the flipped boolean");
    assert.equal(post.cache, "no-store", "the toggle read is not cached");
    assert.equal(saved.current, false);
    assert.equal(saved.pressed, "false");
    assert(saved.state.toLowerCase().includes("off"), "state text flips back to off: " + saved.state);

    // Failure keeps the previous state and surfaces the error in the state line/toast.
    await page.evaluate(() => {
      window.incognito.current = true;
      window.incognito.postDelay = 0;
      window.incognito.postFail = "Could not save incognito";
      window.toasts = [];
    });
    await page.evaluate(() => loadIncognito());
    await page.waitForFunction(() => document.getElementById("incognito-toggle").getAttribute("aria-pressed") === "true");
    await page.click("#incognito-toggle");
    await page.waitForFunction(() => document.querySelector(".incognito-toggle small").textContent.includes("Could not save incognito"));
    const failed = await page.evaluate(() => ({
      pressed: document.getElementById("incognito-toggle").getAttribute("aria-pressed"),
      disabled: document.getElementById("incognito-toggle").disabled,
      current: window.incognito.current,
      toasts: window.toasts,
    }));
    assert.equal(failed.pressed, "true", "failure keeps the previous switch state");
    assert.equal(failed.disabled, false, "failure re-enables the button");
    assert.equal(failed.current, true, "a failed save changes nothing");
    assert(failed.toasts.includes("Could not save incognito"), "failure is shown as a toast");

    // Renderers: incognito plays get an icon without visible per-entry text; public rows do not.
    const rendered = await page.evaluate(() => {
      const parse = html => {
        const box = document.createElement("div");
        box.innerHTML = html;
        const icons = [...box.querySelectorAll(".incognito-icon")];
        return {
          html,
          text: box.textContent.replace(/\s+/g, " ").trim(),
          icons: icons.map(i => ({ label: i.getAttribute("aria-label"), title: i.getAttribute("title") })),
        };
      };
      window.libAll = [];
      return {
        secretLine: parse(actSongLine({ id: 1, title: "Secret song", artist_name: "Artist", incognito: true })),
        publicLine: parse(actSongLine({ id: 2, title: "Public song", artist_name: "Artist" })),
        secretPopular: parse(popularRow({ id: 1, title: "Popular secret", artist_name: "Artist", plays: 3, incognito_plays: 1 }, 0)),
        publicPopular: parse(popularRow({ id: 2, title: "Popular public", artist_name: "Artist", plays: 2 }, 1)),
        secretStats: parse(statsSongRow({ id: 1, title: "Stats secret", artist_name: "Artist", plays: 4, incognito_plays: 2 }, 0)),
        publicStats: parse(statsSongRow({ id: 2, title: "Stats public", artist_name: "Artist", plays: 2 }, 1)),
        secretHistory: parse(memberTrackRow({ id: 1, title: "History secret", artist_name: "Artist", incognito_plays: 1 }, "2×")),
        publicHistory: parse(memberTrackRow({ id: 2, title: "History public", artist_name: "Artist" }, "1×")),
      };
    });
    assert.equal(rendered.secretLine.icons.length, 1, "an incognito activity line carries the icon");
    assert.equal(rendered.secretLine.icons[0].label, "Incognito play");
    assert(!/incognito/i.test(rendered.secretLine.text),
      "the per-entry mark is an icon, not a visible label: " + rendered.secretLine.text);
    assert.equal(rendered.publicLine.icons.length, 0, "a public activity line has no icon");
    assert.equal(rendered.secretPopular.icons.length, 1, "popular includes a mark for own incognito plays");
    assert.equal(rendered.secretPopular.icons[0].label, "Incognito play");
    assert(/includes your incognito plays/i.test(rendered.secretPopular.icons[0].title || ""));
    assert.equal(rendered.publicPopular.icons.length, 0);
    assert.equal(rendered.secretStats.icons.length, 1, "stats song rows mark incognito plays");
    assert.equal(rendered.secretStats.icons[0].label, "Incognito play");
    assert(/includes your incognito plays/i.test(rendered.secretStats.icons[0].title || ""));
    assert.equal(rendered.publicStats.icons.length, 0);
    assert.equal(rendered.secretHistory.icons.length, 1, "profile history rows mark incognito plays");
    assert.equal(rendered.secretHistory.icons[0].label, "Incognito play");
    assert.equal(rendered.publicHistory.icons.length, 0);

    // CSS: the toggle row is right aligned, wraps on narrow screens, and the icon is inline.
    const appCss = css.appCss();
    assert(/\.incognito-toggle\s*\{[^}]*display\s*:\s*flex[^}]*justify-content\s*:\s*flex-end/s.test(appCss),
      "the toggle row must be a right-aligned flex row");
    assert(/@media\s*\(max-width:\s*760px\)\s*\{[\s\S]*?\.incognito-toggle\s*\{[^}]*flex-wrap\s*:\s*wrap/s.test(appCss),
      "the toggle row must wrap on narrow screens");
    assert(/\.incognito-icon[^{]*\{[^}]*(?:width|inline-size)\s*:\s*14px/s.test(appCss),
      "the incognito icon has a 14px inline size");

    await page.setViewportSize({ width: 390, height: 900 });
    const narrow = await page.evaluate(() => {
      document.getElementById("view-feed").hidden = false;
      const toggle = document.querySelector(".incognito-toggle");
      const rect = toggle.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth <= innerWidth,
        flexWrap: getComputedStyle(toggle).flexWrap,
        right: Math.round(rect.right),
        width: Math.round(rect.width),
      };
    });
    assert.equal(narrow.overflow, true, "the Activity pane must not overflow at 390px");
    assert.equal(narrow.flexWrap, "wrap", "the toggle row wraps at phone width");

    console.log("Incognito UI: toggle state, POST flip, in-flight/failure handling, owner marks, narrow wrap PASS");
  } finally {
    await browser.close();
    srv.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
