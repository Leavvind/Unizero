import { describe, expect, it } from "vitest";
import {
  citationKey,
  citationNames,
  detectCitations,
  resolveInTextCitation,
  surnameKey,
  surnameMatches,
  surnameSearch,
  type LibraryCandidate,
  type ReferenceCandidate,
} from "../src/modules/inTextCitations";
import { linkMenu, linkMenuTitle, referencePage, type CitationResolution, type LinkMenuEntry } from "../src/ui/linkMenuModel";
import type { PickerPaper } from "../src/ui/linkPickerModel";

const labels = (text: string) => detectCitations(text).map((citation) => citation.label);

describe("detectCitations", () => {
  it("reads narrative citations, once each", () => {
    const text = "“The paper is motivated by the recent finding of Cohen and Lou (2012) that conglomerates take longer"
      + " to incorporate industry-wide shocks into their prices. Cohen and Lou (2012) find that returns to"
      + " pseudoconglomerates predict returns to actual conglomerates one month ahead”";
    expect(detectCitations(text)).toEqual([{ label: "Cohen & Lou (2012)", first: "Cohen", second: "Lou", etAl: false, year: "2012" }]);
  });

  it("reads a list of narrative citations", () => {
    const text = "Our paper contributes to the literature on slow-moving prices in the bond market, including  Hotchkiss"
      + " and Ronen (2002), Gebhardt et al. (2005), Jostova et al. (2013), Chordia et al. (2017),  Bali et al. (2021),"
      + " and Li and Galvani (2021).";
    expect(labels(text)).toEqual([
      "Hotchkiss & Ronen (2002)", "Gebhardt et al. (2005)", "Jostova et al. (2013)",
      "Chordia et al. (2017)", "Bali et al. (2021)", "Li & Galvani (2021)",
    ]);
  });

  it("reads parenthetical citations, several years and suffixes", () => {
    expect(labels("as documented before (see Bernard and Thomas, 1989; Bali et al. 2021, p. 4)")).toEqual(
      ["Bernard & Thomas (1989)", "Bali et al. (2021)"]);
    expect(labels("Fama and French (1993, 2015a) argue")).toEqual(["Fama & French (1993)", "Fama & French (2015a)"]);
  });

  it("reads parentheses a PDF's text layer stored as ~…!", () => {
    expect(labels("we pursue the same goal as Barberis et al. ~1998! and Daniel et al. ~1998!,"))
      .toEqual(["Barberis et al. (1998)", "Daniel et al. (1998)"]);
    expect(labels("Both Barberis, Shleifer, and Vishny ~1998! and Daniel, Hirshleifer, and Subrahmanyam ~1998! assume"))
      .toEqual(["Barberis et al. (1998)", "Daniel et al. (1998)"]);
    expect(labels("as documented ~see Bernard and Thomas, 1989; Lee and So, 2015!.")).toEqual(["Bernard & Thomas (1989)", "Lee & So (2015)"]);
    expect(labels("about ~3 percent! and Cohen ~ 2012 Wow!")).toEqual([]);
  });

  it("takes three named authors as et al., and keeps lowercase and capitalised particles", () => {
    const [citation] = detectCitations("Hong, Lim, and Stein (2000) show");
    expect(citation).toMatchObject({ first: "Hong", etAl: true, year: "2000" });
    expect(detectCitations("as van Binsbergen et al. (2012) find")[0]).toMatchObject({ first: "van Binsbergen", etAl: true });
    expect(detectCitations("De Bondt and Thaler (1985) and La Porta et al. (1998)"))
      .toMatchObject([{ first: "De Bondt", second: "Thaler", etAl: false }, { first: "La Porta", etAl: true }]);
    expect(detectCitations("Lustig and Van Nieuwerburgh (2005) show")[0])
      .toMatchObject({ first: "Lustig", second: "Van Nieuwerburgh", etAl: false, year: "2005" });
  });

  it("does not take sentence words, proper nouns before commas, or document parts for authors", () => {
    expect(labels("Moreover, Cohen and Lou (2012) find")).toEqual(["Cohen & Lou (2012)"]);
    expect(labels("In Cohen and Lou (2012) the effect")).toEqual(["Cohen & Lou (2012)"]);
    expect(labels("In China, Wang (2020) shows")).toEqual(["Wang (2020)"]);
    expect(labels("In Europe, Bali et al. (2021) find; unlike Merton, Gebhardt et al. (2005) argue"))
      .toEqual(["Bali et al. (2021)", "Gebhardt et al. (2005)"]);
    expect(labels("Johnson and So (2012) and (Lee and So, 2015)")).toEqual(["Johnson & So (2012)", "Lee & So (2015)"]);
    expect(labels("as Table (2012) shows, in 2012 prices fell (Section 3) and Cohen and Section (2012)")).toEqual([]);
  });
});

describe("citations across highlights", () => {
  it("never form from the end of one highlight and the start of the next, so each is read alone", () => {
    const texts = ["as argued by Smith", "(2012) and later Cohen and Lou (2012)."];
    expect(detectCitations(texts.join("\n")).map((citation) => citation.label)).toContain("Smith (2012)");
    const separate = texts.flatMap((text) => detectCitations(text));
    expect(separate.map((citation) => citation.label)).toEqual(["Cohen & Lou (2012)"]);
    expect(citationKey(detectCitations("Cohen and Lou (2012)")[0])).toBe(citationKey(separate[0]));
  });
});

describe("citationNames", () => {
  const single = detectCitations("Cohen (2012)")[0];
  const cohenLou = detectCitations("Cohen and Lou (2012)")[0];
  const baliEtAl = detectCitations("Bali et al. (2021)")[0];

  it("matches by year, author count, first and second author, in either name order", () => {
    expect(citationNames(single, { authors: ["Lauren Cohen"], year: "2012" })).toBe(true);
    expect(citationNames(single, { authors: ["Lauren Cohen", "Dong Lou"], year: "2012" })).toBe(false);
    expect(citationNames(cohenLou, { authors: ["Lauren Cohen", "Dong Lou"], year: "2012" })).toBe(true);
    expect(citationNames(cohenLou, { authors: ["Cohen, L.", "Lou, D."], year: "2012-03" })).toBe(true);
    expect(citationNames(cohenLou, { authors: ["Lauren Cohen", "Dong Lou", "Christopher Malloy"], year: "2012" })).toBe(false);
    expect(citationNames(cohenLou, { authors: ["Lauren Cohen", "Andrea Frazzini"], year: "2012" })).toBe(false);
    expect(citationNames(cohenLou, { authors: ["Lauren Cohen", "Dong Lou"], year: "2013" })).toBe(false);
    expect(citationNames(baliEtAl, { authors: ["Turan Bali", "Avanidhar Subrahmanyam", "Quan Wen"], year: "2021" })).toBe(true);
    expect(citationNames(baliEtAl, { authors: ["Turan Bali", "et al."], year: "2021" })).toBe(true);
    expect(citationNames(baliEtAl, { authors: ["Turan Bali", "Guofu Zhou"], year: "2021" })).toBe(false);
    expect(citationNames(baliEtAl, { authors: ["Turan Bali"], year: "2021" })).toBe(false);
  });

  it("folds accents and Latin letters, ignores case, and matches particles at the end of a name", () => {
    expect(surnameMatches("Juhani T. Linnainmaa", "Linnainmaa")).toBe(true);
    expect(surnameMatches("José García", "Garcia")).toBe(true);
    expect(surnameMatches("Morten Sørensen", "Sorensen")).toBe(true);
    expect(surnameMatches("Christian Weiß", "Weiss")).toBe(true);
    expect(surnameMatches("Kamil Yılmaz", "Yilmaz")).toBe(true);
    expect(surnameMatches("Jędrzej Białkowski", "Bialkowski")).toBe(true);
    expect(surnameMatches("Jules H. van Binsbergen", "van Binsbergen")).toBe(true);
    expect(surnameMatches("Jules H. van Binsbergen", "Binsbergen")).toBe(true);
    expect(surnameMatches("Ryan Lou", "Lo")).toBe(false);
    expect(surnameKey("van Binsbergen")).toBe("binsbergen");
    expect(surnameKey("Morten Sørensen")).toBe("sorensen");
    expect(surnameKey("Kamil Yılmaz")).toBe("yilmaz");
    expect(surnameKey("Cohen, L.")).toBe("cohen");
  });
});

describe("surnameSearch", () => {
  it("searches the end of the last surname word as written, filed under its folded key", () => {
    expect(surnameSearch("Narasimhan Jegadeesh")).toEqual({ key: "jegadeesh", term: "Jegadeesh" });
    expect(surnameSearch("Müller, K.")).toEqual({ key: "muller", term: "Müller" });
    expect(surnameSearch("van Dijk")).toEqual({ key: "dijk", term: "Dijk" });
    expect(surnameSearch("Smith-Jones")).toEqual({ key: "jones", term: "Jones" });
    expect(surnameSearch("O’Hara")).toEqual({ key: "ohara", term: "Hara" });
    expect(surnameSearch("  ")).toBeUndefined();
  });
});

describe("resolveInTextCitation", () => {
  const paper = (itemKey: string, title: string, authors: string[], year: string): PickerPaper =>
    ({ libraryID: 1, itemKey, title, authors, year });
  const samePaper = (a: PickerPaper, b: PickerPaper) => a.libraryID === b.libraryID && a.itemKey === b.itemKey;
  const wangBond = paper("WANGBOND", "Corporate bond illiquidity", ["Junbo Wang", "Chunchi Wu", "Frank Zhang"], "2021");
  const wangMl = paper("WANGML01", "Deep learning for protein folding", ["Sheng Wang", "Jian Peng", "Jinbo Xu"], "2021");
  const [wangEtAl] = detectCitations("Wang et al. (2021)");

  it("prefers the exact library paper named by cached References over same-surname library items", () => {
    const references: ReferenceCandidate[] = [{
      title: wangBond.title,
      authors: wangBond.authors,
      year: "2021",
      identities: ["doi:10.1093/rfs/hhaa100"],
      url: "https://doi.org/10.1093/rfs/hhaa100",
    }];
    const byIdentity = new Map<string, readonly PickerPaper[]>([["doi:10.1093/rfs/hhaa100", [wangBond]]]);
    const bySurname: LibraryCandidate<PickerPaper>[] = [
      { paper: wangBond, title: wangBond.title, authors: wangBond.authors, year: "2021", identities: ["doi:10.1093/rfs/hhaa100"] },
      { paper: wangMl, title: wangMl.title, authors: wangMl.authors, year: "2021", identities: ["doi:10.1038/s41586-021-00001-x"] },
    ];
    expect(resolveInTextCitation(wangEtAl, references, byIdentity, bySurname, samePaper))
      .toEqual({ inLibrary: [wangBond] });
  });

  it("keeps an out-of-library Reference openable instead of matching an unrelated library paper", () => {
    const references: ReferenceCandidate[] = [{
      title: wangBond.title,
      authors: wangBond.authors,
      year: "2021",
      identities: ["doi:10.1093/rfs/hhaa100"],
      url: "https://doi.org/10.1093/rfs/hhaa100",
    }];
    const byIdentity = new Map<string, readonly PickerPaper[]>([["doi:10.1038/s41586-021-00001-x", [wangMl]]]);
    const bySurname: LibraryCandidate<PickerPaper>[] = [
      { paper: wangMl, title: wangMl.title, authors: wangMl.authors, year: "2021", identities: ["doi:10.1038/s41586-021-00001-x"] },
    ];
    expect(resolveInTextCitation(wangEtAl, references, byIdentity, bySurname, samePaper)).toEqual({
      inLibrary: [],
      outside: { title: wangBond.title, url: "https://doi.org/10.1093/rfs/hhaa100" },
    });
  });

  it("matches an identifier-less library copy when its title matches the cached Reference", () => {
    const references: ReferenceCandidate[] = [{
      title: "Corporate Bond Illiquidity",
      authors: wangBond.authors,
      year: "2021",
      identities: ["doi:10.1093/rfs/hhaa100"],
    }];
    const bySurname: LibraryCandidate<PickerPaper>[] = [
      { paper: wangBond, title: wangBond.title, authors: wangBond.authors, year: "2021", identities: [] },
      { paper: wangMl, title: wangMl.title, authors: wangMl.authors, year: "2021", identities: [] },
    ];
    expect(resolveInTextCitation(wangEtAl, references, new Map(), bySurname, samePaper))
      .toEqual({ inLibrary: [wangBond] });
  });

  it("falls back to library author-year matches when cached References have none", () => {
    const bySurname: LibraryCandidate<PickerPaper>[] = [
      { paper: wangBond, title: wangBond.title, authors: wangBond.authors, year: "2021", identities: [] },
      { paper: wangMl, title: wangMl.title, authors: wangMl.authors, year: "2021", identities: [] },
    ];
    expect(resolveInTextCitation(wangEtAl, [], new Map(), bySurname, samePaper))
      .toEqual({ inLibrary: [wangBond, wangMl] });
  });
});

describe("linkMenu", () => {
  const paper = (itemKey: string, title: string, authors: string[], year: string): PickerPaper =>
    ({ libraryID: 1, itemKey, title, authors, year });
  const self = paper("SELF0001", "Firm complexity and post-earnings announcement drift", ["Vadim Barinov", "Shawn Park", "Celim Yildizhan"], "2024");
  const cohen = paper("COHEN001", "Complicated firms", ["Lauren Cohen", "Dong Lou"], "2012");
  const bali = paper("BALI0001", "Long-term reversals in the corporate bond market", ["Turan Bali", "Avanidhar Subrahmanyam", "Quan Wen"], "2021");
  const [cl, hr, bt] = detectCitations("Cohen and Lou (2012), Hotchkiss and Ronen (2002), Bali et al. (2021)");
  const kinds = (entries: LinkMenuEntry[]) => entries.map((entry) => entry.kind);

  it("never offers the paper itself, and says when the citations could not be read", () => {
    expect(kinds(linkMenu(self, undefined))).toEqual(["note", "search"]);
  });

  it("lists library papers, Link all, pages to open, then Search", () => {
    const resolutions: CitationResolution[] = [
      { citation: cl, inLibrary: [cohen] },
      { citation: hr, inLibrary: [], outside: { title: "The informational efficiency of the corporate bond market", url: "https://doi.org/10.1093/rfs/15.4.1325" } },
      { citation: bt, inLibrary: [bali] },
    ];
    const entries = linkMenu(self, resolutions);
    expect(kinds(entries)).toEqual(["paper", "paper", "all", "open", "search"]);
    expect(entries.map((entry) => entry.label)).toEqual([
      "Cohen & Lou (2012) — Complicated firms",
      "Bali et al. (2021) — Long-term reversals in the corporate bond market",
      "All 2 cited papers",
      "Open Hotchkiss & Ronen (2002) ↗ (not in library)",
      "Another paper…",
    ]);
    expect(entries[2]).toMatchObject({ papers: [cohen, bali] });
  });

  it("names the menu entry after how many highlights it links", () => {
    expect(linkMenuTitle()).toBe("Link to…");
    expect(linkMenuTitle(2)).toBe("Link 2 Highlights to…");
  });

  it("leaves out citations it could not place", () => {
    expect(kinds(linkMenu(self, [{ citation: hr, inLibrary: [] }]))).toEqual(["search"]);
    expect(kinds(linkMenu(self, [{ citation: hr, inLibrary: [], outside: { title: "x" } }]))).toEqual(["search"]);
  });

  it("lists every candidate of an ambiguous citation without Link all, and never the paper itself", () => {
    const other = paper("COHEN002", "Economic links and predictable returns", ["Lauren Cohen", "Dong Lou"], "2012");
    const entries = linkMenu(self, [{ citation: cl, inLibrary: [cohen, other, self] }]);
    expect(kinds(entries)).toEqual(["paper", "paper", "search"]);
    expect(entries.filter((entry) => entry.kind === "paper").map((entry) => entry.label)).toEqual([
      "Cohen & Lou (2012) — Complicated firms",
      "Cohen & Lou (2012) — Economic links and predictable returns",
    ]);
  });
});

describe("referencePage", () => {
  it("prefers the DOI, then the URL, arXiv and Semantic Scholar", () => {
    expect(referencePage({ DOI: "https://doi.org/10.1/ABC" }, "https://example.org")).toBe("https://doi.org/10.1/ABC");
    expect(referencePage({}, "https://example.org/x")).toBe("https://example.org/x");
    expect(referencePage({ arXiv: "arXiv:2101.00001" })).toBe("https://arxiv.org/abs/2101.00001");
    expect(referencePage({ paperID: "abc" })).toBe("https://www.semanticscholar.org/paper/abc");
    expect(referencePage(undefined, "not a url")).toBeUndefined();
  });
});
