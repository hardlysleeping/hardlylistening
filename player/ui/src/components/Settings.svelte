<script lang="ts">
  /* Settings: this device's look, and the one destructive action.
   *
   * Sign-out lives here, at the bottom, behind a confirm — the header used to carry it as an icon
   * next to search, which is a mis-tap away from a re-login. Everything above it is appearance:
   * an accent, a density, and how round a cover is. All three are custom properties on `<html>`,
   * so the host's own stylesheet does the painting.
   */
  import type { Appearance, Accent, Density, Theme } from "../lib/app/appearance.svelte";
  import { ACCENTS } from "../lib/app/appearance.svelte";

  interface Props {
    appearance: Appearance;
    open: boolean;
    who: string;
    /** The saved name exactly, or empty — what the field edits. `who` carries the fallback. */
    name: string;
    serverLabel: string;
    released: string;
    onclose: () => void;
    onsignout: () => void;
    onrename: (name: string) => void;
  }

  let { appearance, open, who, name, serverLabel, released, onclose, onsignout, onrename }: Props = $props();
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
</script>

{#if open}
  <div class="sheet-backdrop" role="presentation" onclick={onclose}></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="settings-title">
    <header class="sheet-head">
      <h2 id="settings-title">Settings</h2>
      <button type="button" class="iconbtn small" aria-label="Close settings" onclick={onclose}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </header>

    <div class="sheet-body">
      <div class="signed-in">
        <div class="who">
          <b>{who}</b>
          <span>{serverLabel}</span>
        </div>
        <span class="ver">{released}</span>
      </div>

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
          A phone signs in as a device, so there is no name to read from the server. This is
          only what this app calls you, and it is not sent anywhere.
        </p>
      </div>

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
      </div>

      <h3>Theme</h3>
      <div class="seg themes" role="group" aria-label="Theme">
        {#each [["system", "System"], ["light", "Light"], ["dark", "Dark"], ["oled", "OLED black"]] as [id, label] (id)}
          <button type="button" class:on={appearance.theme === id} aria-pressed={appearance.theme === id} onclick={() => appearance.set({ theme: id as Theme })}>{label}</button>
        {/each}
      </div>
      <label class="row">
        <span>Art behind the page <b>{appearance.artBackground ? "On" : "Off"}</b></span>
        <input type="checkbox" checked={appearance.artBackground} aria-label="Art behind the page" onchange={(event) => appearance.set({ artBackground: event.currentTarget.checked })} />
      </label>
      <label class="row">
        <span>Glass panels <b>{appearance.glass ? "On" : "Off"}</b></span>
        <input type="checkbox" checked={appearance.glass} aria-label="Glass panels" onchange={(event) => appearance.set({ glass: event.currentTarget.checked })} />
      </label>

      <h3>Layout</h3>
      <div class="seg" role="group" aria-label="Density">
        <button type="button" class:on={appearance.density === "roomy"} aria-pressed={appearance.density === "roomy"} onclick={() => density("roomy")}>Roomy</button>
        <button type="button" class:on={appearance.density === "cozy"} aria-pressed={appearance.density === "cozy"} onclick={() => density("cozy")}>Cozy</button>
      </div>

      <label class="slider">
        <span>Cover corners <b>{appearance.coverRadius}px</b></span>
        <input type="range" min="0" max="22" step="1" value={appearance.coverRadius} aria-label="Cover corner radius" oninput={(event) => round(Number(event.currentTarget.value))} />
      </label>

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
    </div>
  </div>
{/if}

<style>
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
    max-height: min(86vh, 720px);
    overflow: auto;
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: 18px 18px 0 0;
    padding: 14px 16px calc(18px + env(safe-area-inset-bottom));
    display: grid;
    gap: 12px;
    box-shadow: 0 -18px 50px #0009;
  }

  .sheet-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .sheet-head h2 {
    margin: 0;
    font-size: 17px;
    letter-spacing: -0.01em;
  }

  .sheet-body {
    display: grid;
    gap: 12px;
  }

  .signed-in {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: var(--panel2);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 10px 12px;
  }

  .who {
    display: grid;
    min-width: 0;
  }

  /* 16px, not the sheet's inherited size: iOS zooms the whole page when a field under 16px takes
     focus, and a settings sheet that jumps to 1.4x and does not jump back is worse than a field
     one size too big. */
  .nametext {
    font-size: 16px;
  }

  .who b {
    font-size: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .who span,
  .ver {
    font-size: 11.5px;
    color: var(--dim);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  h3 {
    margin: 4px 0 0;
    font-size: 11px;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--dim);
  }

  .accents {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
  }

  .swatch {
    width: 38px;
    height: 38px;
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

  .slider,
  .row {
    display: grid;
    gap: 6px;
    font-size: 13px;
  }

  .row {
    grid-template-columns: 1fr auto;
    align-items: center;
  }

  .row input[type="checkbox"] {
    width: 22px;
    height: 22px;
    accent-color: var(--accent);
  }

  .themes {
    flex-wrap: wrap;
  }

  .slider b {
    color: var(--text);
    font-weight: 600;
  }

  .signout {
    justify-self: start;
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
    padding: 7px 16px;
    font-weight: 600;
    cursor: pointer;
  }

  @media (max-width: 700px) {
    .sheet {
      border-radius: 18px 18px 0 0;
    }
  }
</style>
