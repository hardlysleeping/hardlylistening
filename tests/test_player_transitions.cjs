// Fullscreen must return to the same library position, including quick reopen and resize.
const http = require('http'), path = require('path'), fs = require('fs'), assert = require('assert');
const { chromium } = require('./_pw.cjs');
const root = path.join(__dirname, '../player/ui/dist');
const types = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml'};
const server = http.createServer((req,res)=>{
  const file = path.join(root, req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0]);
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200,{'content-type':types[path.extname(file)] || 'application/octet-stream'}).end(fs.readFileSync(file));
});
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const browser = await chromium.launch();
  try {
    for (const width of [390,1280]) {
      const page = await browser.newPage({viewport:{width,height:900}});
      await page.goto(`http://127.0.0.1:${server.address().port}/?preview=fullscreen`);
      await page.locator('#pfclose').click();
      await page.evaluate(()=>{
        const spacer = document.createElement('div'); spacer.style.height='4000px'; document.body.append(spacer);
        window.scrollTo(0,700);
      });
      await page.waitForTimeout(50);
      const metaFits = await page.evaluate(()=>{
        const bar = document.getElementById('player').getBoundingClientRect();
        const meta = document.getElementById('plmeta').getBoundingClientRect();
        return meta.right <= bar.right && meta.left >= bar.left;
      });
      assert(metaFits, 'compact title and its fullscreen button must stay within the bar');
      const before = await page.evaluate(()=>window.scrollY);
      assert(before>500,'fixture must actually scroll');
      for(let i=0;i<4;i++) {
        await page.evaluate(()=>document.getElementById('plartwrap').click());
        await page.waitForFunction(()=>document.body.classList.contains('fullplayer'));
        assert.equal(await page.locator('#player-full').evaluate(el=>getComputedStyle(el).display),'flex');
        if (i===1) await page.setViewportSize({width:width+30,height:850});
        await page.evaluate(()=>document.getElementById('pfclose').click());
        await page.waitForFunction(()=>!document.body.classList.contains('fullplayer'));
        assert.equal(await page.evaluate(()=>window.scrollY),before,'fullscreen close must restore library position');
      }
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.evaluate(()=>document.getElementById('plartwrap').click());
      await page.waitForFunction(()=>document.body.classList.contains('fullplayer'));
      assert.equal(await page.locator('#player-full').evaluate(el=>getComputedStyle(el).animationName),'none','reduced motion must disable entry animation');
      console.log(`PASS ${width}px: scroll restored through four opens, quick closes and resize; reduced motion respected`);
      await page.close();
    }
  } finally {await browser.close(); await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
