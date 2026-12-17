// Exercise the shipped page and real browser biquads, using a fixture server only.
const fs = require('fs'), path = require('path'), http = require('http'), assert = require('assert');
const { execFileSync } = require('child_process');
const { chromium } = require('./_pw.cjs');
const root = path.join(__dirname, '..');
const baseline = process.env.HL_AUDIO_BASELINE === '1';
const source = baseline ? execFileSync('git', ['show', 'HEAD:web/index.html'], {cwd: root, encoding: 'utf8'})
  : fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
// Expose a private measurement only in this fixture's HTML, never in the shipped page.
const html = source.replace('  // Pausing stops the draw loop',
  '  window.__spectrumAt = spectrumAt;\n  // Pausing stops the draw loop');
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url.startsWith('/api/')) return res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({
    ok:true, tracks:[], all_tracks:[], playlists:[], playlist_tracks:[], folders:[], folder_tracks:[],
    items:{}, stats:{}, viewer:{}, favorites:[], pins:[]
  }));
  if (url === '/') return res.writeHead(200, {'content-type':'text/html'}).end(html);
  const file = path.join(root, 'web', url);
  const types = {'.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml'};
  if (fs.existsSync(file) && fs.statSync(file).isFile()) return res.writeHead(200, {'content-type':types[path.extname(file)] || 'application/octet-stream'}).end(fs.readFileSync(file));
  res.writeHead(404).end();
});
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:900}});
    await page.addInitScript(() => {
      window.__filters = [];
      const create = AudioContext.prototype.createBiquadFilter;
      AudioContext.prototype.createBiquadFilter = function () {
        const filter = create.call(this); window.__filters.push(filter); return filter;
      };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, {waitUntil:'load'});
    await page.waitForTimeout(300);
    const result = await page.evaluate(async () => {
      const delay = ms => new Promise(r => setTimeout(r,ms));
      window.PlayerEQ.apply([0,0,0,6,0,0], true, false, true);
      await delay(200);
      const band = window.__filters.find(f => f.frequency.value === 1000);
      const response = () => {
        const mag = new Float32Array(1), phase = new Float32Array(1);
        band.getFrequencyResponse(new Float32Array([1000]), mag, phase);
        return 20 * Math.log10(mag[0]);
      };
      const boostedDb = response();
      window.PlayerEQ.apply([0,0,0,6,0,0], false, false, true);
      await delay(250);
      const bypassDb = response();
      eqPanelBuilt();
      const slider = document.querySelector('[data-eq-band="3"]');
      slider.value = '-12'; slider.dispatchEvent(new Event('input', {bubbles:true}));
      await delay(200);
      const draggedDb = response();

      // A hot spectrum with a 36 dB slope. Byte data would lose all contrast at
      // its -22 dB ceiling. Repeat the same source with a 40 dB volume reduction.
      const a = document.getElementById('player-audio');
      const spectrum = offset => ({frequencyBinCount:1024,
        getFloatFrequencyData(data) { for(let i=0;i<data.length;i++) data[i] = -4 - 36*i/data.length + offset; },
        getByteFrequencyData(data) { for(let i=0;i<data.length;i++) data[i] = Math.max(0,Math.min(255,(-4-36*i/data.length+offset+88)/66*255)); }
      });
      const settle = offset => { let data; for(let i=0;i<300;i++) data = window.__spectrumAt(spectrum(offset),40); return Array.from(data); };
      a.volume = 1; const hot = settle(0);
      a.volume = 0.01; const quiet = settle(-40);
      const volumeDifference = Math.max(...hot.map((v,i)=>Math.abs(v-quiet[i])));
      const contrast = Math.max(...hot)-Math.min(...hot);
      const ceiling = Math.max(...hot);
      a.volume = 1;
      const quieterMaster = settle(-30);
      const masterDifference = Math.max(...hot.map((v,i)=>Math.abs(v-quieterMaster[i])));
      const silence = settle(-Infinity);
      const silenceLevel = Math.max(...silence);

      // Hidden titles must stop trying to measure themselves, and opening the
      // player must not fetch/decode an entire track solely for scratch audio.
      const track = {id:900,title:'Test song',artist_name:'Artist',album:'Album',artwork:''};
      libAll = [track]; currentRows = [track]; playingId = 900;
      document.getElementById('player').classList.add('on');
      Object.defineProperty(playerAudio, 'duration', {configurable:true, value:180});
      let scratchFetches = 0;
      const originalFetch = window.fetch;
      window.fetch = (url, ...args) => {
        if (String(url).includes('/api/track/900/audio')) scratchFetches++;
        return originalFetch(url,...args);
      };
      const durations = [];
      for(let i=0;i<5;i++) {
        const start = performance.now(); openFullPlayer();
        document.getElementById('player-full').getBoundingClientRect();
        durations.push(performance.now()-start); closeFullPlayer();
      }
      const el = document.getElementById('pftitle');
      let hiddenTitleWrites = 0;
      const observer = new MutationObserver(records => {hiddenTitleWrites += records.length;});
      observer.observe(el, {childList:true});
      paintPfTitle('Hidden title');
      await delay(350);
      observer.disconnect();
      return {boostedDb,bypassDb,draggedDb,volumeDifference,masterDifference,silenceLevel,contrast,ceiling,scratchFetches,hiddenTitleWrites,
        maxOpenLayoutMs:Math.max(...durations)};
    });
    console.log(JSON.stringify({baseline,...result},null,2));
    const checks = [
      [Math.abs(result.boostedDb-6)<0.2, 'EQ boosts the actual filter response'],
      [Math.abs(result.bypassDb)<0.2, 'Bypass restores a flat response'],
      [result.draggedDb < -11.5, 'Slider input changes audio before release'],
      [result.volumeDifference<0.015, 'Spectrum shape is independent of listening volume'],
      [result.masterDifference<0.015, 'Different song loudness retains the same spectral shape'],
      [result.silenceLevel<0.001, 'Silence settles to the resting line'],
      [result.contrast>0.15 && result.ceiling<0.95, 'Hot masters retain contrast and headroom'],
      [result.scratchFetches===0, 'Opening fullscreen does not fetch a scratch copy'],
      [result.hiddenTitleWrites<=2, 'Hidden title stops requesting animation frames']
    ];
    for(const [ok,label] of checks) console.log(`${ok?'PASS':'FAIL'} ${label}`);
    assert(checks.every(([ok])=>ok), 'Audio/fullscreen regressions');
  } finally {await browser.close(); await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
