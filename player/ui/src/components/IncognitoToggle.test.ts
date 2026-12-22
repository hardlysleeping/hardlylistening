import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import IncognitoToggle from "./IncognitoToggle.svelte";
import { INCOGNITO_REASONS, type IncognitoState } from "../lib/hardly/incognito";

const state = (patch: Partial<IncognitoState> = {}): IncognitoState => ({
  available: true,
  support: "available",
  enabled: false,
  busy: false,
  error: "",
  ...patch,
});

const body = (value: IncognitoState) =>
  render(IncognitoToggle, { props: { state: value, ontoggle: () => {} } }).body;

describe("IncognitoToggle", () => {
  it("renders a switch labelled Incognito with the off state line", () => {
    const html = body(state());
    expect(html).toContain('role="switch"');
    expect(html).toContain('id="incognito-toggle"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Incognito");
    expect(html).toContain("Off — your plays appear in Activity.");
    expect(html).toContain('aria-label="Incognito play"');
    expect(html).not.toContain("disabled");
  });

  it("renders the on state line and pressed state", () => {
    const html = body(state({ enabled: true }));
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("On — only you see your plays.");
    expect(html).not.toContain("Off —");
  });

  it("disables the switch while saving and shows the failure", () => {
    const saving = body(state({ enabled: true, busy: true }));
    expect(saving).toContain("disabled");
    expect(saving).toContain("Saving…");
    expect(saving).toContain('aria-checked="true"');

    const failed = body(state({ enabled: true, error: "Could not save incognito setting." }));
    expect(failed).not.toContain("disabled");
    expect(failed).toContain('aria-checked="true"');
    expect(failed).toContain("Could not save incognito setting.");
  });

  it("disables the switch and explains the update on an older server", () => {
    const html = body(state({ available: false, support: "outdated" }));
    expect(html).toContain("incognito-toggle");
    expect(html).toContain("disabled");
    expect(html).toContain(INCOGNITO_REASONS.outdated);
    expect(html).toContain('aria-checked="false"');
  });

  it("renders nothing on a plain Subsonic server", () => {
    const html = body(state({ available: false, support: "plain" }));
    expect(html).not.toContain("incognito-toggle");
  });
});
