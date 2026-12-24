// Website Activity share cards: render, menu entry, opt-in feed, in-place reactions,
// thread + draft across polls, and the Share to Activity action. Offline, canned fetch.
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const source = fs.readFileSync('web/js/social-feed.js', 'utf8');
const indexHtml = fs.readFileSync('web/index.html', 'utf8');

// --- renderer slice (no DOM): escapes, pin countdown, reaction counts, thread box -----
const start = source.indexOf('function ago(ts)');
const end = source.indexOf('async function loadActivity()', start);
assert(start >= 0 && end > start, 'Feed renderer anchors exist');
const ctx = vm.createContext({
  esc: s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
  profileSymbol: () => '*',
});
vm.runInContext(source.slice(start, end), ctx);
const now = Date.now() / 1000;
const item = {
  kind: 'share', id: 7, ts: now - 120, pinned: true, pinned_until: now + 3 * 3600,
  member_id: 'u1', member: 'A <b>name</b>', member_icon: 'star',
  track: { id: 12, title: 'Song <test>', artist_name: 'Artist & Co' },
  summary: { score: 2, up: 3, down: 1, vote: 1, comments: 4 },
};
const card = ctx.actCard(item);
assert(card.includes('actshare'), 'share card has its own class');
assert(card.includes('actshare-thread') && card.includes('data-social="/api/social/share/7"'),
  'thread points at the share discussion endpoint');
assert(card.includes('Comments (4)'), 'comment count is on the thread control');
assert(card.includes('shared'), 'card states the sharing verb');
assert(card.includes('A &lt;b&gt;name&lt;/b&gt;') && !card.includes('A <b>name</b>'), 'member is escaped');
assert(card.includes('Song &lt;test&gt;') && card.includes('Artist &amp; Co'), 'track and artist are escaped');
assert(card.includes('Pinned at the top') && card.includes('3h left'), 'pinned label counts down');
assert(card.includes('actshare-score') && card.includes('>2<'), 'score is shown');
assert(/data-share-vote="1"[^>]*aria-pressed="true"/.test(card), 'own up vote is pressed');
assert(/data-share-vote="-1"[^>]*aria-pressed="false"/.test(card), 'down vote is not pressed');
assert(!/data-share-vote="0"[^>]*hidden/.test(card), 'clear is offered when a vote exists');
const unpinned = ctx.actCard({
  ...item, id: 8, pinned: false, pinned_until: now + 100, summary: { ...item.summary, vote: 0 },
});
assert(!unpinned.includes('Pinned at the top') && unpinned.includes('2m ago'), 'unpinned shows ago(ts)');
assert(/data-share-vote="0"[^>]*hidden/.test(unpinned), 'clear hidden with no vote');
const expired = ctx.actCard({ ...item, id: 9, pinned: true, pinned_until: now - 5 });
assert(!expired.includes('Pinned at the top') && expired.includes('2m ago'), 'expired pin reads as old');
// Legacy boost entries still render for old servers.
const legacy = ctx.actCard({ kind: 'boost', member_id: 'u1', member: 'A', ts: now,
  expires_at: now + 3600, track: { id: 1, title: 'Old', artist_name: 'Artist' } });
assert(legacy.includes('actboost') && legacy.includes('Pinned at the top'), 'legacy boost card remains');
console.log('Share Feed card render: escape, pin countdown, reactions, thread PASS');

// --- menu entry and source -----------------------------------------------------------------
assert(indexHtml.includes('entry("Share to Activity", () => shareTrack(id))'), 'menu entry is Share to Activity');
assert(!indexHtml.includes('Boost to top of Feed'), 'old Boost menu entry is gone');
assert(!indexHtml.includes('boostTrack('), 'old boost caller is gone');
assert(source.includes('async function shareTrack') && !source.includes('async function boostTrack'),
  'social-feed owns shareTrack, not boostTrack');
assert(source.includes('/api/activity?limit=80&shares=1'), 'feed opts into shares');
console.log('Share menu + opt-in feed source PASS');

// --- real DOM interaction ------------------------------------------------------------------
const { chromium } = require('./_pw.cjs');
const css = require('./_css.cjs');
const feedStart = indexHtml.indexOf('<section id="view-feed" hidden>');
const feedEnd = indexHtml.indexOf('<section id="view-library" hidden>');
const feed = indexHtml.slice(feedStart, feedEnd).replace(' id="view-feed" hidden', ' id="view-feed"');
const helpers = `
window.esc = s => String(s ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
window.$ = id => document.getElementById(String(id).replace(/^#/, ""));
window.profileSymbol = () => "";
window.openMember = () => {};
window.toasts = [];
window.showToast = msg => { window.toasts.push(String(msg)); };
window.apiCalls = [];
window.api = async (url, body) => {
  window.apiCalls.push({url, body});
  if (url === "/api/social/share/7/vote") {
    const value = body.value;
    return {score: value, up: 2, down: value === -1 ? 3 : 2, vote: value, comments: 4, voters: []};
  }
  if (url === "/api/share") return {ok: true, share: {id: 8}};
  return {};
};
window.activityRequests = [];
window.socialReads = [];
window.shareItem = ${JSON.stringify(item)};
window.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("/api/listening/incognito"))
    return {ok: true, status: 200, json: async () => ({incognito: false})};
  if (target.startsWith("/api/activity")) {
    window.activityRequests.push(target);
    return {ok: true, status: 200, json: async () => ({items: [window.shareItem]})};
  }
  if (target.startsWith("/api/social/share/7")) {
    window.socialReads.push(target);
    return {ok: true, status: 200, json: async () => ({
      comments: 4, score: 2, up: 3, down: 1, vote: 1, voters: [],
      items: [{id: 1, member_id: "u1", name: "Friend", icon: "music", body: "Nice",
        created_at: "now", likes: 0, liked: false, can_edit: true}],
      next_after: null,
    })};
  }
  return {ok: true, status: 200, json: async () => ({})};
};
`;
const inlineStart = indexHtml.indexOf('function socialControl(kind, id){');
const inlineEnd = indexHtml.indexOf('let lib = [];', inlineStart);
assert(inlineStart >= 0 && inlineEnd > inlineStart, 'socialLoad slice exists');
const inline = indexHtml.slice(inlineStart, inlineEnd);
const fixture = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>share ui</title>
${css.styleTag()}</head><body><main class="wrap">${feed}</main></body></html>`;

(async () => {
  const http = require('http');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8'}).end(fixture);
  });
  await new Promise(r => srv.listen(0, r));
  const browser = await chromium.launch({headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 900}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${srv.address().port}/`, {waitUntil: 'load'});
    await page.addScriptTag({content: `${helpers}\n${inline}\n${source}`});

    await page.evaluate(() => loadActivity());
    await page.waitForSelector('#activitylist .actshare');
    const first = await page.evaluate(() => ({
      requests: window.activityRequests,
      text: document.querySelector('#activitylist .actshare').innerText,
    }));
    assert.deepEqual(first.requests, ['/api/activity?limit=80&shares=1'], 'feed request opts into shares');
    assert(first.text.includes('Pinned at the top') && first.text.includes('Comments (4)'));
    assert(first.text.includes('Friend') || first.text.includes('A <b>name</b>'), 'member display is rendered');

    // Reaction buttons update in place and never refetch the feed.
    await page.locator('.actshare [data-share-vote="-1"]').click();
    await page.waitForFunction(() => document.querySelector('.actshare-score')?.textContent === '-1');
    let vote = await page.evaluate(() => ({calls: window.apiCalls, reads: window.activityRequests}));
    assert.deepEqual(vote.calls[vote.calls.length - 1], {url: '/api/social/share/7/vote', body: {value: -1}});
    assert.equal(vote.reads.length, 1, 'vote does not reload the feed');
    assert.equal(await page.locator('.actshare [data-share-vote="-1"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.actshare [data-share-vote="1"]').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('.actshare [data-share-vote="0"]').isHidden(), false, 'clear appears');
    await page.locator('.actshare [data-share-vote="0"]').click();
    await page.waitForFunction(() => document.querySelector('.actshare-score')?.textContent === '0');
    assert.equal(await page.locator('.actshare [data-share-vote="0"]').isHidden(), true, 'clear hides at 0');

    // Comments expand inline via socialLoad, with draft/thread state carried across a poll.
    await page.locator('.actshare-thread summary').click();
    await page.waitForFunction(() => document.querySelector('.actshare-thread textarea'));
    let thread = await page.evaluate(() => ({
      reads: window.socialReads,
      open: document.querySelector('.actshare-thread').open,
      text: document.querySelector('.actshare-thread').innerText,
    }));
    assert(thread.open, 'thread opens');
    assert(thread.reads.includes('/api/social/share/7'), 'thread reads the share discussion');
    assert(thread.text.includes('Nice'), 'comments render');
    await page.locator('.actshare-thread textarea').fill('half-written draft');
    await page.evaluate(() => loadActivity());
    await page.waitForFunction(() => {
      const box = document.querySelector('.actshare-thread');
      return box && box.open && box.querySelector('textarea')?.value === 'half-written draft'
        && box.innerText.includes('Nice');
    });
    const afterPoll = await page.evaluate(() => ({
      open: document.querySelector('.actshare-thread').open,
      value: document.querySelector('.actshare-thread textarea').value,
      requests: window.activityRequests.length,
    }));
    assert.equal(afterPoll.requests, 2, 'poll ran');
    assert(afterPoll.open && afterPoll.value === 'half-written draft', 'open thread and draft survive poll');

    // Share to Activity posts /api/share, reloads, and toasts the pin promise.
    await page.evaluate(() => shareTrack(9));
    const shared = await page.evaluate(() => ({calls: window.apiCalls, toasts: window.toasts,
      requests: window.activityRequests.length}));
    assert.deepEqual(shared.calls[shared.calls.length - 1], {url: '/api/share', body: {track_id: 9}});
    assert(shared.toasts.includes('Shared to Activity · pinned for 24 hours.'), 'toast text');
    assert.equal(shared.requests, 3, 'share reloads Activity');
    assert.deepEqual(errors, [], 'no page errors');
    await page.close();
    console.log('Website share interactions: feed opt-in, vote in place, thread/draft poll guard, share action PASS');
  } finally {
    await browser.close();
    srv.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
