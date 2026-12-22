/* The account-wide incognito switch, read from HardlyListening's `hardlyIncognito` extension.
 *
 * The server owns the value: the player reads it when Activity opens and writes it through the
 * device credential, never caching it as a source of truth.
 */

export type IncognitoSupport = "available" | "plain" | "outdated";

export interface IncognitoState {
  /** True only on a HardlyListening server that announces `hardlyIncognito`. */
  available: boolean;
  /** Why: an older HardlyListening server still shows the control disabled with a reason. */
  support: IncognitoSupport;
  enabled: boolean;
  busy: boolean;
  error: string;
}

export const INCOGNITO_REASONS = {
  plain: "Incognito is not available on this server.",
  outdated: "Update the HardlyListening server to use incognito listening.",
  offline: "Connect to the server to use incognito listening.",
  invalid: "The incognito setting returned an invalid response.",
  save: "Could not save incognito setting.",
} as const;

export const INCOGNITO_UPDATE_MESSAGE = INCOGNITO_REASONS.outdated;
export const INCOGNITO_INVALID_MESSAGE = INCOGNITO_REASONS.invalid;
export const INCOGNITO_SAVE_MESSAGE = INCOGNITO_REASONS.save;

export function incognitoIconState(): IncognitoState {
  return { available: false, support: "plain", enabled: false, busy: false, error: "" };
}
