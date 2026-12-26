import { describe, expect, it } from "vitest";
import { SVG, incognitoIcon } from "./icons";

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

describe("player glyph map", () => {
  it("draws distinct download, downloaded and retry glyphs at the requested size", () => {
    for (const size of [14, 16, 20]) {
      for (const name of ["download", "downloaded", "retry"] as const) {
        const markup = SVG[name](size);
        expect(markup).toContain(`width="${size}"`);
        expect(markup).toContain(`height="${size}"`);
        expect(markup).toContain('viewBox="0 0 24 24"');
        expect(markup).toContain('stroke="currentColor"');
        expect(markup).toContain('aria-hidden="true"');
      }
    }
    expect(SVG.download(16)).toContain("M12 4v10");
    expect(SVG.downloaded(16)).toContain("<circle");
    expect(SVG.retry(16)).toContain("M20 4.5v3.5h-3.5");
  });
});
