<script lang="ts">
  /* Settings: a directory of focused pages.
   *
   * Every control that used to live in one long sheet is still here, unchanged, behind a row
   * that says what is inside. The root holds the account summary and the directory; sign-out
   * stays behind a confirm on the Account & connection page.
   */
  import { untrack } from "svelte";
  import { menuEditor, type EditorOptions } from "../../../../web/js/menu-order.js";
  import type { Appearance, Accent, Density, Theme, Glow, PlayerPosition } from "../lib/app/appearance.svelte";
  import { ACCENTS, PAGE_BACKGROUNDS, PLAYER_BACKGROUNDS } from "../lib/app/appearance.svelte";
  import { DITHER_PALETTES, DITHER_TYPES, type DitherPalette, type DitherType } from "../lib/app/ditherSettings.svelte";
  import type { KeepStore } from "../lib/keep/store.svelte";
  import { storageLocation, storageNote } from "../lib/keep/store.svelte";
  import type { WidgetStore } from "../lib/widgets/store.svelte";
  import { MAX_WIDGET_PINNED, MAX_WIDGET_PLAYLIST_SONGS, MAX_WIDGET_PLAYLISTS } from "../lib/widgets/store.svelte";
  import type { Library } from "../lib/library/store.svelte";
  import type { PlayerStore } from "../lib/player/store.svelte";
  import { EQ_LABELS } from "../lib/player/equalizer";
  import { socialPreferences } from "../lib/app/socialPrefs.svelte";
  import type { Playlist } from "../lib/subsonic";
  import StorageProgress from "./StorageProgress.svelte";

  const playerBackgroundFields = [
    ["compactBackground", "Compact player background"],
    ["fullscreenBackground", "Fullscreen player background"],
  ] as const;

  type SettingsPage = "root" | "playback" | "appearance" | "storage" | "social" | "menus" | "account" | "version";

  const PAGE_TITLES: Record<Exclude<SettingsPage, "root">, string> = {
    playback: "Playback & sound",
    appearance: "Appearance & layout",
    storage: "Storage & downloads",
    social: "Social & home screen",
    menus: "Menus",
    account: "Account & connection",
    version: "App version",
  };

  const THEME_NAMES: Record<Theme, string> = {
    system: "System",
    light: "Light",
    dark: "Dark",
    oled: "OLED black",
  };

  const POSITION_NAMES: Record<PlayerPosition, string> = {
    bottom: "Bottom",
    top: "Top",
    left: "Left",
    right: "Right",
  };

  interface Props {
    appearance: Appearance;
    open: boolean;
    inline?: boolean;
    /** Running without a server: appearance only, no account-bound sections. */
    standalone?: boolean;
    /** Initial page, used by tests and previews; opening Settings resets to the root. */
    page?: SettingsPage;
    who: string;
    /** The saved name exactly, or empty — what the field edits. `who` carries the fallback. */
    name: string;
    serverLabel: string;
    released: string;
    keep: KeepStore;
    /** Playback controls (equalizer) shown on the Playback & sound page. */
    player?: PlayerStore;
    /** Home-screen widget settings; absent on builds without the native widget command. */
    widgets?: WidgetStore;
    /** The playlists offered in the widget picker; optional so appearance-only tests still render. */
    library?: Library;
    menus?: EditorOptions;
    onclose: () => void;
    onsignout: () => void;
    onrename: (name: string) => void;
    /** Opens the experimental 3D sphere page (the player shell provides it). */
    onsphere?: () => void;
  }

  let { appearance, open, inline = false, standalone = false, page = "root", who, name, serverLabel, released, keep, player, widgets, library, menus, onclose, onsignout, onrename, onsphere }: Props = $props();

  let current = $state<SettingsPage>(untrack(() => page));
  /* Opening the sheet always starts at the directory; a page left open by a previous visit
     should not be where the next visit lands. */
  $effect(() => {
    if (open) current = standalone ? "root" : page;
  });

  let confirming = $state(false);
  /* The field commits on blur and on Enter, not per keystroke: a write to the account record on
     every character would put a dozen entries in the save's history for one name. */
  let draft = $state("");
  /* Seeded from the saved name each time the sheet opens, so a name typed and abandoned by
     closing the sheet is not left in the field the next time it is opened. */
  $effect(() => {
    if (open) draft = name;
  });

  function commitName(): void {
    if (draft.trim() === name.trim()) return;
    onrename(draft);
  }

  function choose(accent: Accent): void {
    appearance.set({ accent });
  }

  function density(next: Density): void {
    appearance.set({ density: next });
  }

  function round(value: number): void {
    appearance.set({ coverRadius: value });
  }

  function eqBand(index: number, value: number): void {
    if (!player) return;
    const gains = [...player.equalizer.gains];
    gains[index] = value;
    const enabled = value !== 0 ? true : player.equalizer.enabled;
    player.setEqualizer({ ...player.equalizer, enabled, gains });
  }

  function versionLabel(value: string): string {
    return value.startsWith("v") ? value : `v${value}`;
  }

  const appearanceSummary = $derived(
    `${THEME_NAMES[appearance.theme]} · ${appearance.density === "roomy" ? "Roomy" : "Cozy"} · ${POSITION_NAMES[appearance.playerPosition]}`,
  );
  const playbackSummary = $derived(
    !player ? "Equalizer" : player.equalizer.enabled ? "Equalizer on" : player.equalizer.loudness ? "Loudness on" : "Bypass",
  );
  const storageAvailable = $derived(keep.storage.canChoose || keep.rows.length > 0);
  const storageSummary = $derived(
    keep.rows.length
      ? `${keep.rows.length} ${keep.rows.length === 1 ? "download" : "downloads"} · ${storageLocation(keep.storage)}`
      : storageLocation(keep.storage),
  );
  const socialSupported = $derived(!standalone && library?.socialSupport() === "available");
  const hasSocialPage = $derived(!standalone && (socialSupported || Boolean(widgets?.ready)));
  const widgetSummary = $derived(
    !widgets?.ready
      ? "Social features"
      : widgets.content === "queue"
        ? "Queue widget"
        : widgets.content === "pinned"
          ? "Pinned songs widget"
          : "Playlists widget",
  );

  let widgetPickerFor = $state("");
  let widgetPlaylistsError = $state("");
  let widgetPlaylistBusy = $state<string | null>(null);

  /* Load the server's playlist names the first time the playlist choice is shown. The picker is
     not opened while Settings is merely showing appearance, so an ordinary settings visit makes
     no request. */
  $effect(() => {
    if (!open || standalone || !widgets || !widgets.ready) {
      widgetPickerFor = "";
      widgetPlaylistsError = "";
      widgetPlaylistBusy = null;
      return;
    }
    if (widgets.content !== "playlists" || !library) return;
    const key = widgets.accountId;
    if (widgetPickerFor === key) return;
    widgetPickerFor = key;
    void library.loadPlaylists();
  });

  const widgetAvailablePlaylists = $derived.by(() => {
    if (!library || !widgets) return [];
    const chosen = new Set(widgets.playlists.map((entry) => entry.id));
    return [...library.playlists]
      .filter((entry) => !chosen.has(entry.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  async function toggleWidgetPlaylist(playlist: Playlist): Promise<void> {
    if (!widgets || !library || widgetPlaylistBusy) return;
    widgetPlaylistsError = "";
    if (widgets.isPlaylistChosen(playlist.id)) {
      widgets.removePlaylist(playlist.id);
      return;
    }
    widgetPlaylistBusy = playlist.id;
    try {
      const preview = library.playlistPreview(playlist);
      const detail = preview?.entry !== undefined ? preview : await library.offlinePlaylist(playlist.id);
      if (widgets.ready) widgets.addPlaylist(detail);
    } catch (error) {
      widgetPlaylistsError = error instanceof Error ? error.message : "That playlist could not be opened.";
    } finally {
      widgetPlaylistBusy = null;
    }
  }
</script>

{#snippet identity()}
  <div class="signed-in">
    <div class="settings-identity">
      <b>{who}</b>
      <span>{serverLabel}</span>
    </div>
    <span class="ver">{versionLabel(released)}</span>
  </div>
{/snippet}

{#snippet appearanceControls()}
  <h3>Accent</h3>
  <div class="accents" role="radiogroup" aria-label="Accent colour">
    {#each ACCENTS as entry (entry.id)}
      <button
        type="button"
        class="swatch"
        class:on={appearance.accent === entry.id}
        role="radio"
        aria-checked={appearance.accent === entry.id}
        aria-label={entry.name}
        title={entry.name}
        style={`--sw:${entry.value}`}
        onclick={() => choose(entry.id)}
      >
        {#if appearance.accent === entry.id}
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
        {/if}
      </button>
    {/each}
    <label class="swatch custom-swatch" class:on={appearance.accent === "custom"} title="Custom accent colour" style={`--sw:${appearance.customAccent}`}>
      {#if appearance.accent === "custom"}
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>
      {:else}
        <span aria-hidden="true">+</span>
      {/if}
      <input type="color" value={appearance.customAccent} aria-label="Custom accent colour" oninput={(event) => appearance.set({ accent: "custom", customAccent: event.currentTarget.value })} />
    </label>
  </div>

  <label class="row">
    <span>Accent from album art</span>
    <input type="checkbox" role="switch" checked={appearance.accentFromArt} aria-label="Accent from album art" onchange={(event) => appearance.set({ accentFromArt: event.currentTarget.checked })} />
  </label>
  <p class="hint">Uses the playing cover's colour when it can be sampled; otherwise your chosen accent.</p>

  <h3>Theme</h3>
  <div class="seg themes" role="group" aria-label="Theme">
    {#each [["system", "System"], ["light", "Light"], ["dark", "Dark"], ["oled", "OLED black"]] as [id, label] (id)}
      <button type="button" class:on={appearance.theme === id} aria-pressed={appearance.theme === id} onclick={() => appearance.set({ theme: id as Theme })}>{label}</button>
    {/each}
  </div>
  <label class="row">
    <span>Art behind the page</span>
    <input type="checkbox" role="switch" checked={appearance.artBackground} aria-label="Art behind the page" onchange={(event) => appearance.set({ artBackground: event.currentTarget.checked })} />
  </label>
  <label class="row background-choice">
    <span>Page background</span>
    <select class="select" disabled={!appearance.artBackground} value={appearance.pageBackground} onchange={(event) => {
      const choice = PAGE_BACKGROUNDS.find(([id]) => id === event.currentTarget.value);
      if (choice) appearance.set({ pageBackground: choice[0] });
    }}>
      {#each PAGE_BACKGROUNDS as [id, label] (id)}
        <option value={id}>{label}</option>
      {/each}
    </select>
  </label>
  <p class="hint">Off uses the plain semi-transparent glass background.</p>
  {#each playerBackgroundFields as [field, label] (field)}
    <label class="row background-choice">
      <span>{label}</span>
      <select class="select" value={appearance[field]} onchange={(event) => {
        const choice = PLAYER_BACKGROUNDS.find(([id]) => id === event.currentTarget.value);
        if (choice) appearance.set({ [field]: choice[0] });
      }}>
        {#each PLAYER_BACKGROUNDS as [id, name] (id)}
          <option value={id}>{name}</option>
        {/each}
      </select>
    </label>
  {/each}
  <label class="row">
    <span>Chromatic glitch visualizer</span>
    <input type="checkbox" role="switch" checked={appearance.glitchVisualizer} aria-label="Chromatic glitch visualizer" onchange={(event) => appearance.set({ glitchVisualizer: event.currentTarget.checked })} />
  </label>
  <p class="hint">Breaks the playing artwork into glitching colour bands, stronger on louder, heavier and brighter passages. Off shows plain artwork.</p>

  <h3>Dither</h3>
  <label class="row">
    <span>Bayer dither</span>
    <input type="checkbox" role="switch" checked={appearance.dither} aria-label="Bayer dither" onchange={(event) => appearance.set({ dither: event.currentTarget.checked })} />
  </label>
  <p class="hint">Quantises player backgrounds and artwork to a small ordered-dither palette. Default is 2-bit · 64 colours with Bayer 4×4.</p>
  <label class="row background-choice">
    <span>Dither filter</span>
    <select class="select" disabled={!appearance.dither} value={appearance.ditherType} onchange={(event) => appearance.set({ ditherType: event.currentTarget.value as DitherType })}>
      {#each DITHER_TYPES as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
    </select>
  </label>
  <label class="row background-choice">
    <span>Dither palette</span>
    <select class="select" disabled={!appearance.dither} value={appearance.ditherPalette} onchange={(event) => appearance.set({ ditherPalette: event.currentTarget.value as DitherPalette })}>
      {#each DITHER_PALETTES as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
    </select>
  </label>
  <label class="row">
    <span>Dither player artwork</span>
    <input type="checkbox" role="switch" checked={appearance.ditherPlayerArt} disabled={!appearance.dither} aria-label="Dither player artwork" onchange={(event) => appearance.set({ ditherPlayerArt: event.currentTarget.checked })} />
  </label>
  <label class="row">
    <span>Dither all album artwork</span>
    <input type="checkbox" role="switch" checked={appearance.ditherAllArt} disabled={!appearance.dither} aria-label="Dither all album artwork" onchange={(event) => appearance.set({ ditherAllArt: event.currentTarget.checked })} />
  </label>

  <h3>Glow</h3>
  <div class="seg glow" role="group" aria-label="Glow">
    {#each [["accent", "Single colour"], ["art", "Artwork colours"], ["off", "Off"]] as [id, label] (id)}
      <button type="button" class:on={appearance.glow === id} aria-pressed={appearance.glow === id} onclick={() => appearance.set({ glow: id as Glow })}>{label}</button>
    {/each}
  </div>
  <p class="hint">Single colour tints the glow with your accent. Artwork colours samples the playing cover for a multi-colour TV-style backlight.</p>
  <label class="row">
    <span>Subtle artwork motion</span>
    <input type="checkbox" role="switch" checked={appearance.artMotion} aria-label="Subtle artwork motion" onchange={(event) => appearance.set({ artMotion: event.currentTarget.checked })} />
  </label>
  <label class="row">
    <span>Glass panels</span>
    <input type="checkbox" role="switch" checked={appearance.glass} aria-label="Glass panels" onchange={(event) => appearance.set({ glass: event.currentTarget.checked })} />
  </label>

  <h3>Layout</h3>
  <div class="seg" role="group" aria-label="Density">
    <button type="button" class:on={appearance.density === "roomy"} aria-pressed={appearance.density === "roomy"} onclick={() => density("roomy")}>Roomy</button>
    <button type="button" class:on={appearance.density === "cozy"} aria-pressed={appearance.density === "cozy"} onclick={() => density("cozy")}>Cozy</button>
  </div>

  <div class="seg" role="group" aria-label="Player position">
    {#each [["bottom", "Bottom"], ["top", "Top"], ["left", "Left"], ["right", "Right"]] as [id, label] (id)}
      <button type="button" class:on={appearance.playerPosition === id} aria-pressed={appearance.playerPosition === id} onclick={() => appearance.set({ playerPosition: id as PlayerPosition })}>{label}</button>
    {/each}
  </div>
  <p class="hint">Left and Right place the player beside the rows you’re browsing.</p>

  <label class="slider">
    <span>Cover corners <b>{appearance.coverRadius}px</b></span>
    <input type="range" min="0" max="22" step="1" value={appearance.coverRadius} aria-label="Cover corner radius" oninput={(event) => round(Number(event.currentTarget.value))} />
  </label>

  {#if onsphere}
    <h3>Experimental</h3>
    <button type="button" class="ghost sphere-open" onclick={onsphere}>3D sphere…</button>
    <p class="hint">A turning sphere of your artists, albums or songs as circular icons. Drag to spin it; tap one to bring it forward.</p>
  {/if}
{/snippet}

{#snippet downloadsPage()}
  {#if storageAvailable}
    <h3>Downloads</h3>
    {#if keep.storage.canChoose}
      <div class="downloads-storage">
        <b>{storageLocation(keep.storage)}</b>
        <span>{keep.storage.connected ? storageNote(keep.storage) : (keep.storage.reason || "Choose the folder again to reconnect.")}</span>
      </div>
      {#if keep.storageBusy}<StorageProgress {keep} />{/if}
      {#if keep.storage.mode === "app"}
        <p class="hint downloads-private">Songs kept inside the app use private storage managed by HardlyListening; they are not visible in Files. Choose a folder to save downloads in Files, iCloud Drive, or On My iPhone instead.</p>
      {/if}
      {#if keep.storage.mode === "app" && keep.rows.length}
        <p class="hint">Existing downloads will be moved into the chosen folder.</p>
      {/if}
      {#if keep.storage.mode === "folder" && keep.storage.connected}
        <p class="hint downloads-reconnect">Files stay in this folder. After reinstalling the app, choose this folder again to reconnect its kept songs; existing files are recognized from the folder.</p>
      {:else if keep.storage.mode === "folder"}
        <p class="hint downloads-reconnect">Kept files stay in the folder. Choose it again to reconnect; files already there are recognized as kept songs.</p>
      {:else}
        <p class="hint downloads-reconnect">If you delete the app, songs kept inside it go with it. Reinstalled? Choose the folder that holds your kept songs to reconnect them.</p>
      {/if}
      <p class="hint">Choose iCloud Drive or On My iPhone in the folder picker.</p>
      {#if keep.storageError}<p class="hint" role="alert">{keep.storageError}</p>{/if}
    {/if}
    <div class="downloads-actions">
      {#if keep.storage.canChoose}
        <button type="button" class="ghost downloads-choose" disabled={keep.storageBusy} onclick={() => void keep.chooseStorage()}>
          {keep.storage.mode === "folder" && keep.storage.connected ? "Change folder…" : "Choose folder…"}
        </button>
      {/if}
      {#if keep.rows.length}
        <button type="button" class="ghost downloads-remove" onclick={() => keep.requestDelete("all", [])}>Remove all</button>
      {/if}
    </div>
    {#if keep.ready}
      <h3>Starred songs</h3>
      <label class="row">
        <span>Keep new starred songs on this device</span>
        <input
          type="checkbox"
          role="switch"
          checked={keep.autoKeep}
          aria-label="Keep new starred songs on this device"
          onchange={(event) => keep.setAutoKeep(event.currentTarget.checked)}
        />
      </label>
      <p class="hint">Off by default. New songs you star are downloaded automatically while this is on; existing starred songs stay as they are. Turning it off never deletes downloaded songs.</p>
    {/if}
  {/if}
{/snippet}

{#if open}
  {#if !inline}<div class="sheet-backdrop" role="presentation" onclick={onclose}></div>{/if}
  <div class="sheet" class:inline role={inline ? "region" : "dialog"} aria-modal={inline ? undefined : true} aria-labelledby="settings-title">
    <header class="sheet-head">
      {#if current !== "root" && !standalone}
        <div class="sheet-head-title">
          <button type="button" class="iconbtn small settings-back" aria-label="Back to settings" onclick={() => (current = "root")}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="m11 18-6-6 6-6"/></svg>
          </button>
          <h2 id="settings-title">{PAGE_TITLES[current]}</h2>
        </div>
      {:else}
        <h2 id="settings-title">Settings</h2>
      {/if}
      <button type="button" class="iconbtn small" aria-label="Close settings" onclick={onclose}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </header>

    <div class="sheet-body">
      {#if standalone}
        {@render appearanceControls()}
      {:else if current === "root"}
        {@render identity()}

        <div class="settings-directory">
          <div class="settings-group">
            <p class="settings-group-title">Playback & appearance</p>
            <button type="button" class="settings-row" onclick={() => (current = "playback")}>
              <span class="settings-row-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 4v6.2m0 4.4V20M12 4v2.6m0 4.4V20M18 4v10.4m0 4.4V20"/><circle cx="6" cy="12.4" r="2.2"/><circle cx="12" cy="8.8" r="2.2"/><circle cx="18" cy="16.6" r="2.2"/></svg>
              </span>
              <span class="settings-row-copy">
                <span class="settings-row-title">Playback & sound</span>
                <span class="settings-row-summary">{playbackSummary}</span>
              </span>
              <span class="settings-row-chevron" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
              </span>
            </button>

            <button type="button" class="settings-row" onclick={() => (current = "appearance")}>
              <span class="settings-row-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><circle cx="9" cy="10" r="1.2" fill="currentColor"/><circle cx="14.5" cy="9" r="1.2" fill="currentColor"/><circle cx="15.5" cy="14" r="1.2" fill="currentColor"/><path d="M12 20.5c-1.4-1.6-4.8-2.5-6.6-5.2"/></svg>
              </span>
              <span class="settings-row-copy">
                <span class="settings-row-title">Appearance & layout</span>
                <span class="settings-row-summary">{appearanceSummary}</span>
              </span>
              <span class="settings-row-chevron" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
              </span>
            </button>

            {#if hasSocialPage}
              <button type="button" class="settings-row" onclick={() => (current = "social")}>
                <span class="settings-row-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M9.5 21v-6h5v6"/></svg>
                </span>
                <span class="settings-row-copy">
                  <span class="settings-row-title">Social & home screen</span>
                  <span class="settings-row-summary">{widgetSummary}</span>
                </span>
                <span class="settings-row-chevron" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
                </span>
              </button>
            {/if}

            {#if menus}
              <button type="button" class="settings-row" onclick={() => (current = "menus")}>
                <span class="settings-row-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
                </span>
                <span class="settings-row-copy">
                  <span class="settings-row-title">Menus</span>
                  <span class="settings-row-summary">Navigation order</span>
                </span>
                <span class="settings-row-chevron" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
                </span>
              </button>
            {/if}
          </div>

          <div class="settings-group">
            <p class="settings-group-title">Device & account</p>
            {#if storageAvailable}
              <button type="button" class="settings-row" onclick={() => (current = "storage")}>
                <span class="settings-row-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M4.5 20h15"/></svg>
                </span>
                <span class="settings-row-copy">
                  <span class="settings-row-title">Storage & downloads</span>
                  <span class="settings-row-summary">{storageSummary}</span>
                </span>
                <span class="settings-row-chevron" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
                </span>
              </button>
            {/if}

            <button type="button" class="settings-row" onclick={() => (current = "account")}>
              <span class="settings-row-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.5 3.4-5.2 7-5.2s6.2 1.7 7 5.2"/></svg>
              </span>
              <span class="settings-row-copy">
                <span class="settings-row-title">Account & connection</span>
                <span class="settings-row-summary">{serverLabel}</span>
              </span>
              <span class="settings-row-chevron" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
              </span>
            </button>

            <button type="button" class="settings-row" onclick={() => (current = "version")}>
              <span class="settings-row-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="7.8" r="1" fill="currentColor" stroke="none"/></svg>
              </span>
              <span class="settings-row-copy">
                <span class="settings-row-title">App version</span>
                <span class="settings-row-summary">{versionLabel(released)}</span>
              </span>
              <span class="settings-row-chevron" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
              </span>
            </button>
          </div>
        </div>
      {:else if current === "playback"}
        {#if player}
          <div class="eq-panel">
            <div class="eq-actions">
              <button type="button" class="eq-action" class:on={!player.equalizer.enabled} aria-pressed={!player.equalizer.enabled} onclick={() => player.setEqualizer({ ...player.equalizer, enabled: !player.equalizer.enabled })}>Bypass</button>
              <button type="button" class="eq-action" onclick={() => player.setEqualizer({ ...player.equalizer, gains: [0, 0, 0, 0, 0, 0], enabled: false, loudness: player.equalizer.loudness })}>Flat</button>
            </div>
            <div class="eq-bands">
              {#each EQ_LABELS as label, index (label)}
                {@const gain = player.equalizer.gains[index] ?? 0}
                <label class="eq-band">
                  <span>{label}</span>
                  <input type="range" min="-12" max="12" step="1" value={gain} aria-label={`${label} gain`} oninput={(event) => eqBand(index, Number(event.currentTarget.value))} />
                  <output>{gain > 0 ? "+" : ""}{gain}</output>
                </label>
              {/each}
            </div>
            <label class="row eq-loud">
              <span>Loudness — bass lift and softer highs, with a limiter so it cannot clip.</span>
              <input type="checkbox" role="switch" checked={player.equalizer.loudness} aria-label="Loudness" onchange={(event) => player.setEqualizer({ ...player.equalizer, loudness: event.currentTarget.checked })} />
            </label>
            <p class="eq-note">Boosting bands above 0 dB can push the mix into clipping. On iPhone an active equalizer keeps audio inside the page, so leaving it bypassed keeps playback alive when the screen locks.</p>
          </div>
        {:else}
          <p class="hint">The equalizer is not available on this build.</p>
        {/if}
      {:else if current === "appearance"}
        {@render appearanceControls()}
      {:else if current === "storage"}
        {@render downloadsPage()}
      {:else if current === "social"}
        {#if socialSupported}
          <h3>Social</h3>
          <label class="row">
            <span>Social features</span>
            <input type="checkbox" role="switch" checked={socialPreferences.enabled} aria-label="Social features" onchange={(event) => socialPreferences.setEnabled(event.currentTarget.checked)} />
          </label>
          <p class="hint">Votes, comments, pins and sharing from HardlyListening. When off, they stay hidden on this device.</p>
        {/if}

        {#if !standalone && widgets && widgets.ready}
          <h3>Home screen widget</h3>
          <div class="seg widget-content" role="group" aria-label="Widget content">
            <button type="button" class:on={widgets.content === "queue"} aria-pressed={widgets.content === "queue"} onclick={() => widgets.setContent("queue")}>Queue</button>
            <button type="button" class:on={widgets.content === "pinned"} aria-pressed={widgets.content === "pinned"} onclick={() => widgets.setContent("pinned")}>Pinned songs</button>
            <button type="button" class:on={widgets.content === "playlists"} aria-pressed={widgets.content === "playlists"} onclick={() => widgets.setContent("playlists")}>Playlists</button>
          </div>

          {#if widgets.content === "queue"}
            <p class="hint">Shows the current song, what is queued next, and playback buttons.</p>
          {:else if widgets.content === "pinned"}
            <p class="hint">Pin songs from a song's actions menu. The widget can pin up to {MAX_WIDGET_PINNED} songs.</p>
            {#if widgets.pinned.length}
              <ul class="widget-list" aria-label="Pinned songs">
                {#each widgets.pinned as song (song.id)}
                  <li>
                    <div class="widget-item">
                      <b>{song.title}</b>
                      <span>{song.artist || "Unknown artist"}</span>
                    </div>
                    <button type="button" class="ghost widget-remove" aria-label={`Remove ${song.title} from widget`} onclick={() => widgets?.unpin(song.id)}>Remove</button>
                  </li>
                {/each}
              </ul>
            {:else}
              <p class="hint">No songs pinned yet.</p>
            {/if}
          {:else}
            <p class="hint">Choose up to {MAX_WIDGET_PLAYLISTS} playlists. The widget shuffles them, up to {MAX_WIDGET_PLAYLIST_SONGS} songs each.</p>
            {#if widgets.playlists.length}
              <ul class="widget-list" aria-label="Widget playlists">
                {#each widgets.playlists as playlist (playlist.id)}
                  <li>
                    <div class="widget-item">
                      <b>{playlist.name}</b>
                      <span>{playlist.songs.length} {playlist.songs.length === 1 ? "song" : "songs"}</span>
                    </div>
                    <button type="button" class="ghost widget-remove" aria-label={`Remove ${playlist.name} from widget`} onclick={() => widgets?.removePlaylist(playlist.id)}>Remove</button>
                  </li>
                {/each}
              </ul>
            {/if}
            {#if library}
              {#if library.playlistsError && !library.playlists.length}
                <p class="hint" role="alert">{library.playlistsError}</p>
                <button type="button" class="ghost widget-retry" onclick={() => void library?.loadPlaylists(true)}>Try again</button>
              {:else if widgetAvailablePlaylists.length}
                <div class="widget-picker" role="group" aria-label="Add a playlist">
                  {#each widgetAvailablePlaylists as playlist (playlist.id)}
                    <button type="button" class="widget-playlist-choice" disabled={widgetPlaylistBusy !== null} aria-label={`Add ${playlist.name}`} onclick={() => void toggleWidgetPlaylist(playlist)}>
                      <span>{playlist.name}</span>
                      <small>{playlist.songCount ?? 0} {playlist.songCount === 1 ? "song" : "songs"}</small>
                    </button>
                  {/each}
                </div>
              {:else if library.loadingPlaylists}
                <p class="hint" role="status">Loading playlists…</p>
              {:else if !library.playlists.length}
                <p class="hint" role="status">No playlists on this server yet.</p>
              {:else}
                <p class="hint">Every playlist is already chosen.</p>
              {/if}
              {#if widgetPlaylistBusy}
                <p class="hint" role="status">Opening playlist…</p>
              {/if}
              {#if widgetPlaylistsError}
                <p class="hint" role="alert">{widgetPlaylistsError}</p>
              {/if}
            {:else}
              <p class="hint">Playlists are not available here.</p>
            {/if}
          {/if}
          {#if widgets.error}
            <p class="hint" role="alert">{widgets.error}</p>
          {/if}
        {/if}
        {#if !socialSupported && !(widgets && widgets.ready)}
          <p class="hint">These options are not available on this build.</p>
        {/if}
      {:else if current === "menus"}
        {#if menus}
          <details class="menu-settings">
            <summary>Menu order</summary>
            <div class="menu-editor" use:menuEditor={menus}></div>
          </details>
        {:else}
          <p class="hint">Menu order is not available on this build.</p>
        {/if}
      {:else if current === "account"}
        <h3>Profile</h3>
        {@render identity()}

        <!-- The host's own `.field` and `.hint`, so the sheet's input styling is the sheet's. -->
        <div class="field">
          <label for="setname">Your name on this device</label>
          <input
            type="text"
            id="setname"
            class="nametext"
            maxlength="40"
            autocorrect="off"
            autocapitalize="words"
            enterkeyhint="done"
            placeholder="Leave empty to show the server's name"
            bind:value={draft}
            onblur={commitName}
            onkeydown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitName();
              }
            }}
          />
          <p class="hint">
            Shown in this app on this device. This name is not sent to your server.
          </p>
        </div>

        <h3>Account</h3>
        {#if confirming}
          <div class="confirm">
            <p>Sign out of {serverLabel}? This device forgets the password; the server keeps your library.</p>
            <div class="confirm-actions">
              <button type="button" class="ghost" onclick={() => (confirming = false)}>Cancel</button>
              <button type="button" class="danger" onclick={onsignout}>Sign out</button>
            </div>
          </div>
        {:else}
          <button type="button" class="ghost signout" onclick={() => (confirming = true)}>Sign out…</button>
        {/if}
      {:else if current === "version"}
        <div class="version-card">
          <span class="version-name">HardlyListening Player</span>
          <b>{versionLabel(released)}</b>
          <p class="hint">The build this device is running. Updates arrive through the same release it was installed from.</p>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .menu-settings summary { padding: 12px 0; font-weight: 600; cursor: pointer; }

  .sheet-backdrop {
    position: fixed;
    inset: 0;
    background: #000a;
    z-index: 100;
  }

  .sheet {
    position: fixed;
    z-index: 101;
    left: 50%;
    transform: translateX(-50%);
    bottom: 0;
    width: min(560px, 100vw);
    max-height: min(88dvh, 760px);
    overflow: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: 18px 18px 0 0;
    padding: 12px 16px calc(20px + env(safe-area-inset-bottom, 0px));
    display: grid;
    gap: 12px;
    box-shadow: 0 -18px 50px #0009;
  }

  .sheet.inline {
    position: static;
    z-index: auto;
    transform: none;
    width: auto;
    max-height: none;
    overflow: visible;
    border: 0;
    border-radius: 0;
    background: var(--bg);
    padding: calc(env(safe-area-inset-top, 0px) + 2px) 0 0;
    box-shadow: none;
  }
  .sheet.inline .sheet-head { top: 0; margin: 0; padding: 0 0 10px; background: var(--bg); }
  /* The page owns the artwork. Scroll the title with its content so no
     opaque sticky rectangle or second blur pass breaks the continuous wash. */
  :global(:root[data-bgart="on"]) .sheet.inline,
  :global(:root[data-bgart="on"]) .sheet.inline .sheet-head {
    background: transparent;
  }
  :global(:root[data-bgart="on"]) .sheet.inline .sheet-head { position: static; }
  .sheet.inline .sheet-head h2 { font-size: 32px; letter-spacing: -1px; }
  .sheet-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 46px;
    position: sticky;
    top: -12px;
    z-index: 2;
    margin: -12px -4px 0;
    padding: 6px 4px;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }

  .sheet-head-title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .sheet-head h2 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.01em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Same 40 px round target as the library header's actions, so closing Settings is as
     easy to hit on a phone as opening it was. */
  .sheet-head .iconbtn {
    width: 40px;
    height: 40px;
    min-width: 40px;
    min-height: 40px;
    padding: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--panel2);
    border: 1px solid var(--line);
    color: var(--text);
  }
  .sheet-head .iconbtn:hover {
    background: var(--panel);
    color: var(--text);
  }
  .sheet-head .settings-back { flex: none; }

  .sheet-body {
    display: grid;
    gap: 14px;
  }

  .signed-in {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 58px;
    background: var(--panel2);
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: 10px 14px;
  }

  .settings-identity {
    display: grid;
    min-width: 0;
  }

  /* 16px, not the sheet's inherited size: iOS zooms the whole page when a field under 16px takes
     focus, and a settings sheet that jumps to 1.4x and does not jump back is worse than a field
     one size too big. */
  .nametext {
    font-size: 16px;
  }

  .settings-identity b {
    font-size: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .settings-identity span,
  .ver {
    font-size: 11.5px;
    color: var(--dim);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .settings-directory {
    display: grid;
    gap: 14px;
  }

  .settings-group {
    display: grid;
    gap: 7px;
  }

  .settings-group-title {
    margin: 4px 2px 0;
    padding: 0;
    border: 0;
    font-size: 11.5px;
    letter-spacing: 0.055em;
    text-transform: uppercase;
    font-weight: 650;
    color: var(--dim);
  }

  .settings-row {
    display: grid;
    grid-template-columns: 34px minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 60px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: var(--panel2);
    color: var(--text);
    text-align: left;
    cursor: pointer;
  }
  .settings-row:hover {
    border-color: color-mix(in srgb, var(--accent) 45%, var(--line));
  }

  .settings-row-icon {
    width: 34px;
    height: 34px;
    display: grid;
    place-items: center;
    border-radius: 10px;
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    color: var(--accent);
  }

  .settings-row-copy {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .settings-row-title {
    font-size: 14px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .settings-row-summary {
    font-size: 11.5px;
    color: var(--dim);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .settings-row-chevron {
    display: grid;
    place-items: center;
    color: var(--dim);
  }

  h3 {
    margin: 8px 0 -4px;
    padding-top: 14px;
    border-top: 1px solid var(--line);
    font-size: 13px;
    letter-spacing: -0.01em;
    font-weight: 650;
    color: var(--text);
  }

  .sheet-body > h3:first-child {
    margin-top: 0;
    padding-top: 0;
    border-top: 0;
  }

  .accents {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
  }

  .swatch {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    border: 2px solid var(--line);
    background: var(--sw);
    color: #08110d;
    display: grid;
    place-items: center;
    cursor: pointer;
  }

  .swatch.on {
    border-color: var(--text);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--sw) 40%, transparent);
  }

  .custom-swatch {
    position: relative;
    overflow: hidden;
    color: var(--accent-ink, #08110d);
    font-size: 24px;
    line-height: 1;
  }

  .custom-swatch input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
  }

  .eq-panel {
    display: grid;
    gap: 12px;
  }

  .eq-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .eq-action {
    min-height: 44px;
    border-radius: 12px;
  }

  .eq-action.on {
    border-color: var(--accent);
    color: var(--accent);
  }

  .eq-bands {
    display: grid;
    gap: 10px;
    padding: 12px 14px;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: var(--panel2);
  }

  .eq-band {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr) 36px;
    align-items: center;
    gap: 10px;
    font-size: 13px;
    font-weight: 550;
  }

  .eq-band input[type="range"] {
    width: 100%;
    min-width: 0;
    accent-color: var(--accent);
  }

  .eq-band output {
    text-align: right;
    font-size: 12px;
    color: var(--dim);
    font-variant-numeric: tabular-nums;
  }

  .eq-loud span {
    line-height: 1.35;
  }

  .eq-note {
    margin: 0;
    font-size: 12px;
    line-height: 1.45;
    color: var(--dim);
  }

  .version-card {
    display: grid;
    gap: 4px;
    padding: 14px;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: var(--panel2);
  }

  .version-card b {
    font-size: 24px;
    letter-spacing: -0.02em;
  }

  .version-card .hint {
    margin: 6px 0 0;
    line-height: 1.45;
  }

  .version-name {
    font-size: 12px;
    color: var(--dim);
  }

  .slider,
  .row {
    display: grid;
    gap: 6px;
    font-size: 13px;
  }

  .row {
    grid-template-columns: 1fr auto;
    align-items: center;
    min-height: 48px;
    padding: 4px 0;
  }

  .background-choice select {
    min-width: 0;
    max-width: 100%;
    min-height: 42px;
    padding: 6px 8px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--panel2);
    color: var(--text);
    font-size: 16px;
  }
  .background-choice select:disabled { opacity: .55; }
  @media (max-width: 360px) {
    .background-choice { grid-template-columns: 1fr; padding-block: 8px; }
  }

  .row input[type="checkbox"] {
    appearance: none;
    -webkit-appearance: none;
    width: 50px; height: 31px;
    border: 1px solid var(--line);
    border-radius: 999px;
    padding: 0;
    margin: 0;
    background: var(--panel2);
    position: relative;
    cursor: pointer;
  }
  .row input[type="checkbox"]::after {
    content: "";
    position: absolute;
    width: 25px;
    height: 25px;
    border-radius: 50%;
    top: 2px;
    left: 2px;
    background: #fff;
    box-shadow: 0 1px 4px #0003;
    transition: transform .16s ease;
  }
  .row input[type="checkbox"]:checked { background: var(--accent); border-color: var(--accent); }
  .row input[type="checkbox"]:checked::after { transform: translateX(19px); }
  @media (prefers-reduced-motion: reduce) { .row input[type="checkbox"]::after { transition: none; } }

  .themes,
  .glow {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .glow {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .themes button,
  .seg:not(.themes) button {
    min-height: 44px;
    border-radius: 12px;
  }

  .sheet :global(.field) {
    gap: 8px;
  }

  .sheet :global(.field label),
  .slider > span,
  .row > span {
    font-size: 14px;
    font-weight: 550;
  }

  .sheet :global(.field .hint) {
    margin: 0;
    line-height: 1.4;
  }

  .ver {
    flex: none;
  }

  .slider b {
    color: var(--text);
    font-weight: 600;
  }

  .signout {
    justify-self: start;
    min-height: 44px;
    padding-inline: 16px;
  }

  .downloads-storage {
    display: grid;
    gap: 2px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--panel2);
  }

  .downloads-storage b {
    font-size: 14px;
  }

  .downloads-storage span {
    font-size: 12.5px;
    color: var(--dim);
    line-height: 1.4;
  }

  .downloads-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .downloads-choose,
  .downloads-remove {
    min-height: 44px;
    padding-inline: 16px;
  }

  .widget-content button {
    min-height: 44px;
    border-radius: 12px;
  }

  .widget-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
  }

  .widget-list li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
    padding: 8px 10px 8px 12px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--panel2);
  }

  .widget-item {
    display: grid;
    min-width: 0;
    gap: 2px;
  }

  .widget-item b,
  .widget-item span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .widget-item b {
    font-size: 13px;
  }

  .widget-item span {
    font-size: 11.5px;
    color: var(--dim);
  }

  .widget-remove {
    min-height: 36px;
    padding: 5px 12px;
    font-size: 12px;
  }

  .widget-picker {
    display: grid;
    gap: 6px;
  }

  .widget-playlist-choice {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 44px;
    padding: 8px 12px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--panel2);
    color: var(--text);
    text-align: left;
    cursor: pointer;
  }

  .widget-playlist-choice span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
    font-weight: 550;
  }

  .widget-playlist-choice small {
    flex: none;
    color: var(--dim);
    font-size: 11.5px;
  }

  .widget-playlist-choice:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .widget-retry {
    justify-self: start;
    min-height: 44px;
    padding-inline: 16px;
  }

  .confirm {
    display: grid;
    gap: 8px;
    border: 1px solid color-mix(in srgb, #ff6f91 45%, var(--line));
    background: color-mix(in srgb, #ff6f91 10%, var(--panel2));
    border-radius: 12px;
    padding: 10px 12px;
  }

  .confirm p {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--text);
  }

  .confirm-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }

  .danger {
    border: 1px solid #ff6f91;
    background: #2a1118;
    color: #ffd7df;
    border-radius: 999px;
    min-height: 44px;
    padding: 7px 18px;
    font-weight: 600;
    cursor: pointer;
  }

  @media (max-width: 700px) {
    .sheet {
      border-radius: 18px 18px 0 0;
    }
  }

</style>
