// Exercise the actual built player in phone-sized Chromium, with an in-process
// fixture for the Tauri commands. No real server, password, or device is used.
// Run: npm run build && node tools/phone-smoke.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium, webkit } = require("../../../tests/_pw.cjs");
const engine = process.env.HL_PHONE_BROWSER === "webkit" ? webkit : chromium;

const dist = process.env.HL_DIST || path.join(__dirname, "../dist");
const output = process.env.HL_PHONE_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), "hl-phone-"));
fs.mkdirSync(output, { recursive: true });
const types = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const route = new URL(req.url, "http://localhost").pathname;
  const file = path.join(dist, route === "/" ? "index.html" : route);
  if (!file.startsWith(dist + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.setHeader("content-type", types[path.extname(file)] || "application/octet-stream");
  res.end(fs.readFileSync(file));
});

function nativeFixture(withPins = false) {
  const albums = ["Winter Static", "Copper Hours", "Night Bus", "Salt and Rope", "Paper Lanterns", "Low Signal"]
    .map((name, i) => ({
      id: "al" + i, name, artist: i % 2 ? "Bell Ritual" : "Aiko Marsh",
      artistId: i % 2 ? "ar2" : "ar1", coverArt: "c" + i, songCount: 2, duration: 400,
    }));
  const songs = albums.flatMap((album, i) => ["Opening", "Second Light"].map((title, j) => ({
    id: "s" + i + j, title, album: album.name, albumId: album.id,
    artist: album.artist, artistId: album.artistId, coverArt: album.coverArt, duration: 200,
  })));
  const artists = [{ id: "ar1", name: "Aiko Marsh", albumCount: 3 }, { id: "ar2", name: "Bell Ritual", albumCount: 3 }];
  const playlists = [{ id: "p1", name: "Late night", songCount: 2 }, { id: "p2", name: "Kitchen radio", songCount: 2 }];
  if (withPins) {
    for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ")
      artists.push({id: "ar" + letter, name: letter + " Artist", albumCount: 1});
    songs.forEach((song, index) => song.id = String(100 + index));
    playlists.forEach((playlist, index) => playlist.id = String(1 + index));
    playlists[1].name = albums[1].name = songs[1].title = "A long title that must truncate without moving the buttons";
  }
  let pins = withPins ? [
    { kind: "track", target: songs[0].id, song: songs[0] },
    { kind: "album", target: "a".repeat(64), albumId: albums[0].id, name: albums[0].name },
    { kind: "playlist", target: playlists[0].id, name: playlists[0].name },
    ...songs.slice(1, 5).map(song => ({ kind: "track", target: song.id, song })),
  ] : [];
  const starred = { artists: [], albums: [], songs: [songs[0]] };
  const snapshot = {
    version: 1, savedAt: 1, listType: "alphabeticalByName",
    albums: [...albums, { ...albums[0], name: "Old duplicate" }], albumsDone: true,
    artists, playlists, songs, starred, starredIds: [songs[0].id],
  };
  localStorage.setItem("hl.player.whatsNewSeen", "999.0.0");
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
    const color = ["#825c51", "#405f59", "#725263", "#656d43", "#705a3c", "#546080"][Number(id?.slice(1)) % 6] || "#555";
    return "data:image/svg+xml," + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="${color}"/><circle cx="150" cy="150" r="100" fill="#101014" opacity=".5"/><circle cx="150" cy="150" r="25" fill="#ddd" opacity=".8"/></svg>`);
  };
  const getKept = () => JSON.parse(localStorage.getItem("fixture.kept") || "[]");
  const saveKept = (rows) => localStorage.setItem("fixture.kept", JSON.stringify(rows));
  const readHistory = () => {
    let override = window.fixtureHistory;
    if (window.fixture && Array.isArray(window.fixture.history)) override = window.fixture.history;
    if (!Array.isArray(override)) {
      try {
        const raw = localStorage.getItem("fixture.history");
        override = raw ? JSON.parse(raw) : null;
      } catch { override = null; }
    }
    if (Array.isArray(override)) return override;
    const now = Date.now() / 1000;
    const allHeard = window.fixtureAllHeard === true || localStorage.getItem("fixture.allHeard") === "1";
    if (allHeard) return songs.map((song) => ({ id: song.id, lastPlayed: now - 60 }));
    return songs.filter((song) => song.id !== "s11").map((song) => ({ id: song.id, lastPlayed: now - 3 * 86400 }));
  };
  window.fixtureCalls = [];
  window.fixturePingDone = false;
  window.__TAURI__ = { core: { invoke: async (cmd, args = {}) => {
    window.fixtureCalls.push([cmd, args.endpoint]);
    if (cmd === "cache_get") return localStorage.getItem("fixture.snapshot");
    if (cmd === "cache_put") { localStorage.setItem("fixture.snapshot", args.value); return null; }
    if (cmd === "art_cached" || cmd === "art_keep") {
      if (window.fixtureBrokenLarge && args.size === 640) return "data:image/png;base64,AAAA";
      return artwork(args.coverArt);
    }
    if (cmd === "keep_list") return getKept();
    if (cmd === "keep_add") {
      saveKept([...getKept().filter((row) => row.id !== args.song.id), { ...args.song, bytes: 320044, keptAt: Date.now() }]);
      return null;
    }
    if (cmd === "keep_remove") { saveKept(getKept().filter((row) => row.id !== args.songId)); return null; }
    if (cmd === "keep_source") return getKept().some((row) => row.id === args.songId) ? audio : null;
    if (cmd === "subsonic_source") return { url: audio, songId: args.songId, transcoded: false };
    if (cmd === "native_audio_available") return false;
    if (cmd === "local_status") return window.fixtureLocal ? { available: true, platform: "ios" } : { available: false, platform: "" };
    if (cmd === "local_list") return window.fixtureLocal ? {
      tracks: [{
        id: "ll:fixture-one", sourceId: "src:fixture", title: "Local Fixture", artist: "Fixture Artist",
        album: "On Device", albumArtist: "Fixture Artist", trackNumber: 1, discNumber: 1, year: 2026,
        durationMs: 204000, suffix: "mp3", bytes: 3145728, status: "ready", reason: "", hasCover: false,
      }],
      sources: [{ id: "src:fixture", kind: "folder", label: "Fixtures", lastOkAt: null, trackCount: 1, readyCount: 1 }],
    } : { tracks: [], sources: [] };
    if (cmd !== "subsonic_request") return null;
    const { endpoint, params = {} } = args;
    const id = Array.isArray(params.id) ? params.id[0] : params.id;
    let payload = {};
    switch (endpoint) {
      case "getHardlyMenus":
      case "setHardlyMenus": {
        const menus = JSON.parse(localStorage.getItem("fixture.order") || "{}");
        if (endpoint === "setHardlyMenus") {
          menus[params.group] = String(params.items).split(",");
          localStorage.setItem("fixture.order", JSON.stringify(menus));
        }
        payload = { hardlyMenus: menus };
        break;
      }
      case "setHardlyPin":
        if (String(params.enabled) === "false")
          pins = pins.filter(pin => pin.kind !== String(params.kind) || pin.target !== String(params.target));
        payload = { hardlyPins: { pins } }; break;
      case "getHardlyPins": payload = { hardlyPins: { pins } }; break;
      case "getHardlyConcerts": {
        const shows = ["Fresno", "San Diego", "Sacramento"].map((city, index) => ({
          id: `show-${index}`, name: `Fixture artist live in ${city}`,
          url: `https://www.ticketmaster.com/event/show-${index}`, venue: "The Hall",
          city, region: "CA", localDate: `2030-02-0${index + 2}`, localTime: "21:00",
          daysAway: index + 2, distanceMiles: 12 + index, status: "onsale",
        }));
        const events = params.mode === "artist" ? shows : params.mode === "library" ? shows.slice(0, 1) : shows;
        payload = { hardlyConcerts: { events, location: "Fresno, California", radiusMiles: 100 } };
        break;
      }
      case "ping": if (!withPins) await new Promise((resolve) => setTimeout(resolve, 2200));
        payload = { openSubsonic: true, openSubsonicExtensions: [{ name: "hardlyActivity", versions: [1] }, ...(localStorage.getItem("fixture.noHistory") === "1" ? [] : [{ name: "hardlyHistory", versions: [1] }])] };
        if (withPins) payload.openSubsonicExtensions.push({ name: "hardlyPins", versions: [1] });
        if (window.fixtureMenus) payload.openSubsonicExtensions.push({ name:"hardlyMenus", versions:[1] });
        if (window.fixtureConcerts) payload.openSubsonicExtensions.push({ name: "hardlyConcerts", versions: [1] });
        if (window.fixtureMenus === false) payload.openSubsonicExtensions = [];
        window.fixturePingExtensions = payload.openSubsonicExtensions.map((extension) => extension.name);
        window.fixturePingDone = true;
        break;
      case "getHardlyHistory": payload = { hardlyHistory: { asOf: Date.now() / 1000, entry: readHistory() } }; break;
      case "getAlbumList2": payload = { albumList2: { album: albums } }; break;
      case "getArtists": payload = { artists: { index: [{ name: "A", artist: artists }] } }; break;
      case "getAlbum": {
        if (window.fixtureHoldAlbum) {
          await new Promise((resolve) => { window.fixtureReleaseAlbum = resolve; });
        }
        const album = albums.find((entry) => entry.id === id) || albums[0];
        payload = { album: { ...album, song: songs.filter((song) => song.albumId === album.id) } }; break;
      }
      case "getArtist": {
        const artist = artists.find((entry) => entry.id === id) || artists[0];
        payload = { artist: { ...artist, album: albums.filter((album) => album.artistId === artist.id) } }; break;
      }
      case "getRandomSongs": payload = { randomSongs: { song: songs } }; break;
      case "getPlaylists": payload = { playlists: { playlist: playlists } }; break;
      case "getPlaylist": payload = { playlist: { ...playlists.find((entry) => entry.id === id), entry: id === "p2" ? songs.slice(2, 4) : songs.slice(0, 2) } }; break;
      case "star": {
        const song = songs.find((entry) => entry.id === id);
        if (song && !starred.songs.some((entry) => entry.id === id)) starred.songs.push(song);
        break;
      }
      case "unstar": starred.songs = starred.songs.filter((entry) => entry.id !== id); break;
      case "getStarred2":
      case "getStarred": payload = { starred2: { song: starred.songs } }; break;
      case "search3": payload = { searchResult3: {
        album: params.query === "remote" ? [{ id: "remote", name: "Remote Album", artist: "Remote Artist", coverArt: "remote-art", songCount: 1 }] : [],
        artist: [], song: [],
      } }; break;
      case "getHardlyActivity": payload = { hardlyActivity: { entry: [
        { kind: "boost", member: "Alex", member_id: "m1", member_icon: "star", expires_at: Date.now() / 1000 + 3600, track: { id: 1, title: "Opening", artist_name: "Aiko Marsh" } },
        { kind: "day", member: "Alex", member_id: "m1", member_icon: "star", day: new Date().toISOString().slice(0, 10), counts: { listen: 6 }, groups: { listen: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, title: "Track " + (i + 1), artist_name: "Aiko Marsh" })) } },
      ] } }; break;
      case "getHardlyMemberProfile": payload = { hardlyMemberProfile: {
        member: { id: "m1", name: "Alex", icon: "star", role: "member" },
        counts: { listens: 6, distinct_tracks: 6, adds: 0, votes: 0 },
        listens: [{ id: 1, title: "Opening", artist: "Aiko Marsh", plays: 1 }],
        adds: [], playlists: [], votes: [], party_votes: [], saves: [],
        stats: { totals: { plays: 6, seconds: 1200, tracks: 6, artists: 1 }, streak: { current: 2, longest: 3 },
          favourite_artist: { artist_name: "Aiko Marsh", plays: 6, tracks: 6 },
          day_histogram: [{ day: "2026-12-18", plays: 2 }, { day: "2026-12-19", plays: 4 }] },
      } }; break;
      case "getNowPlaying": payload = { nowPlaying: { entry: [{ ...songs[0], username: "Alex", minutesAgo: 0 }] } }; break;
    }
    return { "subsonic-response": { status: "ok", version: "1.16.1", type: "hardlylistening", ...payload } };
  } } };
}

// Document overflow alone misses implicit grid tracks inside clipped rows.
// Each width gets its own fresh page: headed GTK WebKit under Xvfb leaves the
// layout viewport and media queries at the old width after setViewportSize,
// even though innerWidth changes, so resizing measures the previous layout.
async function testRows(browser) {
  const opened = [];
  const openAt = async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    page.setDefaultTimeout(20000);
    opened.push(page);
    const button = name => page.getByRole("button", { name, exact: true });
    // Headless WPE can stall waiting for animation frames. Check hit testing
    // directly before activating each view for the geometry measurements.
    async function activate(locator) {
      await locator.evaluate(el => {
        el.scrollIntoView({ block: "center" });
        const box = el.getBoundingClientRect();
        if (!el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)))
          throw new Error("Control is obscured: " + el.getAttribute("aria-label"));
        el.click();
      });
    }
    await page.addInitScript(nativeFixture, true);
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await page.locator("#btn-pins").waitFor();
    return { width, page, button, activate };
  };
  try {
    const primary = await openAt(320);
    const page = primary.page;
    const button = primary.button;
    const activate = primary.activate;
    await activate(button("Artists"));
    await activate(button("List"));
    await page.locator(".artist-list").waitFor();
    await activate(page.locator(".artist-index button").last());
    assert(await page.locator(".artist-list .artist-tile").last().evaluate(el => el.getBoundingClientRect().top < innerHeight));
    const widthPages = [primary];
    for (const width of [320, 390, 760, 761, 1440]) {
      if (width === 320) continue;
      widthPages.push(await openAt(width));
    }
    for (const [tab, actions, count] of [["Albums", ".album-row-actions", 3], ["Songs", ".rowacts", 3], ["Playlists", ".playlist-actions", 4]]) {
      for (const { width, page, button, activate } of widthPages) {
        await activate(button(tab));
        if (!await page.locator("#liblist .songtable").count()) await activate(button("List"));
        await page.locator("#liblist " + actions).first().waitFor();
        assert(await page.locator("#libtitle").evaluate(el => el.scrollWidth <= el.clientWidth + 1), tab + " header cropped");
        const failures = await page.locator("#liblist .songtable .songrow").evaluateAll((rows, { actions, count, width }) => {
          const errors = [];
          if (!rows.length || document.documentElement.scrollWidth > width) errors.push("missing rows or page overflow");
          for (const row of rows) {
            const bounds = row.getBoundingClientRect();
            const title = row.querySelector(".st b").getBoundingClientRect();
            const buttons = [...row.querySelectorAll(actions + " > button")];
            if (buttons.length !== count) errors.push("unexpected button count " + buttons.length);
            const parts = [".thumb", ".st b"];
            if (actions === ".playlist-actions") parts.push("small");
            else parts.push(".sartist");
            if (actions === ".rowacts" && width <= 760) parts.push(".salbum", ".sdur");
            const boxes = [...parts.map(selector => row.querySelector(selector)), ...buttons].map(el => el.getBoundingClientRect());
            for (const [i, box] of boxes.entries()) {
              if (!box.width || !box.height || box.left < bounds.left - 1 || box.right > bounds.right + 1 ||
                  box.top < bounds.top - 1 || box.bottom > bounds.bottom + 1)
                errors.push("hidden or outside row: " + (parts[i] || "button"));
              if (boxes.slice(0, i).some(b => Math.min(box.right, b.right) - Math.max(box.left, b.left) > 1 &&
                  Math.min(box.bottom, b.bottom) - Math.max(box.top, b.top) > 1))
                errors.push("overlap: " + (parts[i] || "button"));
            }
            if (title.width < 60) errors.push("title squeezed to " + title.width);
          }
          return [...new Set(errors)];
        }, { actions, count, width });
        assert.deepEqual(failures, [], tab + " at " + width + "px: " + failures.join(", "));
      }
    }
    await activate(button("Playlists"));
    if (!await page.locator("#liblist .songtable").count()) await activate(button("List"));
    await activate(page.locator(".playlistrow[data-playlist='1'] .playlist-open"));
    const track = page.locator(".songrow.has-remove").first();
    await track.waitFor();
    const offsets = await track.evaluate(async row => {
      const x = selector => row.querySelector(selector).getBoundingClientRect().left;
      const start = [x(".st"), x(".sartist")];
      for (const [type, clientX] of [["pointerdown", 200], ["pointermove", 100], ["pointerup", 100]])
        row.dispatchEvent(new PointerEvent(type, { pointerType: "touch", pointerId: 2, clientX, bubbles: true }));
      await Promise.resolve();
      return [start[0] - x(".st"), start[1] - x(".sartist")];
    });
    assert(offsets[0] > 0 && Math.abs(offsets[0] - offsets[1]) < 1, "title and artist must swipe together: " + offsets);
    console.log("PASS library row bounds, metadata and actions at 320, 390, 760, 761 and 1440px");
  } finally { for (const openedPage of opened) await openedPage.close().catch(() => {}); }
}

async function testPhone(browser, width, height) {
  const page = await browser.newPage({
    viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, colorScheme: "dark",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = (name) => page.screenshot({ path: path.join(output, `${width}-${name}.png`) });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const heading = (name) => page.getByRole("heading", { name, exact: true }).first();
  const search = page.getByRole("searchbox");
  async function closeSearch() {
    if (await button("Hide search").count()) await button("Hide search").click();
  }
  async function root() { await closeSearch(); await button("Library").click(); await heading("Albums").waitFor(); }
  async function album() { await button("Winter Static").click(); await heading("Winter Static").waitFor(); }
  async function fits() {
    const sizes = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    assert(sizes.every((size) => size <= width + 1), `horizontal overflow at ${width}: ${sizes}`);
  }

  try {
    await page.addInitScript(nativeFixture);
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await heading("Albums").waitFor({ timeout: 1500 });
    assert.equal(await page.locator(".library-heading button[aria-label=\"Playback queue\"]").count(), 0);
    await page.locator(".album-card").first().waitFor();
    assert.equal(await page.locator(".album-card").count(), 6, "old snapshot is deduplicated before ping");
    await fits();
    assert.equal(await search.count(), 0, "search starts collapsed");
    const searchBox = await button("Search").boundingBox();
    const headerBox = await page.locator(".library-header").boundingBox();
    const shuffleBox = await page.locator("#btn-shuffle-mobile").boundingBox();
    assert(searchBox.y >= headerBox.y && searchBox.y < headerBox.y + headerBox.height);
    assert(searchBox.x < shuffleBox.x);
    assert.equal(await page.locator(".liblayout .libtoolright > #filterbtn").count(), 1);
    await shot("library");
    await button("Sort").click();
    const upArrow = await page.locator("#libsortdir svg").innerHTML();
    await button("Reverse the order").click();
    assert.equal(await page.locator(".album-card").first().getAttribute("data-album"), "al0");
    assert.notEqual(await page.locator("#libsortdir svg").innerHTML(), upArrow);
    await button("Reverse the order").click();
    assert.equal(await page.locator("#libsortdir svg").innerHTML(), upArrow);
    await button("Sort").click();
    await button("Search").click();
    await search.fill("winter");
    assert.equal(await page.locator(".album-card").count(), 1);
    await album();
    await search.fill("Second Light");
    assert.equal(await page.locator(".songrow").count(), 1);
    await button("Clear search").click();
    await shot("album");

    const openingRow = page.locator(".songrow", {hasText: "Opening"});
    await openingRow.locator(".sdl").click();
    await page.locator("#toast").getByText("Available offline", { exact: true }).waitFor();
    await closeSearch();
    await button("Downloads").click();
    await heading("Downloads").waitFor();
    await page.locator(".song-card-grid .songcard").first().waitFor();
    await button("Covers only").click();
    await page.locator(".song-cover-grid .covercell").first().waitFor();
    await button("List").click();
    await page.locator(".songtable .trackrow").first().waitFor();
    await button("Cards").click();
    await fits();
    await page.getByText("Opening", { exact: true }).first().waitFor();
    await button("Search").click();
    await search.fill("does not match");
    assert.equal(await page.locator(".songrow").count(), 0);
    await button("Clear search").click();
    await root();
    assert.equal(await search.count(), 0);
    await button("Search").click();
    await page.locator(".album-card[data-album=al1] .sdl").click();
    await page.locator(".album-card[data-album=al1] .sdl[aria-pressed=true]").waitFor();
    await shot("album-cards");
    await button("Covers only").click();
    await page.locator("#gridstylebtn").click();
    await page.locator(".covercell.hex-shift").first().waitFor();
    await page.waitForTimeout(200);
    await fits();
    await shot("hex");
    await page.locator("#gridstylebtn").click();
    await page.waitForTimeout(200);
    await fits();
    await shot("mosaic");
    await page.locator("#gridstylebtn").click();
    await page.waitForTimeout(200);
    await button("Winter Static — open album").click();
    await heading("Winter Static").waitFor();
    await button("Back").click();
    await button("List").click();
    await page.locator(".albumrow[data-album=al2] .sdl").click();
    await page.locator(".albumrow[data-album=al2] .sdl[aria-pressed=true]").waitFor();
    await shot("album-rows");
    await search.fill("remote");
    const remote = page.locator(".albumrow", { hasText: "Remote Album" });
    await remote.waitFor();
    await remote.locator("img").waitFor();
    assert(await remote.locator("img").evaluate((img) => img.complete && img.naturalWidth > 1));
    await button("Clear search").click();
    await page.evaluate(() => { window.fixtureHoldAlbum = true; });
    await button("Winter Static").click();
    await page.waitForFunction(() => typeof window.fixtureReleaseAlbum === "function");
    await closeSearch();
    await button("Settings").click();
    await page.evaluate(() => { window.fixtureHoldAlbum = false; window.fixtureReleaseAlbum(); });
    await page.waitForTimeout(150);
    await page.getByRole("region", { name: "Settings" }).waitFor();
    await button("Close settings").click();
    // A cached album may already be open behind Settings; return to the list first.
    if (await page.getByRole("heading", { name: "Winter Static", exact: true }).count()) {
      await button("Back").click();
      await page.waitForTimeout(120);
    }
    await button("Winter Static").click();
    await heading("Winter Static").waitFor();
    await root();
    await button("Cards").click();

    await button("Artists").click();
    await button("Search").click();
    await search.fill("Aiko");
    await page.getByRole("button", { name: /Aiko Marsh/ }).first().click();
    await heading("Aiko Marsh").waitFor();
    await button("Play").first().click();
    await page.locator("#player.on").waitFor();

    await root();
    await button("Liked").click();
    await button("Covers only").click();
    const liked = page.locator(".song-cover-grid .covercell").first();
    await liked.scrollIntoViewIfNeeded();
    await liked.dispatchEvent("pointerdown", { pointerId: 7, isPrimary: true, pointerType: "touch", button: 0 });
    const actions = page.getByRole("dialog", { name: /Actions for Opening/ });
    await actions.waitFor();
    await liked.dispatchEvent("pointerup", { pointerId: 7, isPrimary: true, pointerType: "touch" });
    await page.locator(".song-action-backdrop").dispatchEvent("click", { detail: 1 });
    assert(await actions.isVisible(), "opening release must leave the menu open");
    assert.equal(await actions.getByRole("button").first().textContent(), "Play");
    assert.equal(await actions.getByText("Unlike", { exact: true }).count(), 1);
    await page.keyboard.press("Escape");
    await actions.waitFor({ state: "hidden" });
    await button("List").click();
    await page.locator(".trackrow").first().waitFor();
    await button("Cards").click();
    await page.locator(".song-card-grid .songcard").first().waitFor();
    await button("Search").click();
    await search.fill("does not match");
    assert.equal(await page.locator(".songrow").count(), 0);
    await button("Playlists").click();
    await search.fill("Kitchen");
    await page.locator(".plcard").waitFor();
    assert.equal(await page.locator(".plcard").count(), 1);
    await page.locator(".plcard .collage img").first().waitFor();
    await page.locator(".plcard .sdl").waitFor();
    await shot("playlist-cards");
    await button("Covers only").click();
    assert.equal(await page.locator(".playlist-cover-grid > .covercell").count(), 1);
    await shot("playlist-grid");
    await button("List").click();
    assert.equal(await page.locator(".playlistrow").count(), 1);
    await page.locator(".playlistrow .sdl").waitFor();
    await shot("playlist-rows");
    await button("Kitchen radio").click();
    await heading("Kitchen radio").waitFor();
    assert.equal(await page.locator(".songrow .sdl").count(), 2);
    await shot("playlist-detail");
    await root();
    await button("Songs").click();
    await button("Cards").click();
    await page.locator(".song-card-grid .songcard").first().waitFor();
    await page.locator(".song-card-grid [data-id=s30] .sdl").click();
    await page.locator(".song-card-grid [data-id=s30] .sdl[aria-pressed=true]").waitFor();
    await shot("song-cards");
    await button("Covers only").click();
    await page.locator(".song-cover-grid > .covercell").first().waitFor();
    await shot("song-grid");
    await button("List").click();
    await page.locator(".songrow[data-id=s31] .sdl").click();
    await page.locator(".songrow[data-id=s31] .sdl[aria-pressed=true]").waitFor();
    await shot("song-rows");
    await button("Cards").click();

    await button("Activity").click();
    await page.getByText("6 songs played", { exact: true }).waitFor();
    await page.getByText("Pinned at the top", { exact: false }).waitFor();
    await page.locator(".actexpand").click();
    await page.getByText("Track 1", { exact: true }).waitFor();
    assert.equal(await page.getByText("Track 6", { exact: true }).count(), 0);
    await button("Show 1 more").click();
    await page.getByText("Track 6", { exact: true }).waitFor();
    await button("Search").click();
    await search.fill("nobody matches");
    await page.getByText("No matching activity.").waitFor();
    await button("Clear search").click();
    await fits();
    await shot("activity");
    await page.locator(".actday .actwho").first().click();
    await heading("Alex").waitFor();
    await page.locator(".mpswitch").getByRole("button", { name: /History/ }).click();
    await fits();
    assert(await page.locator(".memberpage").evaluate((element) => element.getBoundingClientRect().right <= innerWidth));
    await shot("member-profile");
    await page.locator(".mpback").click();
    await page.locator(".actday").first().waitFor();
    await closeSearch();
    // A short activity page cannot scroll up again to recover a hidden bar.
    await page.waitForFunction(() => scrollY > 4 || document.documentElement.dataset.navMinimized === "off");
    await button("Settings").click();
    await page.getByRole("region", { name: "Settings" }).waitFor();
    await page.getByRole("button", { name: /Appearance & layout/ }).click();
    await page.getByRole("switch", { name: "Art behind the page" }).uncheck();
    await button("Light").click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    await shot("light-settings");
    await button("Dark").click();
    await page.getByRole("switch", { name: "Art behind the page" }).check();
    await button("Cozy").click();
    await page.getByRole("slider", { name: "Cover corner radius" }).focus();
    await page.getByRole("slider", { name: "Cover corner radius" }).press("End");
    assert.equal(await page.locator("html").getAttribute("data-density"), "cozy");
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("--card-radius")), "22px");
    await shot("settings");
    await page.getByRole("switch", { name: "Art behind the page" }).uncheck();
    await button("Close settings").click();

    await root();
    await album();
    await button("Play").first().click();
    await page.locator("#player.on").waitFor();
    await page.waitForFunction(() => {
      const image = document.querySelector("#plart");
      return image?.complete && image.naturalWidth > 1;
    });
    assert.match(await page.evaluate(() => document.documentElement.style.getPropertyValue("--player-art")), /data:image/);
    await shot("compact");
    await root();
    await button("Settings").click();
    await page.getByRole("button", { name: /Appearance & layout/ }).click();
    const artToggle = page.getByRole("switch", { name: "Art behind the page" });
    const wash = () => page.evaluate(() => getComputedStyle(document.body, "::before").backgroundImage);
    assert.equal(await wash(), "none");
    await artToggle.check();
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("--page-art")), "");
    const pageBgSelect = page.getByLabel("Page background");
    if (await pageBgSelect.count() && await pageBgSelect.isEnabled()) await pageBgSelect.selectOption("wash");
    assert.match(await wash(), /data:image/);
    assert.equal(await page.locator(".sheet.inline").evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
    await shot("settings-playing");
    await artToggle.uncheck();
    assert.equal(await wash(), "none");
    await button("Close settings").click();
    await album();
    // Exercise the ordinary next/previous controls and the real metadata path, not just
    // an injected snapshot. The second track shares the album's artwork.
    await page.locator("#plnext").click();
    await page.waitForFunction(() => document.querySelector("#pltitle")?.textContent?.includes("Second Light"));
    await page.waitForFunction(() => {
      const image = document.querySelector("#plart");
      return image?.complete && image.naturalWidth > 1;
    });
    assert.match(await page.locator("#plsub").textContent(), /Aiko Marsh.*Winter Static/);
    if (await page.evaluate(() => Boolean(navigator.mediaSession && window.MediaMetadata))) {
      await page.waitForFunction(() => {
        const metadata = navigator.mediaSession.metadata;
        return metadata?.title === "Second Light" && metadata.artist === "Aiko Marsh" && metadata.album === "Winter Static" && metadata.artwork.length > 0;
      });
    }
    // Previous restarts the current song after three seconds. Seek to the start first so this
    // checks the ordinary previous-track move however long the metadata check above took
    // (pressing Home on a range already at zero fires no change event at all).
    await page.locator("#plseek").evaluate((el) => {
      el.value = "0";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.waitForFunction(() => document.querySelector("#pltime")?.textContent?.trim() === "0:00");
    await page.locator("#plprev").click();
    await page.waitForFunction(() => document.querySelector("#pltitle")?.textContent?.includes("Opening"));
    await page.locator("#pllike").click();
    await page.waitForFunction(() => document.querySelector("#pllike")?.getAttribute("aria-pressed") === "false");
    await page.locator("#pllike").click();
    await page.waitForFunction(() => document.querySelector("#pllike")?.getAttribute("aria-pressed") === "true");
    await page.locator("#plplay").click();
    await page.waitForFunction(() => document.querySelector("#plplay")?.getAttribute("aria-label") === "Play");
    await page.locator("#plplay").click();
    await page.waitForFunction(() => document.querySelector("#plplay")?.getAttribute("aria-label") === "Pause");
    await page.locator("#qgrip").click();
    await page.locator("#playback-panel.open").waitFor();
    assert.equal(await page.locator("#qgrip").getAttribute("aria-expanded"), "true");
    await button("Close playback queue").click();
    await page.locator("#playback-panel.open").waitFor({ state: "hidden" });
    // Use Chromium's touch injection: actual pointer events, not a synthetic click.
    const cdp = engine === chromium ? await page.context().newCDPSession(page) : null;
    const touch = async (type, x, y) => {
      if (cdp) return cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
      if (type === "touchStart") { await page.mouse.move(x, y); await page.mouse.down(); }
      else if (type === "touchMove") await page.mouse.move(x, y);
      else await page.mouse.up();
    };
    const drag = async (selector, distance) => {
      const box = await page.locator(selector).boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await touch("touchStart", x, y);
      for (let i = 1; i <= 15; i++) await touch("touchMove", x, y + distance * i / 15);
    };
    await drag("#plartwrap", -220);
    assert.equal(await page.locator("#player-full.drag-preview").count(), 1);
    await shot("drag");
    await touch("touchEnd", 0, 0);
    await page.locator("#player-full.on").waitFor();
    await page.waitForTimeout(350);
    await shot("full");
    await drag("#pfclose", 220);
    await touch("touchEnd", 0, 0);
    await page.locator("#player-full.on").waitFor({ state: "hidden" });
    await page.waitForTimeout(500);

    await root();
    await page.locator("#plsub a.psub-b").click();
    await heading("Winter Static").waitFor();
    await page.locator("#pltitle").click();
    await page.locator("#player-full.on").waitFor();
    await page.waitForTimeout(350);
    await page.locator("#pfqueue").click();
    await page.locator("#playback-panel.open").waitFor();
    await button("Close playback queue").click();
    await page.locator("#playback-panel.open").waitFor({ state: "hidden" });
    await page.waitForTimeout(600);
    await page.locator("#pfsub a.psub-b").click();
    await page.locator("#player-full.on").waitFor({ state: "hidden" });
    await heading("Winter Static").waitFor();

    // The saved download and the device preferences survive an app reload.
    await page.reload();
    await heading("Albums").waitFor();
    assert.equal(await search.count(), 0);
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    assert.equal(await page.locator("html").getAttribute("data-bgart"), "off");
    assert.equal(await page.locator("html").getAttribute("data-density"), "cozy");
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("--card-radius")), "22px");
    await button("Downloads").click();
    await page.getByText("Opening", { exact: true }).first().waitFor();
    await fits();
    assert.deepEqual(errors, [], "no uncaught browser errors");
    console.log(`PASS ${width}×${height}: cache, search, all layouts, downloads, artist playback, activity, settings, touch and album navigation`);
  } catch (error) {
    await shot("failure");
    console.log(await page.evaluate(() => { const nav=document.querySelector("#appnav"); const rect=nav?.getBoundingClientRect(); return {viewport:[innerWidth,innerHeight],rect:rect?.toJSON(),body:document.body.className,navInert:nav?.inert,scroll:[scrollX,scrollY],hit:rect ? document.elementFromPoint(rect.x+rect.width/8,rect.y+rect.height/2)?.outerHTML.slice(0,300):null}; }));
    throw error;
  } finally {
    await page.close();
  }
}

async function testShuffleRules(browser) {
  const url = "http://127.0.0.1:" + server.address().port + "/";
  const button = "#btn-shuffle-mobile";
  async function open(flags = {}) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, colorScheme: "dark",
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(nativeFixture);
    if (Object.keys(flags).length) {
      await page.addInitScript((flags) => {
        if (flags.allHeard) window.fixtureAllHeard = true;
        if (flags.noHistory) localStorage.setItem("fixture.noHistory", "1");
      }, flags);
    }
    await page.goto(url);
    await page.locator(button).waitFor();
    await page.waitForFunction(() => window.fixturePingDone === true);
    return { page, errors };
  }
  const sheetOf = (page) => page.getByRole("dialog", { name: "Shuffle rules" });
  const savedQueue = (page) => page.evaluate(() => localStorage.getItem("hl.player.queue.v1"));
  const queueIds = async (page) => JSON.parse(await savedQueue(page)).queue.map((song) => song.id);
  async function hold(page) {
    const box = await page.locator(button).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
  }
  async function toast(page, message) {
    await page.locator("#toast").getByText(message, { exact: true }).waitFor();
  }
  async function returnedFocus(page) {
    await page.waitForFunction(() => document.activeElement?.id === "btn-shuffle-mobile");
  }

  // 1-3: tap, hold, keyboard/context-menu and a ruled shuffle on one page.
  {
    const { page, errors } = await open();
    try {
      await page.locator(button).click();
      await toast(page, "Shuffling 12 songs");
      assert.equal(await sheetOf(page).count(), 0, "a short tap must not open the rules sheet");
      const afterTap = await savedQueue(page);
      const queue = JSON.parse(afterTap).queue;
      assert.equal(queue.length, 12);
      // The first random pick is already in local history. Reserve a different
      // track as the one unheard song, regardless of the shuffle order.
      const unheard = queue.at(-1).id;
      await page.evaluate(ids => {
        window.fixtureHistory = ids.map(id => ({ id, lastPlayed: Date.now() / 1000 - 60 }));
      }, queue.slice(0, -1).map(song => song.id));

      await hold(page);
      const sheet = sheetOf(page);
      await sheet.waitFor();
      await page.waitForTimeout(100);
      assert.equal(await savedQueue(page), afterTap, "the swallowed click after a hold must not reshuffle");
      for (const label of ["Shuffle", "Not heard in the last day", "Not heard in the last week", "Not heard in the last month"])
        assert.equal(await sheet.getByRole("button", { name: label, exact: true }).count(), 1, label);
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden" });
      await returnedFocus(page);

      await page.keyboard.press("Shift+F10");
      await sheet.waitFor();
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden" });
      await returnedFocus(page);

      const prevented = await page.locator(button).evaluate((element) => {
        const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
        return element.dispatchEvent(event) === false;
      });
      assert.equal(prevented, true, "contextmenu default must be prevented");
      await sheet.waitFor();
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden" });
      await returnedFocus(page);

      await hold(page);
      await sheet.waitFor();
      await sheet.getByRole("button", { name: "Not heard in the last week", exact: true }).click();
      await sheet.waitFor({ state: "hidden" });
      await toast(page, "Shuffling 1 song not heard in the last week");
      assert.deepEqual(await queueIds(page), [unheard]);
      assert.deepEqual(errors, [], "no uncaught browser errors on rules page");
    } finally { await page.close(); }
  }

  // 4: every song heard 60 seconds ago -> ruled shuffle reports empty and leaves the queue alone.
  {
    const { page, errors } = await open({ allHeard: true });
    try {
      await page.locator(button).click();
      await toast(page, "Shuffling 12 songs");
      const before = await savedQueue(page);
      await hold(page);
      const sheet = sheetOf(page);
      await sheet.waitFor();
      await sheet.getByRole("button", { name: "Not heard in the last week", exact: true }).click();
      await sheet.waitFor({ state: "hidden" });
      await toast(page, "Every song here was heard in the last week. Try a wider window.");
      assert.equal(await savedQueue(page), before, "an empty ruled shuffle must not touch the queue");
      assert.deepEqual(errors, [], "no uncaught browser errors on all-heard page");
    } finally { await page.close(); }
  }

  // 5: server without hardlyHistory disables the rules but keeps plain shuffle.
  {
    const { page, errors } = await open({ noHistory: true });
    try {
      assert.deepEqual(await page.evaluate(() => window.fixturePingExtensions), ["hardlyActivity"]);
      await hold(page);
      const sheet = sheetOf(page);
      await sheet.waitFor();
      for (const label of ["Not heard in the last day", "Not heard in the last week", "Not heard in the last month"])
        assert.equal(await sheet.getByRole("button", { name: label, exact: true }).isDisabled(), true, label);
      const plain = sheet.getByRole("button", { name: "Shuffle", exact: true });
      assert.equal(await plain.isEnabled(), true);
      await sheet.getByText("Update the HardlyListening server to use shuffle rules.", { exact: true }).waitFor();
      await plain.click();
      await sheet.waitFor({ state: "hidden" });
      await toast(page, "Shuffling 12 songs");
      assert.equal(JSON.parse(await savedQueue(page)).queue.length, 12);
      assert.deepEqual(errors, [], "no uncaught browser errors on no-history page");
    } finally { await page.close(); }
  }
  console.log("PASS shuffle rules: tap, long-press, context menu, keyboard, ruled, empty, unavailable");
}

async function testMenuOrder(browser, sync) {
  const page = await browser.newPage({viewport:{width:390,height:844}, isMobile:true, hasTouch:true});
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => console.error(error));
  try {
    await page.addInitScript(nativeFixture, true);
    await page.addInitScript(value => { window.fixtureMenus = value; }, sync);
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await page.waitForFunction(() => window.fixturePingDone);
    await page.getByRole("button",{name:"Settings",exact:true}).click();
    await page.getByRole("button", { name: /^Menus/ }).click();
    await page.locator(".menu-settings summary").click();
    await page.locator('[data-move="library-songs--1"]').click();
    await page.locator('[data-move="main-library-1"]').click();
    await page.waitForFunction(() => !document.querySelector("#appnav button:first-child").textContent.includes("Library"));
    assert.equal(await page.evaluate(() => window.fixtureCalls.some(([,e]) => e === "setHardlyMenus")),sync);
    if (sync) await page.evaluate(() => localStorage.setItem("fixture.order", JSON.stringify({library:["songs","playlists","artists","albums"]})));
    await page.reload();
    await page.waitForFunction(n => document.querySelector("#libviews button:nth-of-type("+n+")")?.dataset.view === "songs",sync ? 1 : 3);
    if (!sync) assert.equal(await page.evaluate(() => window.fixtureCalls.some(([,e]) => e === "getHardlyMenus")),false);
    console.log("PASS menu order",sync ? "server" : "local");
  } finally { await page.close(); }
}

async function testDock(browser, width, height) {
  const phone = width < 1000;
  const page = await browser.newPage({viewport:{width,height}, isMobile:phone, hasTouch:phone,
    reducedMotion:"reduce", colorScheme:"dark", ...(phone ? {userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"} : {})});
  page.setDefaultTimeout(6500);
  const button = name => page.getByRole("button", {name,exact:true});
  const shot = name => page.screenshot({path:path.join(output, width+"-"+name+".png")});
  const errors = [];
  try {
    await page.addInitScript(nativeFixture, true);
    await page.addInitScript(() => { window.fixtureBrokenLarge = true; });
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await button("Winter Static").click();
    await button("Play").first().click();
    await page.waitForFunction(() => document.querySelector("#plart")?.naturalWidth > 1);
    await button("Library").click();
    for (const edge of ["bottom","top","left","right"]) {
      if (edge !== "bottom") {
        await button("Settings").click();
        await page.getByRole("button", { name: /Appearance & layout/ }).click();
        await page.getByRole("group",{name:"Player position"}).getByText(edge[0].toUpperCase()+edge.slice(1),{exact:true}).first().click();
        await button("Library").click();
      }
      await page.waitForFunction(pos => document.documentElement.dataset.playerpos === pos, edge);
      await page.waitForTimeout(180);
      await shot(edge);
      if (width === 390 && edge === "bottom") await require("../../../tests/compact-scroll.cjs")(page, shot);
      await page.locator("#qgrip").click();
      await page.locator("#playback-panel.open").waitFor();
      await page.waitForTimeout(200);
      await shot(edge+"-queue");
      const result = await page.evaluate(edge => {
        const rect = s => document.querySelector(s).getBoundingClientRect();
        const bar = rect("#player"), queue = rect("#playback-panel"), library = rect(".player-shell");
        const fail = [], check = (ok, msg) => { if (!ok) fail.push(edge + " " + msg); };
        check(document.documentElement.scrollWidth <= innerWidth+1,"overflow");
        check(queue.left >= -1 && queue.right <= innerWidth+1 && queue.bottom <= innerHeight+1 && queue.top >= -1,"queue bounds");
        const buttons = ["#plprev","#plplay","#plnext","#plshuffle","#plrepeat","#pllike","#plsave button","#qgrip"];
        for (const sel of buttons) {
          const b=rect(sel);
          check(b.left >= bar.left-1 && b.right <= bar.right+1 && b.top >= bar.top-19 && b.bottom <= bar.bottom+19,sel+" bounds");
          check(document.querySelector(sel).contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)),sel+" blocked");
        }
        const mid = s => rect(s).left + rect(s).width/2;
        check(Math.abs(mid("#plmeta")-mid("#plplay"))<1,"play center");
        check(Math.abs(rect("#pllike svg").width-rect("#plsave svg").width)<1,"download size");
        if (edge==="top" || edge==="bottom") {
          const row=["#plshuffle","#plprev","#plplay","#plnext","#plrepeat"].map(mid);
          check(row[1]>row[0] && row.slice(1).every((x,i)=>Math.abs(x-row[i]-row[1]+row[0])<1),"spacing");
          check(edge==="top" ? Math.abs(queue.top-bar.bottom)<30 : Math.abs(queue.bottom-bar.top)<42,"queue anchor");
        } else {
          check(rect("#plprev").bottom <= rect("#plplay").top+1 && rect("#plplay").bottom <= rect("#plnext").top+1,"vertical transport");
          check(edge==="left" ? queue.left>=bar.right : queue.right<=bar.left,"side clearance");
          check(Math.abs(library.left+library.right-innerWidth)<2,"page shifted");
          if(innerHeight>innerWidth) check(Math.abs(bar.height-(innerWidth-28))<1,"side length");
          for (const card of document.querySelectorAll(".album-card")) {
            const box=card.getBoundingClientRect();
            check(box.bottom<=bar.top || box.top>=bar.bottom || box.right<=bar.left || box.left>=bar.right,"card overlap");
          }
        }
        return fail;
      },edge);
      errors.push(...result);
      await page.locator("#qgrip").click();
      await page.locator("#playback-panel.open").waitFor({state:"hidden"});
    }
    if (width === 390) {
      await button("Songs").click();
      await button("List").click();
      await page.locator(".songtable > .songrow").first().waitFor();
      for (const y of [0,130,0]) {
        await page.evaluate(y => window.scrollTo(0,y), y);
        await page.waitForTimeout(350);
        await shot("rows-"+y);
        const bad = await page.evaluate(() => {
          const dock = document.querySelector("#player").getBoundingClientRect();
          return [...document.querySelectorAll(".songtable > .songrow")].filter(row => {
            const box = row.getBoundingClientRect();
            return box.bottom > dock.top + 1 && box.top < dock.bottom - 1
              ? box.right > dock.left : (box.bottom < dock.top - 1 || box.top > dock.bottom + 1) && row.hasAttribute("data-beside-player");
          }).length;
        });
        if (bad) errors.push("row clearance at "+y+": "+bad);
      }
    }
    console.log(width,errors.length ? errors : "PASS all four docks");
    return errors;
  } finally {await page.close();}
}

async function testDrawer(browser, width, height, top, bottom) {
  const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true, reducedMotion: "reduce",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" });
  page.setDefaultTimeout(6000);
  const shot = name => page.screenshot({ path: path.join(output, width + "-" + name + ".png") });
  const button = name => page.getByRole("button", { name, exact: true });
  try {
    await page.addInitScript(nativeFixture, true);
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await page.addStyleTag({ content: ":root { --safe-t:" + top + "px!important; --safe-b:" + bottom + "px!important }" });
    await button("Show pins").click();
    const grid = page.locator("#pins-panel ul");
    await grid.waitFor();
    assert.equal(await grid.locator("li").count(), 7);
    await page.locator("#pins-panel img").first().waitFor();
    await shot("pins");
    if (width === 390) {
      for (const [kind, name] of [["album", "Winter Static"], ["playlist", "Late night"]]) {
        await grid.getByRole("button", { name: "Open " + kind + " " + name, exact: true }).click();
        await page.getByRole("heading", { name, exact: true }).first().waitFor();
        assert.equal(await page.locator("#pins-panel").count(), 0);
        await button("Library").click();
        await button("Show pins").click();
      }
    }
    await button("Next pins").click();
    await page.waitForFunction(() => document.querySelector("#pins-panel ul").scrollLeft > 10);
    await button("Previous pins").click();
    await button("Edit").click();
    await button("Unpin Late night").click();
    await page.waitForFunction(() => document.querySelectorAll("#pins-panel li").length === 6);
    await button("Done").click();
    await button("Play Opening").first().click();
    await page.locator("#player.on").waitFor();
    await button("Hide pins").click();
    await page.locator("#pltitle").click();
    await page.locator("#player-full.on").waitFor();
    await page.waitForTimeout(400);
    await shot("fit");
    const boxes = await page.evaluate(() => [".pf-panel", "#pfclose", "#pfplay", "#pfcues", "#pfqueue", "#pflike"].map(sel => {
      const {top,bottom,left,right} = document.querySelector(sel).getBoundingClientRect();
      return {sel,top,bottom,left,right};
    }));
    const [panel] = boxes;
    assert(panel.top >= top + 8 && panel.bottom <= height - bottom - 8, JSON.stringify(boxes));
    for (const b of boxes.slice(1)) assert(b.top >= panel.top && b.bottom <= panel.bottom && b.left >= panel.left && b.right <= panel.right, JSON.stringify(boxes));
    await page.locator("#pfclose").click();
    await button("Settings").click();
    await page.getByRole("button", { name: /Appearance & layout/ }).click();
    await button("OLED black").click();
    for (const name of ["Art behind the page", "Glass panels"]) await page.getByRole("switch", { name }).check();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => getComputedStyle(document.body, "::before").backgroundImage.includes("data:image"));
    await shot("settings-art");
    if (width === 390) {
      await page.locator("#pltitle").click();
      await page.locator("#player-full.on").waitFor();
      await page.waitForTimeout(400);
      await shot("fit-oled");
      await page.locator("#pfclose").click();
    }
    for (const selector of [".sheet.inline", ".sheet.inline .sheet-head"]) {
      assert(await page.locator(selector).evaluate(el => {
        const css = getComputedStyle(el);
        return css.backgroundColor === "rgba(0, 0, 0, 0)" && css.backgroundImage === "none" &&
          (css.backdropFilter || css.webkitBackdropFilter || "none") === "none" && css.boxShadow === "none";
      }), selector);
    }
    console.log("PASS drawer, player fit and Settings artwork", width, height);
  } finally { await page.close(); }
}

async function testEdgeProgress(browser) {
  const width = 390, height = 844;
  const page = await browser.newPage({
    viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
    reducedMotion: "reduce", colorScheme: "dark",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const shot = (name) => page.screenshot({ path: path.join(output, `${width}-${name}.png`) });
  try {
    await page.addInitScript(nativeFixture);
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await button("Winter Static").click();
    await button("Play").first().click();
    await page.locator("#player.on").waitFor();
    await page.waitForFunction(() => document.querySelector("#pldur")?.textContent?.trim() === "0:20");
    await page.locator("#plplay").click();
    await page.waitForFunction(() => document.querySelector("#plplay")?.getAttribute("aria-label") === "Play");
    await page.locator("#plseek").evaluate((el) => {
      el.value = "400";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.evaluate(() => { document.body.style.minHeight = "3000px"; window.scrollTo(0, 170); });
    await page.waitForSelector("#player.compact-reduced");
    await page.waitForTimeout(240);
    const reduced = await page.evaluate(() => {
      const bar = document.querySelector("#player");
      const edge = bar?.querySelector(".pl-edge-progress");
      if (!bar || !edge) return { found: false };
      const barBox = bar.getBoundingClientRect(), edgeBox = edge.getBoundingClientRect();
      const style = getComputedStyle(edge);
      const after = getComputedStyle(edge, "::after");
      return {
        found: true,
        display: style.display,
        pointerEvents: style.pointerEvents,
        top: edgeBox.top - barBox.top,
        width: edgeBox.width,
        barWidth: barBox.width,
        height: parseFloat(after.height),
        progress: Number(getComputedStyle(edge).getPropertyValue("--pl-progress")),
        scaleX: Number(new DOMMatrix(after.transform === "none" ? undefined : after.transform).a),
      };
    });
    assert(reduced.found, "the reduced compact player needs a .pl-edge-progress light");
    assert.notEqual(reduced.display, "none", "the edge progress must be shown while reduced");
    assert.equal(reduced.pointerEvents, "none", "the edge progress is read-only");
    assert(Math.abs(reduced.top) <= 1, `the edge light must sit on the top edge: ${reduced.top}`);
    assert(Math.abs(reduced.width - reduced.barWidth) <= 2, `edge light must span the bar: ${reduced.width}/${reduced.barWidth}`);
    assert(reduced.height >= 1 && reduced.height <= 4, `thin edge light expected, got ${reduced.height}px`);
    assert(Math.abs(reduced.progress - 0.4) < 0.05, `edge progress should follow playback: ${reduced.progress}`);
    assert(Math.abs(reduced.scaleX - reduced.progress) < 0.05, `edge fill should match progress: ${reduced.scaleX}/${reduced.progress}`);
    await shot("edge-reduced");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForSelector("#player:not(.compact-reduced)");
    await page.waitForTimeout(240);
    assert.equal(await page.evaluate(() => {
      const edge = document.querySelector("#player .pl-edge-progress");
      return edge ? getComputedStyle(edge).display : "missing";
    }), "none", "edge progress must disappear when the scrub returns");
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function testConcerts(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(8000);
  const button = name => page.getByRole("button", { name, exact: true });
  try {
    await page.addInitScript(nativeFixture, true);
    await page.addInitScript(() => { window.fixtureConcerts = true; });
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await button("Artists").click();
    await page.getByText("Aiko Marsh", { exact: true }).first().click();
    const artist = page.getByRole("region", { name: "Aiko Marsh concerts" });
    await artist.getByRole("link").first().waitFor();
    assert.equal(await artist.getByRole("link").count(), 2);
    await button("All Upcoming Concerts ›").click();
    assert.equal(await artist.getByRole("link").count(), 3);
    assert.equal(await artist.getByRole("link").first().getAttribute("href"),
      "https://www.ticketmaster.com/event/show-0");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => document.documentElement.dataset.navMinimized === "off");
    await button("Activity").click();
    await button("Concerts").click();
    await page.getByLabel("Location").fill("93706");
    await button("Find concerts").click();
    const nearby = page.getByRole("region", { name: "Nearby concerts" });
    await nearby.getByText("In 2 days · 12 mi away").waitFor();
    assert.equal(await nearby.getByRole("link").count(), 1);
    await page.getByRole("combobox", { name: "Show", exact: true }).selectOption("nearby");
    await button("Find concerts").click();
    await nearby.getByText("Fixture artist live in Sacramento").waitFor();
    assert.equal(await nearby.getByRole("link").count(), 3);
    assert.equal(await page.evaluate(() => localStorage.getItem("hl.concerts.location")), "93706");
  } finally { await page.close(); }
}

async function testFullscreenLayers(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(8000);
  const button = name => page.getByRole("button", { name, exact: true });
  const shot = name => page.screenshot({ path: path.join(output, `390-${name}.png`) });
  try {
    await page.addInitScript(nativeFixture, true);
    await page.addInitScript(() => {
      const raw = JSON.parse(localStorage.getItem("hl.player.appearance.v1") || "{}");
      localStorage.setItem("hl.player.appearance.v1", JSON.stringify({ ...raw, pageBackground: "particles" }));
    });
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await button("Winter Static").click();
    await button("Play").first().click();
    await page.locator("#player.on").waitFor();
    await page.waitForFunction(() => document.querySelector("#plart")?.naturalWidth > 1);
    assert(await page.locator(".page-effect.particles").count(), "particle page background should be visible before fullscreen");
    await page.locator("#pltitle").click();
    await page.locator("#player-full.on").waitFor();
    await page.waitForFunction(() => !document.querySelector("#player-full").classList.contains("drag-preview"));
    await page.waitForTimeout(200);
    const result = await page.evaluate(() => {
      const panel = document.querySelector("#player-full .pf-panel");
      const wash = panel?.querySelector(".pf-artwash");
      const clip = el => {
        if (!el) return "missing";
        const style = getComputedStyle(el);
        return style.clipPath !== "none" ? style.clipPath : style.webkitClipPath;
      };
      const probe = (className, tag = "div") => {
        const node = document.createElement(tag);
        node.className = className;
        panel?.append(node);
        const path = clip(node);
        node.remove();
        return path;
      };
      return {
        particles: document.querySelectorAll(".page-effect.particles").length,
        menu: document.querySelector("#appnav") && getComputedStyle(document.querySelector("#appnav")).display,
        radius: panel && getComputedStyle(panel).borderRadius,
        wash: clip(wash),
        washLayer: wash && getComputedStyle(wash, "::before").content,
        noise: clip(panel?.querySelector("canvas.pf-noise")),
        effect: probe("player-effect"),
        dither: probe("dither-backdrop", "canvas"),
      };
    });
    assert.equal(result.particles, 1, "particle background must remain mounted behind fullscreen");
    assert.notEqual(result.menu, "none", "bottom menu must remain rendered behind fullscreen");
    assert.match(result.radius, /\d+px/);
    for (const [name, value] of Object.entries({ wash: result.wash, noise: result.noise, effect: result.effect, dither: result.dither })) {
      assert.match(value, /round/, `${name} must clip to the panel's rounded outline: ${value}`);
      assert.match(value, new RegExp(result.radius), `${name} must use the panel's radius ${result.radius}: ${value}`);
    }
    assert.notEqual(result.washLayer, "none", "fullscreen art wash should still render on the clipped layer");
    await shot("fullscreen-layers");
  } finally { await page.close(); }
}

async function testUiFixes(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(8000);
  const button = name => page.getByRole("button", { name, exact: true });
  const heading = name => page.getByRole("heading", { name, exact: true }).first();
  const shot = name => page.screenshot({ path: path.join(output, `390-${name}.png`) });
  try {
    await page.addInitScript(nativeFixture, true);
    await page.addInitScript(() => { window.fixtureLocal = true; });
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await heading("Albums").waitFor();

    // Search is back in the top header and filters the open view.
    await button("Search").click();
    assert.equal(await page.locator(".library-header #context-search").count(), 1);
    await page.getByRole("searchbox").fill("winter");
    assert.equal(await page.locator(".album-card").count(), 1);
    await button("Hide search").click();
    assert.equal(await page.locator(".album-card").count(), 6);

    // The old flat bottom bar replaces the glass pill, with no decorative shapes.
    assert.equal(await page.locator(".hl-glass-menu, .hl-glass-shapes, .nav-mini").count(), 0);
    const bar = await page.locator("#appnav").evaluate(el => {
      const style = getComputedStyle(el);
      return { position: style.position, background: style.backgroundColor, borderRadius: style.borderRadius };
    });
    assert.equal(bar.position, "fixed");
    assert.equal(bar.borderRadius, "0px");

    // On this device uses the shared header styling, not an opaque separate header.
    await button("On this device").click();
    await heading("On this device").waitFor();
    await page.waitForTimeout(100);
    const localHeader = await page.evaluate(() => {
      const header = document.querySelector(".local-header");
      const title = document.querySelector("#local-title");
      const style = getComputedStyle(header);
      return {
        position: style.position,
        background: style.backgroundColor,
        fontSize: getComputedStyle(title).fontSize,
        shadow: style.boxShadow,
      };
    });
    assert.equal(localHeader.fontSize, "32px");
    assert(localHeader.position === "static" || localHeader.background === "rgba(0, 0, 0, 0)");
    await shot("on-this-device");

    await button("Library").click();
    await heading("Albums").waitFor();
    await button("Winter Static").click();
    await button("Play").first().click();
    await page.locator("#player.on").waitFor();
    await page.waitForFunction(() => document.querySelector("#plart")?.naturalWidth > 1);
    await shot("compact-with-nav");

    // The bottom bar slides down on a downward scroll and returns on upward scroll.
    await page.evaluate(() => { document.body.style.minHeight = "3000px"; window.scrollTo(0, 0); });
    await page.waitForTimeout(80);
    await page.evaluate(() => window.scrollTo(0, 170));
    await page.waitForFunction(() => document.documentElement.dataset.navMinimized === "on");
    await page.waitForTimeout(260);
    const hidden = await page.locator("#appnav").boundingBox();
    assert(hidden.y >= 844 - 2, `bottom bar should slide out of view: ${JSON.stringify(hidden)}`);
    await page.waitForSelector("#player.compact-reduced");
    const rim = await page.evaluate(() => {
      const bar = document.querySelector("#player");
      const edge = bar.querySelector(".pl-edge-progress");
      const e = getComputedStyle(edge), b = getComputedStyle(bar);
      return {
        radius: e.borderTopLeftRadius,
        barRadius: b.borderTopLeftRadius,
        height: e.height,
        overflow: e.overflow,
      };
    });
    assert.equal(rim.radius, rim.barRadius, `rim must follow top rounding: ${JSON.stringify(rim)}`);
    assert.equal(rim.overflow, "hidden");
    await shot("compact-reduced");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => document.documentElement.dataset.navMinimized === "off");
    await page.waitForTimeout(260);
    const shown = await page.locator("#appnav").boundingBox();
    assert(Math.abs(shown.y + shown.height - 844) <= 2, `bottom bar should slide back: ${JSON.stringify(shown)}`);

    // Tapping open uses slide+fade, not the squash transform.
    await page.locator("#pltitle").click();
    await page.locator("#player-full.on").waitFor();
    assert.equal(await page.locator("#player-full.drag-preview").count(), 0);
    await page.waitForFunction(() => {
      const panel = document.querySelector("#player-full.on");
      return panel && panel.getAnimations().length === 0 && getComputedStyle(panel).transform === "none";
    });
    const openTransform = await page.locator("#player-full").evaluate(el => getComputedStyle(el).transform);
    assert.equal(openTransform, "none");
    assert.equal(await page.locator("#player-full").evaluate(el => el.getAnimations().length), 0);
    await shot("fullscreen-slide");
    await page.locator("#pfclose").click();
    await page.locator("#player-full.on").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#player-full").evaluate(el => getComputedStyle(el).display), "none");
  } finally { await page.close(); }
}

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await engine.launch({ headless: process.env.HL_PHONE_HEADED !== "1" });
    if (process.argv.includes("--ui-fixes")) {
      await testUiFixes(browser);
      console.log("PASS UI fixes");
      return;
    }
    if (process.argv.includes("--fullscreen-layers")) {
      await testFullscreenLayers(browser);
      console.log("PASS fullscreen clipping and stable underlay");
      return;
    }
    if (process.argv.includes("--concerts")) {
      await testConcerts(browser);
      console.log("PASS artist and Activity concerts");
      return;
    }
    if (process.argv.includes("--menus")) {
      for (const sync of [false,true]) await testMenuOrder(browser, sync);
      return;
    }
    if (process.argv.includes("--dock")) {
      const errors = [];
      for (const size of [[390,844],[320,568],[430,932],[844,390],[1280,800]])
        errors.push(...await testDock(browser,...size));
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--edge")) {
      await testEdgeProgress(browser);
      console.log("PASS compact player reduced edge progress");
      return;
    }
    if (process.argv.includes("--drawer")) {
      for (const size of [[390,844,59,34],[320,568,20,0],[430,932,59,34],[375,667,20,0],[844,390,0,21]])
        await testDrawer(browser, ...size);
      return;
    }
    await testRows(browser);
    if (process.argv.includes("--rows")) return;
    for (const [width, height] of [[320, 568], [390, 844], [430, 932]]) await testPhone(browser, width, height);
    const wide = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    try {
      await wide.addInitScript(nativeFixture);
      await wide.goto("http://127.0.0.1:" + server.address().port + "/");
      await wide.locator("#appnav").waitFor();
      const layout = await wide.locator("#appnav").evaluate((nav) => {
        const box = nav.getBoundingClientRect();
        return { height: box.height, bottom: box.bottom, viewport: innerHeight, padded: parseFloat(getComputedStyle(document.body).paddingBottom) };
      });
      assert(layout.height >= 58 && Math.abs(layout.bottom - layout.viewport) <= 1 && layout.padded >= layout.height, JSON.stringify(layout));
      console.log("PASS wide touch navigation reserves its full height");
    } finally { await wide.close(); }
    await testShuffleRules(browser);
    console.log("Screenshots:", output);
  } finally {
    server.close();
    await browser?.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
