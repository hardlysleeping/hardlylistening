/* The player's glyphs, copied from `web/index.html`'s `SVG` map byte for byte.
 *
 * They are strings rather than components on purpose: the existing stylesheet sizes them by
 * their own `width`/`height` attributes and colours them with `currentColor`, so a string in
 * the same place produces the same pixels. Componentising them here would be a redesign in
 * disguise.
 */

export const SVG = {
  incognito: (label = "Incognito play", title = "") => incognitoIcon(label, title),
  play: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.53.85l10.5-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14Z"/></svg>`,
  pause: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>`,
  prev: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="2.6" height="14" rx="1"/><path d="M19 5.9v12.2a1 1 0 0 1-1.55.83l-8.4-6.1a1 1 0 0 1 0-1.66l8.4-6.1A1 1 0 0 1 19 5.9Z"/></svg>`,
  next: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><rect x="16.4" y="5" width="2.6" height="14" rx="1"/><path d="M5 5.9v12.2a1 1 0 0 0 1.55.83l8.4-6.1a1 1 0 0 0 0-1.66l-8.4-6.1A1 1 0 0 0 5 5.9Z"/></svg>`,
  toNext: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h9M4 12h9M4 18h6"/><path d="M16 12h6M19 9v6"/></svg>`,
  shuffle: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/></svg>`,
  repeat: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`,
  repeatOne: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/><path d="M12 10v4" stroke-width="2.4"/></svg>`,
  volume: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><path d="M4 9v6h3.5L13 19V5L7.5 9H4Z"/><path d="M16 8.5a5 5 0 0 1 0 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  volumeUp: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><path d="M4 9v6h3.5L13 19V5L7.5 9H4Z"/><path d="M15.6 9.4a4 4 0 0 1 0 5.2M18.2 7a7 7 0 0 1 0 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  mute: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><path d="M4 9v6h3.5L13 19V5L7.5 9H4Z"/><path d="m16 9 5 6M21 9l-5 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  chevronDown: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`,
  plus: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  /* Offline keeps: a download into the device, a completed download, and a retry after a
     failure. The player's keep button uses the same 16-20 px optical size as its neighbours. */
  download: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m6.5 9.5 5.5 5.5 5.5-5.5"/><path d="M3 16v4h18v-4"/></svg>`,
  downloaded: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="m8.2 12.3 2.6 2.6 5-5.1" fill="none" stroke="var(--bg, #0c0c11)" stroke-width="2"/></svg>`,
  retry: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.35-5.65"/><path d="M20 4.5v3.5h-3.5"/></svg>`,
  /* Like toggle: one clean outline heart; the button's `.on` state fills it with the accent. */
  heart: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`,
  /* Pad A's bookmark mark, the site's filled bookmark glyph. */
  bookmark: (s: number) =>
    `<svg data-icon="bookmark" width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6.2 3.8h11.6a1 1 0 0 1 1 1v15.6l-6.8-4.1-6.8 4.1V4.8a1 1 0 0 1 1-1Z"/></svg>`,
  /* Album and artist links in the song action menu. */
  album: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6"/></svg>`,
  artist: (s: number) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.6"/><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0"/></svg>`,
} as const;

/** The hat-and-glasses incognito glyph, matching `web/js/social-feed.js`'s helper. */
export function incognitoIcon(label = "Incognito play", title = ""): string {
  const name = escapeAttribute(label);
  const tip = title ? ` title="${escapeAttribute(title)}"` : "";
  return `<svg class="incognito-icon" role="img" aria-label="${name}"${tip} viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" focusable="false"><path d="M3 11h18"/><path d="M6 11l1.5-4h9L18 11"/><circle cx="7.5" cy="14.5" r="2.5"/><circle cx="16.5" cy="14.5" r="2.5"/><path d="M10 14.5h4"/></svg>`;
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}