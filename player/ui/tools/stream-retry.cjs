// Run from player/ui with node tools/stream-retry.cjs. All requests are intercepted.
const { chromium, webkit } = require("../../../tests/_pw.cjs");
const { buildSync } = require("esbuild");
const engine = buildSync({ entryPoints: ["src/lib/player/engine.ts"], bundle: true,
  format: "iife", globalName: "HL", write: false }).outputFiles[0].text;

// One second of silence, mono PCM.
const wav = Buffer.alloc(44 + 16000);
wav.write("RIFF");
wav.writeUInt32LE(wav.length - 8, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24);
wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(16000, 40);

(async () => {
  const browser = await (process.env.HL_PHONE_BROWSER === "webkit" ? webkit : chromium)
    .launch({ headless: process.env.HL_PHONE_HEADED !== "1" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    let offline = true;
    await page.route("**/*", route => {
      if (route.request().isNavigationRequest()) {
        return route.fulfill({ contentType: "text/html", body: "<button>Play</button>" });
      }
      if (offline) return route.fulfill({ status: 503, body: "" });
      return route.fulfill({ contentType: "audio/wav", body: wav });
    });
    await page.goto("https://fixture.test/");
    await page.addScriptTag({ content: engine });
    await page.evaluate(() => {
      window.state = {};
      const player = new HL.WebAudioEngine({
        time: position => { if (position > 0) state.advanced = true; },
        ended() {},
        error: message => { state.error = message; },
        loading: value => { state.loading = value; },
        playing: value => { state.playing = value; },
        milestone: kind => { if (kind === "playing") state.started = true; },
      }, undefined, { singleElementPlayback: true });
      document.querySelector("button").onclick = () => {
        if (!player.element.src) player.setSource("https://fixture.test/song.wav");
        player.play();
      };
    });
    await page.click("button");
    await page.waitForFunction(() => state.error && state.playing === false && state.loading === false);
    offline = false;
    await page.click("button");
    await page.waitForFunction(() => state.started && state.advanced && !state.loading);
    console.log("PASS real audio element plays on retry after an HTTP 503");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
