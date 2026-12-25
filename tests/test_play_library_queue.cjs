// Clicking a song that is not already queued slides it in at the playhead: what has
// played stays history and everything still waiting keeps its order.
const fs = require('fs'), assert = require('assert'), vm = require('vm');
const html = fs.readFileSync('web/index.html', 'utf8');
const start = html.indexOf('function playFromLibrary(id, options){');
const end = html.indexOf('\n}\n', start) + 3;
const source = html.slice(start, end);

const row = id => ({ id, title: 'Song ' + id, artist_name: 'A', album: 'B', artwork: '', playable: true });

function fixture(queueIds, index, rows) {
  const libAll = rows || [1, 2, 3, 4].map(row);
  const libQueue = queueIds.map(id => libAll.find(t => t.id === id));
  const ctx = {
    libAll, currentRows: libAll, libQueue, libIndex: index, playingId: index < 0 ? null : libQueue[index]?.id ?? null,
    aheadAudio: new Map(), autoDj: false, plShuffle: false,
    playerAudio: { src: '', dataset: {}, removeAttribute() {}, load() {} },
    rememberPlayed() {}, commitPlaybackQueue() {}, transportRelease() {}, autoDjMatch() {}, autoDjBpm: () => null,
    reportListen() {}, paintPlayerCover() {}, paintPlTitle() {}, paintPlayerSub() {}, warmArtwork() {},
    transportPlay() {}, paintTransport() {}, paintPlayerSave() {}, saveNowState() {}, prefetchAhead() {},
    $: () => ({ classList: { add() {} } }),
    document: { body: { classList: { add() {}, contains: () => false } } },
  };
  vm.createContext(ctx);
  vm.runInContext(source, ctx);
  return { ctx, play: id => ctx.playFromLibrary(id) };
}

// Mid-queue: the interrupted song becomes next, history is untouched.
let { ctx, play } = fixture([1, 2, 3], 1);
play(4);
assert.deepEqual(ctx.libQueue.map(t => t.id), [1, 4, 2, 3], 'a new song must not rebuild the queue');
assert.equal(ctx.libIndex, 1, 'it takes the playhead so earlier songs stay history');
assert.equal(ctx.playingId, 4, 'the clicked song plays');

// After the last song: it appends, keeping the played history and index.
({ ctx, play } = fixture([1, 2, 3], 2));
play(4);
assert.deepEqual(ctx.libQueue.map(t => t.id), [1, 2, 4, 3], 'a song picked on the last track sits before it');

// A finished queue (index at the end): appended, history preserved.
({ ctx, play } = fixture([1, 2], 2));
play(4);
assert.deepEqual(ctx.libQueue.map(t => t.id), [1, 2, 4], 'inserting past the end appends');
assert.equal(ctx.libIndex, 2);

// Idle player starts a fresh queue with the song current.
({ ctx, play } = fixture([], -1));
play(4);
assert.deepEqual(ctx.libQueue.map(t => t.id), [4]);
assert.equal(ctx.libIndex, 0);

// A song already in the queue plays where it sits.
({ ctx, play } = fixture([1, 2, 3], 0));
play(2);
assert.deepEqual(ctx.libQueue.map(t => t.id), [1, 2, 3], 'an already queued song does not move');
assert.equal(ctx.libIndex, 1);

console.log('playFromLibrary preserves queue history and upcoming songs PASS');
