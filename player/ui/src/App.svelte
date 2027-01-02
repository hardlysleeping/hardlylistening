<script lang="ts">
  /* The player's entry point.
   *
   * Three states: sign in, browse, and the fullscreen player. Nothing else is on this page —
   * no repo tab, no acquisition, no download queue. The library is asked for one page of albums
   * and nothing more, which is the whole point of P1.
   */
  import { tick, untrack } from "svelte";
  import { PlayerStore } from "./lib/player/store.svelte";
  import { Session } from "./lib/app/session.svelte";
  import { Library } from "./lib/library/store.svelte";
  import { KeepStore } from "./lib/keep/store.svelte";
  import { WidgetStore } from "./lib/widgets/store.svelte";
  import { LocalLibraryStore, isLocalId } from "./lib/local/store.svelte";
  import { Appearance } from "./lib/app/appearance.svelte";
  import { PLAYER_MOTION } from "./lib/ui/player-transition";
  import { lockPlayerScroll } from "./lib/ui/fullscreen";
  import { APP_VERSION } from "./lib/app/version";
  import { seedPreviewDetail, seedPreviewLibrary } from "./lib/app/preview-library";
  import { nativeInvoke, EXTENSIONS, type Song } from "./lib/subsonic";
  import { nativeListen } from "./lib/player/native-engine";
  import { useNativeAudioIfPresent } from "./lib/player/select";
  import { artworkUri, NowPlaying } from "./lib/player/media";
  import { playerBg } from "./lib/player/neural-bg";
  import { loadAnalysis } from "./lib/player/envelope";
  import WhatsNew from "./components/WhatsNew.svelte";
  import { WHATS_NEW_KEY, versionNewer } from "./lib/app/whatsNew";
  import Connect from "./components/Connect.svelte";
  import Shell from "./components/Shell.svelte";
  import CompactPlayer from "./components/player/CompactPlayer.svelte";
  import CompactQueue from "./components/player/CompactQueue.svelte";
  import FullPlayer from "./components/FullPlayer.svelte";

  const params = new URLSearchParams(window.location.search);
  const native = nativeInvoke();
  const isIOSPhone = !!native &&
    (/iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
  const isNativePhone = isIOSPhone || (!!native && /Android/i.test(navigator.userAgent));
  if (isNativePhone) document.documentElement.dataset.nativePhone = "on";
  else delete document.documentElement.dataset.nativePhone;
  const preview = params.get("preview");
  const isPreview =
    preview === "compact" || preview === "fullscreen" || preview === "queue" || preview === "lyrics" ||
    preview === "library";

  const player = new PlayerStore();
  // Older Android builds exposed an app-level fader. A saved zero/mute would survive after
  // upgrading to the OS-controlled UI, so native phones start at unity without overwriting the
  // saved desktop preference.
  if (isNativePhone) player.useSystemVolume();
  // Built before the session: the session binds it, because the moment a client exists is the
  // only correct moment to bind it (and the moment it stops existing is the only correct moment
  // to let it go — see `Session.signOut`).
  const library = new Library();
  player.useLikeHandler((songId) => library.toggleStar("song", songId));
  player.useScrobbleHandler((songId) => library.noteScrobble(songId));
  const session = new Session(player, { library });
  /* What this device holds. Built here rather than inside the shell because the player needs it
     too: `useLocalSource` is what makes a kept song play with no network, and it is the same
     store the shell lists. In a browser there is no folder and no native command, so it stays
     detached and every song streams, exactly as before. */
  const keep = new KeepStore();
  library.useStarHandler((song) => { void keep.autoKeepSong(song); });
  /* Home-screen widget settings, per account on this device. It follows the same lifecycle as
     kept copies below: bound only on an iPhone build with a signed-in account. */
  const widgets = new WidgetStore();
  /* The on-device library is independent of any server account, so it is bound at app boot and
     stays bound on the Connect screen too. A browser preview has no native side and stays
     unavailable. */
  const local = new LocalLibraryStore();
  local.attach(native);
  let localChecked = $state(!native);
  if (native) {
    void local.open().finally(() => { localChecked = true; });
  }
  player.useLocalSource((id) => isLocalId(id) ? local.sourceFor(id) : keep.sourceFor(id));

  /* This device's look. Applied once here, then by the settings sheet when it changes. */
  const appearance = new Appearance();
  appearance.apply();
  $effect(() => {
    const theme = matchMedia("(prefers-color-scheme: dark)");
    const update = () => { if (appearance.theme === "system") appearance.apply(); };
    theme.addEventListener("change", update);
    return () => theme.removeEventListener("change", update);
  });

  // A phone gets the platform's player, so playback survives the lock screen; a browser and a
  // desktop build get the WebView's. Asked once, and the answer decides — see `select.ts`.
  const nativeEngineChoice = useNativeAudioIfPresent(player, nativeInvoke(), nativeListen());

  /* The other half of a lock screen: the tag it draws and the buttons it offers. Built from the
     store's own state, so the session is a picture of the player and never a second player —
     a press on a head unit takes the same path as a press on the docked bar. */
  const nowPlaying = new NowPlaying({
    source: () => ({
      track: player.track,
      playing: player.playing,
      position: player.position,
      duration: player.duration,
      artwork: artworkUri(player.origin, player.track?.artHash, player.cover),
    }),
    target: {
      play: () => {
        if (!player.playing) void player.toggle();
      },
      pause: () => {
        if (player.playing) void player.toggle();
      },
      next: () => void player.next(),
      previous: () => void player.previous(),
      seekTo: (fraction) => player.seekTo(fraction),
    },
  });

  // When the native engine takes over, Swift owns MPNowPlayingInfoCenter/MPRemoteCommandCenter.
  // The page's mediaSession must stop publishing or a suspended page would leave a competing tag.
  let nativeQueue = $state(false);
  void nativeEngineChoice.then((usingNative) => {
    nativeQueue = usingNative && Boolean(player.engine.ownsQueue);
    if (nativeQueue) nowPlaying.handOff();
  });

  $effect(() => {
    // A signed-out player has nothing to announce; leaving the last tag up would offer a song
    // from an account the phone is no longer holding.
    if (!player.track) nowPlaying.clear();
    else nowPlaying.publish();
  });

  // The shared compact and fullscreen surfaces paint the site's artwork wash.
  $effect(() => {
    const cover = player.cover;
    const root = document.documentElement.style;
    if (cover) root.setProperty("--player-art", `url(${JSON.stringify(cover)})`);
    else root.removeProperty("--player-art");
    return () => root.removeProperty("--player-art");
  });

  // The multi-colour glow (--glow-1/2/3) is published by the shared plasma controller
  // from the exact shader palette, so every surface follows the same sampled colours.

  // Every load milestone re-tags: WebKit drops the lock-screen tag when an element detaches its
  // resource, and a car head unit that latched the tag never asks again.
  $effect(() => {
    return player.useMilestoneHandler(() => nowPlaying.retag());
  });

  $effect(() => {
    const resume = (): void => {
      if (document.visibilityState !== "visible") return;
      player.recoverPlayback();
      nowPlaying.resume();
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
    };
  });

  // Coming back online is the reconnect point for writes saved while the server was unreachable.
  $effect(() => {
    const online = (): void => {
      if (library.ready) void library.flushPending();
    };
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  });

  let fullscreen = $state(preview === "fullscreen" || preview === "queue" || preview === "lyrics");
  let queueOpen = $state(preview === "queue");
  let compactQueueOpen = $state(false);
  let playerMoving = $state(false);
  const pageBackgroundActive = $derived(!fullscreen && !playerMoving);
  const pageBackgroundAnimate = $derived(!fullscreen && !playerMoving);

  $effect(() => {
    const onMotion = (event: Event) => { playerMoving = (event as CustomEvent<boolean>).detail; };
    const onVisibility = () => document.documentElement.toggleAttribute("data-document-hidden", document.hidden);
    document.addEventListener(PLAYER_MOTION, onMotion);
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();
    return () => {
      document.removeEventListener(PLAYER_MOTION, onMotion);
      document.removeEventListener("visibilitychange", onVisibility);
      document.documentElement.removeAttribute("data-document-hidden");
    };
  });

  // Decorative motion rests while playback is paused; only playback runs the ambient effects.
  $effect(() => {
    const root = document.documentElement;
    root.dataset.playing = player.playing ? "on" : "off";
    return () => { delete root.dataset.playing; };
  });

  // One decode per playing track powers both the compact wave envelope and the glitch
  // visualizer. It is bounded to tracks under 20 minutes, cancelled on pause/track change, and
  // uses the same normalized RMS bands the waveform already draws.
  let analysisKey = "";
  let analysisJob = 0;
  $effect(() => {
    const track = player.track;
    const playing = player.playing;
    const source = player.waveSource;
    const duration = player.duration;
    if (!track || !playing || duration > 1200) return;
    const key = `${track.id}:${source ?? (session.native ? "native" : "web")}`;
    if (analysisKey === key) return;
    const job = ++analysisJob;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      let url = source;
      if (!url && session.client) {
        try {
          const options = player.engine.streamOptions ?? (session.native ? { format: "mp3" } : {});
          url = (await session.client.source(track.id, options)).url;
        } catch { url = null; }
      }
      if (!url || controller.signal.aborted) return;
      const result = await loadAnalysis(url, controller.signal);
      if (!result || controller.signal.aborted || job !== analysisJob || player.track?.id !== track.id) return;
      analysisKey = key;
      player.envelope = result.envelope;
      player.analysis = result;
    }, 700);
    return () => { clearTimeout(timer); controller.abort(); };
  });

  // Optional: take the accent from the playing cover. Sampling is cached per cover URL, and a
  // cover that cannot be sampled (or no track at all) keeps the person's chosen accent.
  $effect(() => {
    if (!appearance.accentFromArt) {
      appearance.setArtAccent(null);
      return;
    }
    const cover = player.cover;
    if (!cover) {
      appearance.setArtAccent(null);
      return;
    }
    const api = playerBg();
    if (!api?.artworkPalette) {
      appearance.setArtAccent(null);
      return;
    }
    let cancelled = false;
    void api.artworkPalette(cover).then((palette) => {
      if (cancelled) return;
      appearance.setArtAccent(palette ? `#${palette.accent.map((value) => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, "0")).join("")}` : null);
    }).catch(() => {
      if (!cancelled) appearance.setArtAccent(null);
    });
    return () => { cancelled = true; };
  });

  function openFullPlayer(fromDrag = false): void {
    if (fullscreen) return;
    const surface = document.getElementById("player-full");
    if (!surface) return;
    compactQueueOpen = false;
    fullscreen = true;
    if (!fromDrag) {
      void tick().then(() => {
        if (!fullscreen || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        surface.animate([
          { opacity: 0, transform: "translateY(28px)" },
          { opacity: 1, transform: "translateY(0)" },
        ], { duration: 260, easing: "cubic-bezier(.2,.7,.3,1)" });
      });
    }
  }

  function closeCompactQueue(): void {
    compactQueueOpen = false;
  }

  function toggleCompactQueue(): void {
    if (fullscreen) return;
    if (compactQueueOpen) {
      compactQueueOpen = false;
      return;
    }
    compactQueueOpen = true;
  }

  const standaloneReady = $derived(session.standalone && local.available);
  const ready = $derived(session.status === "ready" || standaloneReady);
  let whatsNewOpen = $state(false);
  let whatsNewChecked = false;
  $effect(() => {
    if (isPreview || !ready || whatsNewChecked) return;
    whatsNewChecked = true;
    let seen: string | null = null;
    try { seen = localStorage.getItem(WHATS_NEW_KEY); } catch { /* private storage */ }
    if (versionNewer(APP_VERSION, seen)) whatsNewOpen = true;
  });
  function closeWhatsNew(): void {
    whatsNewOpen = false;
    try { localStorage.setItem(WHATS_NEW_KEY, APP_VERSION); } catch { /* private storage */ }
  }
  const canUpload = $derived(Boolean(session.server?.extensions.includes(EXTENSIONS.hardlyImport)));
  const who = $derived(session.standalone ? "You" : session.active?.name || session.active?.label || "You");
  const name = $derived(session.standalone ? "" : session.active?.name ?? "");
  const serverLabel = $derived(session.standalone ? "On this device" : session.active?.label ?? "Server");

  function leaveStandalone(): void {
    session.leaveStandalone();
    player.detach();
  }

  function enterStandalone(): void {
    if (!local.available) void local.open().finally(() => { localChecked = true; });
  }

  if (isPreview) {
    // The parity harness renders one surface at a time with the same fixture the visual baselines
    // were captured from. It is a preview, not a second app: it never opens a socket.
    player.track = {
      id: "42",
      title: "Baseline Track",
      artist: "Artist",
      album: "Album",
      duration: 0,
    } satisfies Song;
  }

  if (preview === "library") {
    // The wall needs a server to have answered; this is that answer, fixed. Seeded once here,
    // before the first render, so the shell never draws its empty state.
    seedPreviewLibrary(library);
    // `&detail=album-0` opens the page that would otherwise need a server to fetch.
    seedPreviewDetail(library, params.get("detail"), params.get("id"));
  }

  if (preview === "lyrics") {
    // The same words the host's own fixture answers with, so the two overlays can be put side
    // by side. Timed lines only: a plain file is one `<pre>` and has no line to follow.
    player.lyrics = {
      synced: true,
      line: [
        { start: 0, value: "First line of the song" },
        { start: 4, value: "Second line, a little longer" },
        { start: 8, value: "Third line of the song" },
        { start: 12, value: "Fourth line, and the last one" },
      ],
    };
    player.position = 0;
    player.lyricsOpen = true;
  }

  $effect(() => {
    const track = player.track;
    if (!track || !library.starredLoaded) return;
    player.liked = library.starredIds.has(track.id);
  });

  /* Kept copies belong to the account that is signed in: the folder's index is per device, but
     the songs in it are one server's ids, and a different server would read the wrong ones. So
     the store binds when an account becomes active and lets go when it stops being one. */
  $effect(() => {
    const client = session.client;
    const account = session.active;
    if (!client || !account || !session.native) return;
    const invoke = nativeInvoke();
    if (!invoke) return;
    keep.attach(invoke, account.id);
    return () => {
      keep.detach();
    };
  });

  /* A home-screen widget reads the signed-in account's choices. Bind them on an iPhone build while
     an account is active, and clear them from the widget when that account goes away. */
  $effect(() => {
    const client = session.client;
    const account = session.active;
    if (!isIOSPhone || !nativeQueue || !client || !account || !session.native) return;
    const invoke = nativeInvoke();
    if (!invoke) return;
    untrack(() => {
      widgets.attach(invoke, account.id);
    });
    return () => {
      untrack(() => widgets.detach());
    };
  });

  /* Covers follow the same rule as playback: a local file's artwork comes from the local cache,
     and every other id still goes through the connected server's cover cache. In standalone
     mode there is no server cache at all. */
  $effect(() => {
    const client = session.client;
    const standalone = session.standalone;
    if (!client && !standalone) return;
    if (!client) {
      player.useCoverSource((id) => id && isLocalId(id) ? local.coverFor(id) : Promise.resolve(null));
    } else {
      player.useCoverSource((id, size) => {
        if (id && isLocalId(id)) return local.coverFor(id);
        return library.rememberCover(id, size);
      });
    }
    return () => {
      player.useCoverSource(null);
    };
  });

  /* A remembered standalone launch runs the player without a server: the queue belongs to this
     device and restores from its own origin. */
  let standaloneAttached = false;
  $effect(() => {
    if (session.standalone && local.available) {
      if (standaloneAttached) return;
      standaloneAttached = true;
      player.attachStandalone();
    } else if (!session.standalone) {
      standaloneAttached = false;
    }
  });

  $effect(() => {
    if (fullscreen) return lockPlayerScroll();
  });

  let restored = false;
  $effect(() => {
    if (restored || preview) return;
    restored = true;
    void session.restore();
  });

  /* The queue and the lyrics are two readings of the same square: the queue slot is drawn over
     the disc, and the lyrics overlay is drawn inside the disc's column. Opening both left the
     queue's rows printing through the words — "A starred song Alex Ross" across the second
     line of the song — and the words' own tools row underneath the queue's header. One of them
     at a time is the only arrangement that can be read. */
  function openQueue(): void {
    if (!fullscreen) fullscreen = true;
    player.closeLyrics();
    queueOpen = true;
  }

  function closeQueue(): void {
    queueOpen = false;
  }

  /* The subtitle's links, from either surface. The host switches to the library tab and opens the
     screen; here the shell draws whichever detail the library holds, so opening it is enough. */
  function openArtist(id: string): void {
    void library.openArtist(id);
  }

  function openAlbum(id: string): void {
    void library.openAlbum(id);
  }

  function toggleLyrics(): void {
    if (!fullscreen) fullscreen = true;
    queueOpen = false;
    player.toggleLyrics();
  }

  /* Escape peels one layer at a time, as the host's single document listener does: the queue sheet
     first, then the fullscreen player. It lives here because this is the only place that holds
     both states. Two listeners sharing the key is a race decided by registration order — the
     player's listener is registered when the player opens and the queue's when the sheet opens,
     so pressing Escape after `#qgrip` opened both (queue's listener first) closed both in one
     press, while the same key after `#pfqueue` peeled one layer. One reader, one decision. */
  $effect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (compactQueueOpen) {
        compactQueueOpen = false;
        return;
      }
      if (queueOpen) {
        queueOpen = false;
        return;
      }
      if (!fullscreen) return;
      fullscreen = false;
      player.closeLyrics();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  });
</script>

{#if preview === "compact"}
  <CompactPlayer
    {player}
    background={appearance.compactBackground}
    glitch={appearance.glitchVisualizer}
    onqueue={() => {}}
    onopen={() => {}}
    hideVolume={isNativePhone}
    onlyrics={toggleLyrics}
    saveSlot={params.get("save") === "1"}
    {keep}
  />
{:else if preview === "fullscreen" || preview === "queue" || preview === "lyrics"}
  <div class="app-surface" inert={fullscreen}>
    <CompactPlayer
      {player}
      background={appearance.compactBackground}
    glitch={appearance.glitchVisualizer}
      backgroundActive={pageBackgroundActive}
      onqueue={toggleCompactQueue}
      onopen={openFullPlayer}
      queueOpen={compactQueueOpen}
      hideVolume={isNativePhone}
      onlyrics={toggleLyrics}
      saveSlot={params.get("save") === "1"}
      {keep}
    />
    {#if !fullscreen}
      <CompactQueue {player} open={compactQueueOpen} onclose={() => (compactQueueOpen = false)} />
    {/if}
  </div>
  <FullPlayer
    {player}
    open={fullscreen}
    background={appearance.fullscreenBackground}
    glitch={appearance.glitchVisualizer}
    backgroundActive={!playerMoving}
    onclose={() => {
      fullscreen = false;
      queueOpen = false;
      player.closeLyrics();
    }}
    {queueOpen}
    onqueue={() => (queueOpen ? closeQueue() : openQueue())}
    hideVolume={isNativePhone}
    onlyrics={toggleLyrics}
    {keep}
  />
{:else if preview === "library"}
  <Shell
    {library}
    {player}
    {keep}
    {widgets}
    {appearance}
    backgroundActive={true}
    backgroundAnimate={pageBackgroundAnimate}
    who="You"
    name=""
    released={`v${APP_VERSION}`}
    serverLabel="Preview"
    onsignout={() => {}}
    onrename={() => {}}
    onclosequeue={closeCompactQueue}
  />
  <CompactPlayer
    {player}
    background={appearance.compactBackground}
    glitch={appearance.glitchVisualizer}
    backgroundActive={pageBackgroundActive}
    onqueue={toggleCompactQueue}
    onopen={openFullPlayer}
    queueOpen={compactQueueOpen}
    hideVolume={isNativePhone}
    onlyrics={toggleLyrics}
    {keep}
  />
  {#if !fullscreen}
    <CompactQueue {player} open={compactQueueOpen} onclose={closeCompactQueue} />
  {/if}
{:else if (session.restoring || (session.standalone && !localChecked)) && !ready}
  <!-- A launch that is re-connecting the saved account is not a sign-in. The window shows the
       app it is about to be, so a phone never opens on a login wall it is about to leave; only a
       session that actually failed falls through to the form below. -->
  <div class="boot" role="status" aria-live="polite" aria-busy="true">
    <div class="boot-brand">Hardly<span>Listening</span></div>
    <p class="boot-note">Opening your library…</p>
  </div>
{:else if !ready}
  <Connect {session} localAvailable={local.available} onstandalone={enterStandalone} />
{:else}
  <!-- The dialog covers this surface, so it also takes the keyboard out of it: `inert` is what
       makes `aria-modal` true rather than decorative. `display: contents` keeps the wrapper from
       adding a box, so nothing about the layout moves. -->
  <div class="app-surface" inert={fullscreen}>
    <Shell
      {library}
      {player}
      {keep}
      {widgets}
      {local}
      {appearance}
      backgroundActive={true}
      backgroundAnimate={pageBackgroundAnimate}
      standalone={session.standalone}
      canUpload={canUpload}
      accountId={session.activeId ?? ""}
      menuServer={session.server?.extensions.includes(EXTENSIONS.hardlyMenus) ? session.client : null}
      {who}
      {name}
      released={`v${APP_VERSION}`}
      {serverLabel}
      offline={session.standalone ? false : session.offline}
      ononline={() => { session.offline = false; if (library.ready) void library.flushPending(); }}
      onconnect={leaveStandalone}
      onsignout={() => void session.signOut()}
      onrename={(name) => session.rename(name)}
      onclosequeue={closeCompactQueue}
    />
    <CompactPlayer
      {player}
      background={appearance.compactBackground}
    glitch={appearance.glitchVisualizer}
      backgroundActive={pageBackgroundActive}
      onqueue={toggleCompactQueue}
      onopen={openFullPlayer}
      queueOpen={compactQueueOpen}
      hideVolume={isNativePhone}
      onlyrics={toggleLyrics}
      {keep}
      onartist={openArtist}
      onalbum={openAlbum}
    />
    {#if !fullscreen}
      <CompactQueue {player} open={compactQueueOpen} onclose={closeCompactQueue} />
    {/if}
  </div>
  <FullPlayer
    {player}
    open={fullscreen}
    background={appearance.fullscreenBackground}
    glitch={appearance.glitchVisualizer}
    backgroundActive={!playerMoving}
    onclose={() => {
      fullscreen = false;
      queueOpen = false;
      player.closeLyrics();
    }}
    {queueOpen}
    onqueue={() => (queueOpen ? closeQueue() : openQueue())}
    hideVolume={isNativePhone}
    onlyrics={toggleLyrics}
    {keep}
    cueScope={session.standalone ? "local" : session.activeId ?? ""}
    onartist={openArtist}
    onalbum={openAlbum}
  />
{/if}

<WhatsNew open={whatsNewOpen} version={APP_VERSION} onclose={closeWhatsNew} />

<style>
  /* The boot screen: the same surface as the sign-in card, so a launch does not flash between
     two backgrounds, and the same wordmark, so it reads as this app opening rather than as a
     blank page. Nothing moves: the only thing on it is the fact that it is opening. */
  .boot {
    min-height: 100vh;
    background: var(--bg);
    color: var(--text);
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 8px;
    padding: 24px;
    padding-bottom: calc(24px + env(safe-area-inset-bottom, 0px));
    text-align: center;
  }

  .boot-brand {
    font-size: 19px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }

  .boot-brand span {
    color: var(--accent);
  }

  .boot-note {
    margin: 0;
    font-size: 13px;
    color: var(--dim);
  }

  /* The covered surface. `display: contents` is the point: the wrapper takes part in none of the
     page's boxes, so the shell and the docked bar keep the positions they had, while `inert`
     still applies to everything inside it. */
  .app-surface {
    display: contents;
  }
</style>
