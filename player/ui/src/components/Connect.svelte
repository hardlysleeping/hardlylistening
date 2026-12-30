<script lang="ts">
  /* The connect screen, ported from `player/shell/connect.html`.
   *
   * Same card, same fields, same words. The layout is `player/shell/connect.css`, moved into this
   * component's own scoped block: that file styled `p`, `h1`, `label` and `body` by element, which
   * the browser loads unlayered, so importing it here overrode the app's layered component rules
   * on every other screen — a queue row's padding changed because the sign-in page had an opinion
   * about paragraphs. Scoped, it cannot escape.
   *
   * The difference behind it: this talks to the typed client instead of a stub `fetch`, and the
   * answer it reports is the client's error, which already names codes 30/40/50 in a sentence a
   * person can act on.
   */
  import type { Session } from "../lib/app/session.svelte";
  import { APP_VERSION } from "../lib/app/version";

  interface Props {
    session: Session;
    /** True when the native build has an on-device library to open without an account. */
    localAvailable?: boolean;
    onstandalone?: () => void;
  }

  let { session, localAvailable = false, onstandalone }: Props = $props();

  function openStandalone(): void {
    onstandalone?.();
    session.enterStandalone();
  }

  /* A record outlives a sign-out: the address, the username and the keychain's secret are still
     there, so the screen offers them back rather than asking a person to retype their server.
     The form is prefilled from the newest one for the same reason — after a sign-out the only
     thing missing is usually the password. Read once, not per render: this is a starting value. */
  const saved = $derived(session.records);

  let server = $state("");
  let username = $state("");
  let password = $state("");
  let primed = false;

  $effect(() => {
    if (primed) return;
    primed = true;
    const records = session.records;
    const newest = records.length ? records[records.length - 1] : undefined;
    if (!newest) return;
    if (!server) server = newest.server;
    if (!username) username = newest.username;
  });

  /* A saved server can be wrong: a typo that pinged, a host that moved, a machine that is gone.
     A list that only grows keeps the wrong one for good and it fails on every tap, so a row can
     be forgotten. It asks first, the way the sign-out chip does, because it takes the keychain
     entry with it: the first tap turns the ✕ into "Forget?", the second removes the record and
     its secret, and ignoring it puts the ✕ back. */
  let forgetPending = $state<string | null>(null);
  let forgetTimer: ReturnType<typeof setTimeout> | null = null;

  function forgetTap(id: string): void {
    if (forgetPending !== id) {
      forgetPending = id;
      if (forgetTimer) clearTimeout(forgetTimer);
      forgetTimer = setTimeout(() => (forgetPending = null), 5000);
      return;
    }
    if (forgetTimer) clearTimeout(forgetTimer);
    forgetTimer = null;
    forgetPending = null;
    void session.forget(id);
  }

  function forgetKey(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !forgetPending) return;
    event.preventDefault();
    if (forgetTimer) clearTimeout(forgetTimer);
    forgetTimer = null;
    forgetPending = null;
  }

  const busy = $derived(session.status === "connecting");
  const message = $derived(session.error ?? "");
  const kind = $derived(session.error ? "err" : "");

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    await session.connect({ server, username, password });
  }
</script>

<div class="connect-screen">
<main class="connect-card">
  <div class="brand">Hardly<span>Listening</span></div>
  <h1>Connect your server</h1>
  <p>This player asks a Subsonic or OpenSubsonic server for your music. Your library stays
    on that server: nothing is downloaded here, and no second catalogue is kept.</p>

  {#if saved.length}
    <div class="saved">
      <p class="saved-title">Saved servers</p>
      {#each saved as account (account.id)}
        <div class="saved-row">
          <button
            type="button"
            class="saved-open"
            disabled={busy}
            onclick={() => void session.activate(account.id)}>
            <span class="saved-name">{account.label}</span>
            <span class="saved-server">{account.server}</span>
          </button>
          <button
            type="button"
            class="saved-forget"
            class:confirming={forgetPending === account.id}
            disabled={busy}
            title={forgetPending === account.id
              ? "Tap again to forget this server"
              : "Forget this server"}
            aria-label={forgetPending === account.id
              ? `Forget ${account.label} and its saved password`
              : `Forget saved server ${account.label}`}
            onkeydown={forgetKey}
            onclick={() => forgetTap(account.id)}>
            {forgetPending === account.id ? "Forget?" : "×"}
          </button>
        </div>
      {/each}
    </div>
    <p class="saved-or">Or connect another</p>
  {/if}

  <form id="connect-form" novalidate onsubmit={submit}>
    <label for="server">Server address</label>
    <input id="server" name="server" type="text" inputmode="url" autocomplete="url"
      spellcheck="false" autocapitalize="off" autocorrect="off" enterkeyhint="next"
      placeholder="https://music.example.com" required bind:value={server}>

    <label for="username">Username</label>
    <input id="username" name="username" type="text" autocomplete="username"
      spellcheck="false" autocapitalize="off" autocorrect="off" enterkeyhint="next" required
      bind:value={username}>

    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password"
      enterkeyhint="go" required bind:value={password}>

    <button type="submit" id="connect-go" class="primary" disabled={busy}>
      {busy ? "Connecting…" : "Connect"}
    </button>
  </form>

  <div id="connect-msg" class="msg {kind}" role="status" aria-live="polite">{message}</div>

  {#if localAvailable}
    <div class="local-entry">
      <button type="button" id="connect-local" class="local-open" disabled={busy} onclick={openStandalone}>
        On this device
      </button>
      <p class="local-copy">Listen to files on this device without connecting a server.</p>
    </div>
  {/if}

  <p class="fine">The server address and username are kept as a plain record.
    {#if session.vaultMode === "keychain"}
      The password goes to the system keychain, and only there.
    {:else if session.vaultMode === "file"}
      This build has no keychain it can reach, so the password is kept in this app's own folder
      on this device, readable only by this app.
    {:else}
      This machine has no keychain this build can reach, so the password is kept in memory for
      this session only — it is never written to disk.
    {/if}</p>

  <p class="fine build" id="connect-build">Version {APP_VERSION}</p>
</main>
</div>

<style>
  /* The sign-in page has no bottom navigation or player bar, so the host's body padding
     would leave a strip of the page-art glow showing under the screen. */
  :global(body:has(.connect-screen)) {
    padding-bottom: 0;
  }

  /* The page frame the host's `connect.html` gets from its own `body`. */
  .connect-screen {
    min-height: 100dvh;
    background: var(--bg);
    color: var(--text);
    font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    display: grid;
    place-items: center;
    padding: calc(env(safe-area-inset-top, 0px) + 24px) 18px calc(env(safe-area-inset-bottom, 0px) + 28px);
    touch-action: manipulation;
  }

  .connect-card {
    width: 100%;
    max-width: 390px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 20px;
    padding: 26px 22px 22px;
    box-shadow: 0 24px 60px -36px rgba(0, 0, 0, 0.75);
  }

  .brand {
    font-size: 23px;
    font-weight: 750;
    letter-spacing: -0.02em;
    line-height: 1.2;
  }

  /* Quiet, but always present: the first question about a failed sign-in is which build it is. */
  .build {
    margin: 10px 0 0;
    padding: 0;
    border: 0;
    font-size: 11px;
    color: var(--dim);
    text-align: right;
    opacity: 0.8;
  }

  .brand span {
    color: var(--accent);
  }

  main h1 {
    font-size: 20px;
    font-weight: 650;
    letter-spacing: -0.01em;
    line-height: 1.25;
    margin: 18px 0 8px;
  }

  main p {
    margin: 0 0 18px;
    color: var(--dim);
    font-size: 13.5px;
    line-height: 1.55;
  }

  label {
    display: block;
    font-size: 12px;
    font-weight: 650;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--dim);
    margin: 14px 0 7px;
  }

  #connect-form input {
    display: block;
    background: var(--panel2);
    border: 1px solid var(--line);
    color: var(--text);
    border-radius: 12px;
    padding: 0 14px;
    font: inherit;
    font-size: 16px;
    width: 100%;
    min-height: 48px;
    outline: none;
    -webkit-user-select: text;
    user-select: text;
    transition: border-color 0.15s ease, background-color 0.15s ease;
  }

  #connect-form input::placeholder {
    color: var(--dim);
    opacity: 0.75;
  }

  #connect-form input:focus {
    border-color: var(--accent);
    background: var(--bg);
  }

  #connect-form button[type="submit"] {
    width: 100%;
    min-height: 48px;
    margin-top: 20px;
    padding: 0 16px;
    border: 0;
    border-radius: 12px;
    background: var(--accent);
    color: #08231a;
    font: inherit;
    font-size: 15px;
    font-weight: 700;
    letter-spacing: -0.005em;
    transition: filter 0.15s ease, transform 0.12s ease;
  }

  #connect-form button[type="submit"]:not(:disabled):hover {
    filter: brightness(1.05);
  }

  #connect-form button[type="submit"]:not(:disabled):active {
    transform: scale(0.985);
  }

  #connect-form button[type="submit"]:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .msg {
    margin-top: 12px;
    font-size: 13px;
    line-height: 1.45;
    min-height: 1em;
  }

  .msg.err {
    color: var(--err);
  }

  .msg.ok {
    color: var(--ok);
  }

  /* The saved servers are a list of buttons, not a menu: one tap is the whole interaction, and
     each row says both what it is called and where it points. */
  .saved {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 6px 0 0;
  }

  .saved-title {
    margin: 0 0 2px;
    font-size: 12px;
    font-weight: 650;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--dim);
  }

  .saved-row {
    display: flex;
    align-items: stretch;
    gap: 8px;
    width: 100%;
  }

  .saved-open {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
    min-height: 52px;
    padding: 10px 14px;
    text-align: left;
    background: var(--panel2);
    border: 1px solid var(--line);
    border-radius: 12px;
    color: var(--text);
    font: inherit;
    cursor: pointer;
  }

  /* Same base rule as above, one screen over: a button does not wrap its text, and a server
     address is long by nature. The label and the address wrap inside their own row instead of
     running under the ×. */
  .saved-open {
    white-space: normal;
  }

  .saved-open:hover:not(:disabled) {
    border-color: var(--accent);
  }

  .saved-open:disabled {
    opacity: 0.6;
    cursor: default;
  }

  /* A fixed width on purpose: it is a thumb target on the screen a phone opens on, and it holds
     "Forget?" without the row reflowing under the finger that is about to press it again. */
  .saved-forget {
    flex: 0 0 74px;
    width: 74px;
    padding: 0 6px;
    background: var(--panel2);
    border: 1px solid var(--line);
    border-radius: 12px;
    color: var(--dim);
    font: inherit;
    font-size: 12px;
    white-space: nowrap;
    cursor: pointer;
  }

  .saved-forget:hover:not(:disabled) {
    color: var(--text);
  }

  .saved-forget.confirming {
    color: var(--text);
    border-color: var(--accent);
  }

  .saved-forget:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .saved-name {
    font-size: 14px;
    font-weight: 600;
    /* An address has no spaces, so it has no break opportunity of its own: without this a long
       one sets the width of the whole card and the screen scrolls sideways. */
    overflow-wrap: anywhere;
  }

  .saved-server {
    font-size: 12px;
    color: var(--dim);
    overflow-wrap: anywhere;
  }

  .saved-or {
    margin: 16px 0 0;
    font-size: 12px;
    font-weight: 650;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--dim);
  }

  .local-entry {
    margin-top: 20px;
    padding-top: 18px;
    border-top: 1px solid var(--line);
  }

  .local-open {
    width: 100%;
    min-height: 46px;
    background: var(--panel2);
    border: 1px solid var(--line);
    border-radius: 12px;
    color: var(--text);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .local-open:hover:not(:disabled) {
    border-color: var(--accent);
    color: var(--accent);
  }

  .local-open:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .local-copy {
    margin: 8px 0 0;
    font-size: 12px;
    text-align: center;
  }

  .fine {
    margin: 18px 0 0;
    padding-top: 14px;
    border-top: 1px solid var(--line);
    color: var(--dim);
    font-size: 11.5px;
    line-height: 1.55;
  }

  .fine.build {
    margin: 10px 0 0;
    padding: 0;
    border: 0;
    text-align: right;
    opacity: 0.8;
  }

  @media (max-width: 760px) {
    .connect-screen {
      touch-action: pan-x pan-y;
    }
  }
</style>