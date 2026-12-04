import { describe, expect, it } from "vitest";
import {
  obsidianSourceURL,
  obsidianNoteURL,
  paperCredit,
  searchTokens,
} from "../src/ui/unizeroHomeModel";

describe("paper text", () => {
  it("credits authors and year", () => {
    expect(paperCredit({ authors: ["Ann Smith"], year: "2014" })).toBe("Smith (2014)");
    expect(paperCredit({ authors: ["Ann Smith", "Bo Lee"] })).toBe("Smith & Lee");
    expect(paperCredit({ authors: ["A X", "B Y", "C Z"], year: "2020" })).toBe("X et al. (2020)");
  });
  it("drops name connectors from a search", () => {
    expect(searchTokens("Smith et al, 2014")).toEqual(["smith", "2014"]);
    expect(searchTokens("al")).toEqual(["al"]);
  });
});

describe("obsidian:// URLs", () => {
  const note = { vaultID: "v-1", vaultName: "My Vault", path: "Files/方方 日记.md", title: "方方 日记", format: "md" as const };

  it("open a Vault note by its Vault-relative file, at a line or card", () => {
    expect(obsidianNoteURL(note)).toBe("obsidian://unizero?vault=My%20Vault&vaultID=v-1&file=Files%2F%E6%96%B9%E6%96%B9%20%E6%97%A5%E8%AE%B0.md");
    expect(obsidianNoteURL(note, 0, "abc")).toMatch(/&line=0&node=abc$/);
  });

  it("open a Zotero Canvas or Raw by its paper and attachment key, never its path", () => {
    expect(obsidianSourceURL({ libraryID: 1, itemKey: "ABCD1234", attachmentKey: "EKQC4CPK", purpose: "canvas" },
      { line: 3, nodeId: "5b2c421ea3b7b8af" }, "My Vault"))
      .toBe("obsidian://unizero?vault=My%20Vault&libraryID=1&itemKey=ABCD1234&canvas=EKQC4CPK&node=5b2c421ea3b7b8af");
    expect(obsidianSourceURL({ libraryID: 2, itemKey: "K", attachmentKey: "C", purpose: "canvas" }))
      .toBe("obsidian://unizero?libraryID=2&itemKey=K&canvas=C");
    expect(obsidianSourceURL({ libraryID: 1, itemKey: "K", attachmentKey: "R", purpose: "raw" }, { line: 0, nodeId: "x" }, "V"))
      .toBe("obsidian://unizero?vault=V&libraryID=1&itemKey=K&raw=R&line=0");
  });
});
