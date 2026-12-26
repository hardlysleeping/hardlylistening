/* The “Social features” switch, remembered on this device.
 *
 * Social UI exists only when the connected HardlyListening server advertises it; this choice
 * lets a person hide votes, comments, pins and sharing on a capable server without changing
 * their account. Stored beside the other device appearance choices, never in the account.
 */

export const SOCIAL_PREF_KEY = "hl.player.social.v1";

function load(): boolean {
  try {
    const raw = JSON.parse(localStorage.getItem(SOCIAL_PREF_KEY) ?? "null") as { enabled?: unknown } | null;
    return raw?.enabled !== false;
  } catch {
    return true;
  }
}

export class SocialPreferences {
  enabled = $state(true);

  constructor() {
    this.enabled = load();
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.save();
  }

  save(): void {
    try {
      localStorage.setItem(SOCIAL_PREF_KEY, JSON.stringify({ enabled: this.enabled }));
    } catch {
      /* a full or private store is not a reason to fail a social toggle */
    }
  }
}

export const socialPreferences = new SocialPreferences();
