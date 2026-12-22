import { describe, expect, it } from "vitest";
import { incognitoIcon } from "./icons";

describe("incognito icon", () => {
  it("draws the shared hat-and-glasses glyph with an accessible label", () => {
    const markup = incognitoIcon();
    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="Incognito play"');
    expect(markup).toContain('viewBox="0 0 24 24"');
    expect(markup).toContain("M3 11h18");
    expect(markup).toContain('width="14"');
    expect(markup).not.toContain(" title=");
  });

  it("accepts a title for profile and stats rows", () => {
    const markup = incognitoIcon("Incognito play", "Includes your incognito plays");
    expect(markup).toContain('aria-label="Incognito play"');
    expect(markup).toContain('title="Includes your incognito plays"');
  });
});
