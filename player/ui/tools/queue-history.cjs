// Exercise the real built player's unified queue in a phone-sized Chromium tab. The server is an
// in-process fixture for the Tauri commands; no real server, account, or device is used.
// Run: npm --prefix player/ui run build && node player/ui/tools/queue-history.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("../../../tests/_pw.cjs");

const dist = path.join(__dirname, "../dist");
const types = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const route = new URL(req.url, "http://localhost").pathname;
  const file = path.join(dist, route === "/" ? "index.html" : route);
  if (!file.startsWith(dist + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.setHeader("content-type", types[path.extname(file)] || "application/octet-stream");
  res.end(fs.readFileSync(file));
});

function nativeFixture() {
  const album = {
    id: "alq", name: "Queue Album", artist: "Fixture Artist", artistId: "arq",
    coverArt: "cq", songCount: 20, duration: 2400,
  };
  const songs = Array.from({ length: 20 }, (_, i) => ({
    id: `q${i + 1}`, title: `Song ${i + 1}`, album: album.name, albumId: album.id,
    artist: album.artist, artistId: album.artistId, coverArt: album.coverArt, duration: 120,
  }));
  const albums = [album];
  const artists = [{ id: "arq", name: album.artist, albumCount: 1 }];
  const playlists = [];
  const starred = { artists: [], albums: [], songs: [] };
  const snapshot = {
    version: 1, savedAt: 1, listType: "alphabeticalByName",
    albums, albumsDone: true, artists, playlists, songs, starred, starredIds: [],
  };
  localStorage.setItem("hl.player.accounts", JSON.stringify({
    version: 1, activeId: "acc1",
    accounts: [{ id: "acc1", server: "https://music.example", username: "alex", label: "Preview", form: "token", added: "2026-12-01" }],
  }));
  if (!localStorage.getItem("fixture.snapshot")) localStorage.setItem("fixture.snapshot", JSON.stringify(snapshot));

  // A playable 20-second silence fixture; avoids actual audio or network dependencies.
  const bytes = new Uint8Array(320044);
  const wav = new DataView(bytes.buffer);
  for (const [offset, text] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]])
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
  wav.setUint32(4, bytes.length - 8, true);
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, 8000, true);
  wav.setUint32(28, 16000, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  wav.setUint32(40, bytes.length - 44, true);
  const audio = "data:audio/wav;base64," + btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
  const artwork = (id) => {
    const color = ["#825c51", "#405f59", "#725263", "#656d43", "#705a3c", "#546080"][Number(String(id).replace(/\D/g, "")) % 6] || "#555";
    return "data:image/svg+xml," + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="${color}"/><circle cx="150" cy="150" r="100" fill="#101014" opacity=".5"/><circle cx="150" cy="150" r="25" fill="#ddd" opacity=".8"/></svg>`);
  };
  window.fixturePingDone = false;
  window.__TAURI__ = { core: { invoke: async (cmd, args = {}) => {
    if (cmd === "cache_get") return localStorage.getItem("fixture.snapshot");
    if (cmd === "cache_put") { localStorage.setItem("fixture.snapshot", args.value); return null; }
    if (cmd === "art_cached" || cmd === "art_keep") return artwork(args.coverArt);
    if (cmd === "keep_list") return [];
    if (cmd === "keep_remove" || cmd === "keep_add" || cmd === "keep_keep") return null;
    if (cmd === "keep_source") return null;
    if (cmd === "subsonic_source") return { url: audio, songId: args.songId, transcoded: false };
    if (cmd === "native_audio_available") return false;
    if (cmd !== "subsonic_request") return null;
    const { endpoint, params = {} } = args;
    const id = Array.isArray(params.id) ? params.id[0] : params.id;
    let payload = {};
    switch (endpoint) {
      case "ping":
        payload = { openSubsonic: true, openSubsonicExtensions: [{ name: "hardlyActivity", versions: [1] }, { name: "hardlyHistory", versions: [1] }] };
        window.fixturePingDone = true;
        break;
      case "getHardlyHistory": payload = { hardlyHistory: { asOf: Date.now() / 1000, entry: [] } }; break;
      case "getAlbumList2": payload = { albumList2: { album: albums } }; break;
      case "getArtists": payload = { artists: { index: [{ name: "F", artist: artists }] } }; break;
      case "getAlbum": payload = { album: { ...album, song: songs } }; break;
      case "getArtist": payload = { artist: { ...artists[0], album: albums } }; break;
      case "getRandomSongs": payload = { randomSongs: { song: songs } }; break;
      case "getPlaylists": payload = { playlists: { playlist: playlists } }; break;
      case "getStarred2":
      case "getStarred": payload = { starred2: { song: [] } }; break;
      case "search3": payload = { searchResult3: { album: [], artist: [], song: [] } }; break;
      case "getHardlyActivity": payload = { hardlyActivity: { entry: [] } }; break;
      case "getNowPlaying": payload = { nowPlaying: { entry: [] } }; break;
    }
    return { "subsonic-response": { status: "ok", version: "1.16.1", type: "hardlylistening", ...payload } };
  } } };
}

const names = (locator) => locator.evaluateAll((nodes) =>
  nodes.map((node) => node.querySelector(".pq-name")?.childNodes[0]?.textContent?.trim()));

async function run() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ headless: true });
  let page;
  const errors = [];
  try {
    page = await browser.newPage({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      deviceScaleFactor: 1, colorScheme: "dark",
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(nativeFixture);
    await page.goto(url);
    await page.getByRole("heading", { name: "Albums" }).waitFor();
    await page.locator(".album-card").first().waitFor();

    // Before any track exists, the queue can still be opened from the bar's grip.
    await page.evaluate(() => document.querySelector("#qgrip").click());
    await page.locator("#playback-panel.open").waitFor();
    assert.equal(await page.locator("#playback-items .pq-empty").innerText(), "Nothing up next — the queue is empty.");
    assert.equal(await page.locator("#playback-items .pq-row").count(), 0);
    assert.equal(await page.locator("#playback-now").count(), 0);
    assert.equal(await page.locator("#playback-count").innerText(), "0");
    assert.match(await page.locator(".pq-heading").innerText(), /^Queue\s+0$/i);
    await page.locator("#playback-panel .pq-close").click();
    await page.locator("#playback-panel.open").waitFor({ state: "hidden" });

    // Open the album and queue all twenty songs.
    await page.getByRole("button", { name: "Queue Album", exact: true }).click();
    await page.getByRole("heading", { name: "Queue Album" }).waitFor();
    await page.getByRole("button", { name: "Play", exact: true }).first().click();
    await page.locator("#player.on").waitFor();
    await page.waitForFunction(() =>
      document.querySelector("#playback-count")?.textContent === "20" &&
      document.querySelector("#pltitle")?.textContent?.includes("Song 1"));

    await page.locator("#qgrip").click();
    await page.locator("#playback-panel.open").waitFor();
    assert.match(await page.locator(".pq-heading").innerText(), /^Queue\s+20$/i);
    assert.equal(await page.locator("#playback-count").innerText(), "20");
    assert.equal(await page.locator("#pqclear").getAttribute("aria-label"), "Clear up next");
    assert.equal(await page.locator("#pqclear").getAttribute("title"), "Clear up next");

    // Jump ahead through the UI to Song 7: six passed rows, inline current, thirteen upcoming.
    const beforeJump = await page.locator(".pq-up-next .pq-name").evaluateAll((nodes) =>
      nodes.map((node) => node.childNodes[0]?.textContent?.trim()));
    assert.equal(beforeJump[0], "Song 2");
    assert.equal(beforeJump[5], "Song 7");
    await page.locator(".pq-up-next").nth(5).locator(".pq-play").click();
    await page.waitForFunction(() => {
      const now = document.querySelector("#playback-now");
      const items = document.querySelector("#playback-items");
      if (!now || !items || document.querySelectorAll(".pq-passed").length !== 6) return false;
      return now.querySelector(".pq-name")?.childNodes[0]?.textContent?.trim() === "Song 7" &&
        Math.abs(now.getBoundingClientRect().top - items.getBoundingClientRect().top) <= 2;
    });

    const order = await page.locator("#playback-items > *").evaluateAll((nodes) =>
      nodes.map((node) => ({
        cls: String(node.className).split(/\s+/).filter(Boolean).sort().join(" "),
        id: node.id,
        current: node.getAttribute("aria-current"),
        title: node.querySelector(".pq-name")?.childNodes[0]?.textContent?.trim(),
      })));
    assert.deepEqual(order, [
      ...Array.from({ length: 6 }, (_, i) => ({
        cls: "pq-passed pq-row", id: "", current: null, title: `Song ${i + 1}`,
      })),
      { cls: "pq-now", id: "playback-now", current: "true", title: "Song 7" },
      ...Array.from({ length: 13 }, (_, i) => ({
        cls: "pq-row pq-up-next", id: "", current: null, title: `Song ${i + 8}`,
      })),
    ]);
    assert.equal(await page.locator(".pq-passed .pq-drop, .pq-passed .pq-handle").count(), 0);
    assert.equal(await page.locator("#playback-now.pq-row, #playback-now .pq-drop, #playback-now .pq-handle, #playback-now button").count(), 0);
    assert.equal(await page.locator("#playback-now").getAttribute("tabindex"), "-1");
    assert.equal(await page.locator(".pq-up-next .pq-drop").count(), 13);
    assert.equal(await page.locator("#playback-items .pq-empty").count(), 0);

    const anchored = () => page.evaluate(() => {
      const items = document.querySelector("#playback-items").getBoundingClientRect();
      const now = document.querySelector("#playback-now").getBoundingClientRect();
      return Math.abs(now.top - items.top) <= 2;
    });
    assert.equal(await anchored(), true);

    // Scroll to the top to reveal passed entries, then tap Song 3 to jump back.
    await page.locator("#playback-items").evaluate((el) => { el.scrollTop = 0; });
    assert.equal(await anchored(), false, "scroll to top moves the current row below the scroller top");
    const passed3 = page.locator(".pq-passed").nth(2);
    assert.match(await passed3.locator(".pq-name").innerText(), /^Song 3/);
    await passed3.locator(".pq-play").click();
    await page.waitForFunction(() => {
      const now = document.querySelector("#playback-now");
      const items = document.querySelector("#playback-items");
      if (!now || !items || document.querySelectorAll(".pq-passed").length !== 2) return false;
      return now.querySelector(".pq-name")?.childNodes[0]?.textContent?.trim() === "Song 3" &&
        Math.abs(now.getBoundingClientRect().top - items.getBoundingClientRect().top) <= 2;
    });
    assert.deepEqual(await names(page.locator(".pq-passed")), ["Song 1", "Song 2"]);
    assert.deepEqual(await names(page.locator(".pq-up-next")), Array.from({ length: 17 }, (_, i) => `Song ${i + 4}`));
    assert.equal(await page.locator("#playback-count").innerText(), "20");

    // Passed-row keyboard Alt reorder is ignored; upcoming Alt+Down reorders only upcoming rows.
    const titlesNow = async () => page.locator("#playback-items > * .pq-name").evaluateAll((nodes) =>
      nodes.map((node) => node.childNodes[0]?.textContent?.trim()));
    const beforePassedAlt = await titlesNow();
    await page.locator(".pq-passed .pq-play").first().focus();
    await page.keyboard.press("Alt+ArrowDown");
    assert.deepEqual(await titlesNow(), beforePassedAlt);
    assert.equal(await page.locator("#playback-status").innerText(), "");

    await page.locator(".pq-up-next .pq-play").first().focus();
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForFunction(() => {
      const rows = [...document.querySelectorAll(".pq-up-next .pq-name")].map((node) => node.childNodes[0]?.textContent?.trim());
      return rows[0] === "Song 5" && rows[1] === "Song 4";
    });
    assert.equal(await page.locator("#playback-status").innerText(), "Queue order updated.");
    assert.deepEqual(await names(page.locator(".pq-passed")), ["Song 1", "Song 2"]);
    assert.deepEqual(await names(page.locator(".pq-up-next")),
      ["Song 5", "Song 4", ...Array.from({ length: 15 }, (_, i) => `Song ${i + 6}`)]);
    assert.equal(await page.evaluate(() =>
      document.activeElement === document.querySelectorAll(".pq-up-next .pq-play")[1]), true);

    // Remove only the first upcoming row (Song 5).
    await page.locator(".pq-up-next .pq-drop").first().click();
    await page.waitForFunction(() =>
      document.querySelectorAll(".pq-up-next").length === 16 &&
      document.querySelector("#playback-count")?.textContent === "19");
    assert.deepEqual(await names(page.locator(".pq-up-next")), ["Song 4", ...Array.from({ length: 15 }, (_, i) => `Song ${i + 6}`)]);
    assert.deepEqual(await names(page.locator(".pq-passed")), ["Song 1", "Song 2"]);
    assert.equal(await page.locator("#playback-status").innerText(), "Removed from queue. Current audio is unchanged.");

    // Keyboard activation of the first upcoming row (Song 4) keeps focus in the panel.
    await page.locator(".pq-up-next .pq-play").first().focus();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Play Song 4, Fixture Artist");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() =>
      document.activeElement?.id === "playback-now" &&
      document.querySelectorAll(".pq-passed").length === 3 &&
      document.querySelectorAll(".pq-up-next").length === 15);
    assert.equal(await page.evaluate(() => document.querySelector("#playback-panel").contains(document.activeElement)), true);
    assert.match(await page.locator("#playback-now .pq-name").innerText(), /^Song 4/);
    assert.deepEqual(await names(page.locator(".pq-passed")), ["Song 1", "Song 2", "Song 3"]);
    assert.deepEqual(await names(page.locator(".pq-up-next")), Array.from({ length: 15 }, (_, i) => `Song ${i + 6}`));

    // The broom clears only Up next; the current song and passed entries stay.
    await page.locator("#pqclear").click();
    await page.waitForFunction(() => document.querySelector("#pqclear").disabled === true);
    assert.equal(
      await page.locator("#playback-status").innerText(),
      "Up next cleared. Current audio is unchanged.",
    );
    assert.equal(await page.locator(".pq-up-next, .pq-empty").count(), 0);
    assert.deepEqual(await names(page.locator(".pq-passed")), ["Song 1", "Song 2", "Song 3"]);
    assert.match(await page.locator("#playback-now .pq-name").innerText(), /^Song 4/);
    assert.match(await page.locator("#pltitle").innerText(), /Song 4/);
    assert.equal(await page.locator("#playback-count").innerText(), "4");
    assert.match(await page.locator(".pq-heading").innerText(), /^Queue\s+4$/i);

    // Fullscreen player queue at the same phone size keeps the inline current row and fits.
    await page.locator("#pltitle").click();
    await page.locator("#player-full.on").waitFor();
    await page.locator("#pfqueue").click();
    await page.locator("#player-full.queue-open").waitFor();
    await page.locator("#playback-panel.open").waitFor();
    await page.waitForTimeout(180);
    const full = await page.evaluate(() => {
      const f = document.querySelector("#player-full");
      // Playwright's click may scroll an already-overflowing fullscreen surface sideways to centre
      // the button; measure with the queue slot at the surface's resting scroll.
      f.scrollLeft = 0;
      const items = document.querySelector("#playback-items");
      const details = document.querySelector("#playback-details");
      const panel = document.querySelector("#playback-panel");
      const style = getComputedStyle(details);
      const itemsRect = items.getBoundingClientRect();
      return {
        nowInside: !!document.querySelector("#playback-items #playback-now"),
        display: style.display,
        rows: style.gridTemplateRows.trim().split(/\s+/).filter(Boolean).length,
        gridRow: getComputedStyle(items).gridRowStart,
        height: itemsRect.height,
        noHorizontalOverflow: items.scrollWidth <= items.clientWidth + 1 &&
          details.scrollWidth <= details.clientWidth + 1 &&
          panel.scrollWidth <= panel.clientWidth + 1 &&
          document.documentElement.scrollWidth <= innerWidth + 1,
        panelLeft: panel.getBoundingClientRect().left,
        panelRight: panel.getBoundingClientRect().right,
      };
    });
    assert.equal(full.nowInside, true);
    assert.equal(full.display, "grid");
    assert.equal(full.rows, 3);
    assert.equal(full.gridRow, "2");
    assert(full.height >= 120, `fullscreen queue height ${full.height}`);
    assert.equal(full.noHorizontalOverflow, true, JSON.stringify(full));
    assert(full.panelLeft >= -1 && full.panelRight <= 391, JSON.stringify(full));

    assert.deepEqual(errors, [], "no uncaught browser errors");
    console.log("PASS queue history: one list, anchoring, jumps, upcoming-only edits, focus, broom and fullscreen layout");
  } catch (error) {
    if (errors.length) console.error("Page errors:", errors);
    throw error;
  } finally {
    if (page) await page.close().catch(() => {});
    await browser.close();
    server.close();
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
