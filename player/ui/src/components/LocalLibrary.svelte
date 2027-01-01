<script lang="ts">
  /* The on-device library: files in place, no server required.
   *
   * Every location, bookmark and file name lives in Rust; this view holds only the display rows
   * and asks the native commands to add, refresh, remove or upload. The copy is deliberately
   * explicit that removal forgets an entry and never touches the file itself.
   */
  import type { LocalLibraryStore } from "../lib/local/store.svelte";
  import type { LocalSourceInfo, LocalTrack } from "../lib/local/types";
  import type { PlayerStore } from "../lib/player/store.svelte";
  import {
    EMPTY_EXPLANATION,
    LOCAL_SEPARATE_NOTE,
    REMOVE_SOURCE_CONFIRM,
    REMOVE_TRACK_CONFIRM,
    statusNote,
  } from "../lib/local/copy";
  import Cover from "./Cover.svelte";

  interface Props {
    local: LocalLibraryStore;
    player: PlayerStore;
    connected?: boolean;
    canUpload?: boolean;
    accountId?: string;
  }

  let { local, player, connected = false, canUpload = false, accountId = "" }: Props = $props();

  let searchInput = $state("");
  let pendingTrack = $state<LocalTrack | null>(null);
  let pendingSource = $state<LocalSourceInfo | null>(null);
  let openMenu = $state<string | null>(null);

  const query = $derived(searchInput.trim().toLowerCase());
  const shown = $derived.by(() => {
    const tracks = local.tracks;
    if (!query) return tracks;
    return tracks.filter((track) =>
      [track.title, track.artist, track.album, track.albumArtist]
        .some((text) => text.toLowerCase().includes(query)),
    );
  });
  const playable = $derived(
    local.tracks.filter((track) => track.status === "ready" || track.status === "cloud"),
  );
  const uploadable = $derived(connected && canUpload && Boolean(accountId));

  function clock(ms: number): string {
    if (!ms || !Number.isFinite(ms)) return "";
    const total = Math.round(ms / 1000);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  function size(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
  }

  function songOf(track: LocalTrack) {
    return local.toSong(track);
  }

  function playTrack(track: LocalTrack): void {
    if (track.status === "missing" || track.status === "unreadable") return;
    if (player.track?.id === track.id && !player.error) {
      void player.toggle();
      return;
    }
    void player.playSong(songOf(track));
  }

  function playAll(): void {
    if (!playable.length) return;
    void player.playQueue(playable.map(songOf), 0);
  }

  async function upload(track: LocalTrack): Promise<void> {
    if (!uploadable) return;
    openMenu = null;
    await local.upload(accountId, track.id);
  }

  async function confirmRemoveTrack(): Promise<void> {
    const track = pendingTrack;
    pendingTrack = null;
    openMenu = null;
    if (track) await local.remove(track.id);
  }

  async function confirmRemoveSource(): Promise<void> {
    const source = pendingSource;
    pendingSource = null;
    if (source) await local.removeSource(source.id);
  }
</script>

<section class="local-library" aria-labelledby="local-title">
  <header class="local-header">
    <div class="local-heading">
      <h1 id="local-title">On this device</h1>
      <p class="local-summary">
        {local.tracks.length} song{local.tracks.length === 1 ? "" : "s"}
        {#if local.bytes > 0}<span> · {size(local.bytes)}</span>{/if}
      </p>
    </div>
  </header>
  <div class="local-actions">
    <button type="button" class="local-primary" disabled={local.loading} onclick={() => void local.addFiles()}>Add files…</button>
    <button type="button" disabled={local.loading} onclick={() => void local.addFolder()}>Add folder…</button>
    <button type="button" disabled={local.loading} onclick={() => void local.refresh()}>{local.loading ? "Refreshing…" : "Refresh"}</button>
    {#if playable.length}
      <button type="button" class="local-play-all" onclick={playAll}>Play all</button>
    {/if}
  </div>
  <p class="local-explainer">{LOCAL_SEPARATE_NOTE}</p>

  {#if player.error && player.track?.id.startsWith("ll:")}
    <p class="local-error" role="status">{player.error}</p>
  {/if}
  {#if local.error}
    <p class="local-error" role="status">{local.error}</p>
  {/if}

  {#if local.tracks.length > 0}
    <div class="local-search">
      <input
        type="search"
        placeholder="Search this device"
        aria-label="Search songs on this device"
        autocomplete="off"
        bind:value={searchInput}
      />
      {#if searchInput}<button type="button" aria-label="Clear search" onclick={() => (searchInput = "")}>×</button>{/if}
    </div>
  {/if}

  {#if !local.tracks.length}
    <div class="local-empty">
      <p>{EMPTY_EXPLANATION}</p>
    </div>
  {:else if !shown.length}
    <p class="local-empty-note">No songs on this device match that search.</p>
  {:else}
    <div class="local-list" role="list">
      {#each shown as track (track.id)}
        {@const note = statusNote(track)}
        {@const uploadState = local.uploads.get(track.id)}
        {@const uploadLine = local.uploadNote.get(track.id) ?? ""}
        <div class="local-row" class:unavailable={track.status === "missing" || track.status === "unreadable"} class:menu-open={openMenu === track.id} role="listitem">
          <button
            type="button"
            class="local-art"
            aria-label={`Play ${track.title}`}
            disabled={track.status === "missing" || track.status === "unreadable"}
            onclick={() => { openMenu = null; playTrack(track); }}
          >
            <Cover
              coverArt={track.hasCover ? track.id : undefined}
              label={track.title}
              size={48}
              resolve={(id) => local.coverFor(id)}
            />
          </button>
          <div class="local-meta">
            <b>{track.title || "Untitled"}</b>
            <span>{track.artist || "—"}{track.album ? ` · ${track.album}` : ""}</span>
            {#if note}<small class="local-note">{note}</small>{/if}
            {#if uploadLine}<small class="local-upload-line" role="status">{uploadLine}</small>{/if}
          </div>
          <span class="local-time">{clock(track.durationMs)}</span>
          <button
            type="button"
            class="local-more"
            aria-label={`More actions for ${track.title || "Untitled"}`}
            aria-expanded={openMenu === track.id}
            aria-controls={`local-menu-${track.id}`}
            onclick={() => (openMenu = openMenu === track.id ? null : track.id)}
          >⋯</button>
          <div class="local-menu-items" id={`local-menu-${track.id}`} hidden={openMenu !== track.id}>
            {#if uploadable}
              <button
                type="button"
                disabled={uploadState === "uploading"}
                onclick={() => void upload(track)}
              >{uploadState === "uploading" ? "Uploading…" : "Upload to server"}</button>
            {/if}
            <button type="button" class="destructive" onclick={() => ((pendingTrack = track), (openMenu = null))}>Remove from library</button>
          </div>
        </div>
      {/each}
    </div>
  {/if}

  {#if local.sources.length}
    <section class="local-sources" aria-labelledby="local-sources-title">
      <h2 id="local-sources-title">Sources</h2>
      <div class="local-source-list">
        {#each local.sources as source (source.id)}
          <div class="local-source-row">
            <div class="local-source-meta">
              <b>{source.label}</b>
              <span>{source.kind === "folder" ? "Folder" : "Files"} · {source.readyCount} of {source.trackCount} ready</span>
            </div>
            <button type="button" onclick={() => (pendingSource = source)}>Remove source</button>
          </div>
        {/each}
      </div>
    </section>
  {/if}

  {#if pendingTrack}
    <div class="local-confirm-backdrop" role="presentation" onclick={() => (pendingTrack = null)}></div>
    <div class="local-confirm" role="alertdialog" aria-modal="true" aria-labelledby="local-remove-title">
      <h2 id="local-remove-title">Remove from library?</h2>
      <p>{REMOVE_TRACK_CONFIRM}</p>
      <div class="local-confirm-actions">
        <button type="button" onclick={() => (pendingTrack = null)}>Cancel</button>
        <button type="button" class="destructive" onclick={() => void confirmRemoveTrack()}>Remove</button>
      </div>
    </div>
  {/if}

  {#if pendingSource}
    <div class="local-confirm-backdrop" role="presentation" onclick={() => (pendingSource = null)}></div>
    <div class="local-confirm" role="alertdialog" aria-modal="true" aria-labelledby="local-source-remove-title">
      <h2 id="local-source-remove-title">Remove source?</h2>
      <p>{REMOVE_SOURCE_CONFIRM}</p>
      <div class="local-confirm-actions">
        <button type="button" onclick={() => (pendingSource = null)}>Cancel</button>
        <button type="button" class="destructive" onclick={() => void confirmRemoveSource()}>Remove source</button>
      </div>
    </div>
  {/if}
</section>

<style>
  .local-library {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }

  .local-header {
    position: sticky;
    top: 0;
    z-index: 24;
    display: grid;
    gap: 10px;
    padding: calc(env(safe-area-inset-top, 0px) + 2px) 0 6px;
    background: var(--bg);
    box-shadow: 16px 0 var(--bg), -16px 0 var(--bg);
  }

  /* Keep this header aligned with Shell's shared library header, including art-background
     and top-docked-player behaviour. */
  :global(:root[data-bgart="on"]) .local-header {
    position: static;
    background: transparent;
    box-shadow: none;
  }
  :global(:root[data-playerpos="top"] body:has(#player.on)) .local-header {
    top: calc(118px + env(safe-area-inset-top, 0px));
  }

  .local-heading {
    display: flex;
    align-items: baseline;
    justify-content: flex-start;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
  }

  .local-heading h1 {
    margin: 0;
    min-width: 0;
    max-width: 100%;
    font-size: 32px;
    font-weight: 750;
    line-height: 1.12;
    letter-spacing: -1.1px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .local-summary {
    margin: 0;
    color: var(--dim);
    font-size: 13px;
    white-space: nowrap;
  }

  .local-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .local-actions button,
  .local-menu-items button,
  .local-source-row button,
  .local-confirm-actions button {
    min-height: 42px;
    padding: 0 14px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }

  .local-actions button:hover:not(:disabled),
  .local-menu-items button:hover:not(:disabled),
  .local-source-row button:hover:not(:disabled),
  .local-confirm-actions button:hover:not(:disabled) {
    border-color: var(--accent);
  }

  .local-actions button:disabled,
  .local-menu-items button:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .local-actions .local-primary {
    border-color: var(--accent);
    color: var(--accent-text, var(--accent));
  }

  .local-error {
    margin: 0;
    font-size: 13px;
    color: var(--err);
  }

  .local-search {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--panel);
  }

  .local-search:focus-within {
    border-color: var(--accent);
  }

  .local-search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    outline: 0;
    color: var(--text);
    font: inherit;
    font-size: 16px;
    padding: 10px 0;
    -webkit-appearance: none;
    appearance: none;
  }

  .local-search input::-webkit-search-cancel-button {
    display: none;
  }

  .local-search button {
    border: 0;
    background: none;
    color: var(--dim);
    font-size: 22px;
    min-width: 32px;
    min-height: 40px;
    cursor: pointer;
  }

  .local-empty {
    border: 1px solid var(--line);
    border-radius: 14px;
    background: var(--panel);
    padding: 18px;
  }

  .local-empty p,
  .local-empty-note {
    margin: 0;
    color: var(--dim);
    font-size: 14px;
    line-height: 1.5;
    max-width: 56ch;
  }

  .local-list {
    display: flex;
    flex-direction: column;
    min-width: 0;
    border-top: 1px solid var(--line);
  }

  .local-row {
    display: grid;
    grid-template-columns: 48px minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 12px;
    padding: 9px 0;
    border-bottom: 1px solid var(--line);
    min-width: 0;
  }

  .local-row.unavailable .local-art {
    opacity: 0.5;
  }

  .local-art {
    width: 48px;
    height: 48px;
    border: 0;
    padding: 0;
    border-radius: var(--card-radius, 8px);
    overflow: hidden;
    background: none;
    color: inherit;
    cursor: pointer;
  }

  .local-art:disabled {
    cursor: default;
  }

  .local-art :global(.acover) {
    font-size: 15px;
  }

  .local-meta {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .local-meta b,
  .local-meta span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .local-meta b {
    font-size: 14px;
    font-weight: 600;
  }

  .local-meta span {
    color: var(--dim);
    font-size: 12.5px;
  }

  .local-note {
    color: var(--err);
    font-size: 12px;
    overflow-wrap: anywhere;
  }

  .local-upload-line {
    color: var(--dim);
    font-size: 12px;
    overflow-wrap: anywhere;
  }

  .local-time {
    color: var(--dim);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .local-row.menu-open {
    row-gap: 10px;
  }

  .local-more {
    width: 36px;
    height: 36px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--dim);
    font-size: 20px;
    line-height: 1;
    cursor: pointer;
  }

  .local-more:hover,
  .local-more[aria-expanded="true"] {
    color: var(--text);
    background: var(--panel);
  }

  .local-menu-items {
    grid-column: 1 / -1;
    display: grid;
    gap: 4px;
    min-width: 0;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--panel);
  }

  .local-menu-items[hidden] {
    display: none;
  }

  .local-menu-items button {
    width: 100%;
    justify-content: flex-start;
    border-color: transparent;
    text-align: left;
    border-radius: 9px;
  }

  .local-menu-items .destructive,
  .local-confirm-actions .destructive {
    color: #ff9aab;
  }

  .local-sources {
    display: grid;
    gap: 8px;
    margin-top: 6px;
  }

  .local-sources h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 650;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--dim);
  }

  .local-source-list {
    display: grid;
    gap: 6px;
  }

  .local-source-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--panel);
  }

  .local-source-meta {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .local-source-meta b {
    font-size: 13.5px;
    overflow-wrap: anywhere;
  }

  .local-source-meta span {
    color: var(--dim);
    font-size: 12px;
  }

  .local-source-row button {
    flex: none;
    min-height: 36px;
    padding: 0 12px;
    font-size: 12px;
  }

  .local-confirm-backdrop {
    position: fixed;
    inset: 0;
    z-index: 100;
    background: #000a;
  }

  .local-confirm {
    position: fixed;
    z-index: 101;
    left: 50%;
    bottom: 0;
    transform: translateX(-50%);
    width: min(460px, 100vw);
    padding: 18px 16px calc(18px + env(safe-area-inset-bottom, 0px));
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 18px 18px 0 0;
    display: grid;
    gap: 10px;
    box-shadow: 0 -18px 50px #0009;
  }

  .local-confirm h2 {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
  }

  .local-confirm p {
    margin: 0;
    color: var(--dim);
    font-size: 13.5px;
    line-height: 1.5;
  }

  .local-confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }

  @media (max-width: 430px) {
    .local-heading {
      flex-direction: column;
      gap: 1px;
      align-items: flex-start;
    }
  }
  @media (max-width: 360px) {
    .local-heading h1 {
      font-size: 26px;
      letter-spacing: -0.8px;
    }
  }
  @media (max-width: 760px) {
    .local-row {
      grid-template-columns: 44px minmax(0, 1fr) auto auto;
      gap: 10px;
    }

    .local-art {
      width: 44px;
      height: 44px;
    }
  }
</style>
