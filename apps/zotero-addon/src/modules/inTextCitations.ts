/**
 * Author–year citations written in a highlight's text, such as `Cohen and Lou (2012)`,
 * `Gebhardt et al. (2005)` or `(Bali et al., 2021; Li and Galvani, 2021)`, and whether
 * a known work answers one. Pure: the reader's `Link` menu (src/ui/readerLinkMenu.ts)
 * matches them against the paper's cached References and the library.
 *
 * Numeric styles (`[12]`) are not recognised: their numbers only mean something
 * against the paper's own reference list.
 *
 * Some PDFs (older Journal of Finance typesetting among them) store `(` and `)` in their
 * text layer as `~` and `!`, so a highlight reads `Barberis et al. ~1998!`; such a pair
 * around a year is read as parentheses.
 */

export interface InTextCitation {
  /** As written, for the menu: `Cohen & Lou (2012)`, `Gebhardt et al. (2005)`. */
  label: string;
  /** The first author's surname as written. */
  first: string;
  /** The second author's surname, for a two-author citation. */
  second?: string;
  etAl: boolean;
  /** Four digits; a letter suffix (`2012a`) is kept only in the label. */
  year: string;
}

/** A work a citation may name: a cached Reference or a library paper. */
export interface CitableWork {
  /** Full names (`Lauren Cohen`, `Cohen, L.`) or bare surnames, first author first. */
  authors: readonly string[];
  year?: string;
}

export interface ReferenceCandidate extends CitableWork {
  title: string;
  identities: readonly string[];
  url?: string;
}

export interface LibraryCandidate<TPaper> extends CitableWork {
  paper: TPaper;
  title: string;
  identities: readonly string[];
}

const PARTICLE = String.raw`(?:(?:[Vv]an|[Vv]on|[Dd]er|[Dd]en|[Dd]e|[Dd]el|[Dd]ella|[Dd]i|[Dd]a|[Dd]u|[Dd]os|[Dd]as|[Ll]e|[Ll]a)\s+)`;
const NAME = String.raw`${PARTICLE}*\p{Lu}[\p{L}'’\-]*\p{L}`;
const YEAR = String.raw`(?:19|20)\d{2}[a-z]?`;
const AUTHORS = String.raw`(?:${NAME}(?:\s*,\s*${NAME})+\s*,?\s+(?:and|&)\s+${NAME}|${NAME}\s*,?\s+(?:and|&)\s+${NAME}|${NAME}(?:\s*,?\s+et\s+al\.?)?)`;
const YEARS = String.raw`${YEAR}(?:\s*,\s*${YEAR})*`;

/** `Cohen and Lou (2012)`, `Fama and French's (1993, 2015)`. */
const NARRATIVE = new RegExp(String.raw`(${AUTHORS})(?:['’]s)?\s*\(\s*(${YEARS})\s*\)`, "gu");
/** One `Author, 2012` inside a parenthetical citation; leading `see`, `e.g.,` are skipped. */
const PARENTHETICAL_PART = new RegExp(String.raw`(${AUTHORS})\s*,?\s+(${YEARS})`, "u");
const PARENTHESES = /\(([^()]*)\)/g;
const YEAR_TOKEN = new RegExp(YEAR, "g");
/** `~1998!`, `~see Barberis, 1998; Daniel, 1998!`: a `~…!` pair holding a year, on one line. */
const TILDE_PARENTHESES = new RegExp(String.raw`~([^~!()\n]{0,200}?\b${YEAR}\b[^~!()\n]{0,200}?)!`, "gu");

/** Parentheses a PDF's text layer stored as `~…!`, put back; the text keeps its length. */
function restoreParentheses(text: string): string {
  return text.includes("~") ? text.replace(TILDE_PARENTHESES, "($1)") : text;
}

/**
 * Capitalised words that start sentences or name document parts, never lead authors:
 * `Moreover, Cohen and Lou (2012)` must not read as three authors led by "Moreover".
 */
const NOT_LEAD_NAMES = new Set([
  "about", "according", "additionally", "also", "although", "and", "appendix", "as", "at", "because", "both",
  "building", "but", "by", "chapter", "compared", "consistent", "conversely", "equation", "even", "except",
  "figure", "finally", "first", "following", "for", "from", "further", "furthermore", "hence", "however", "in",
  "including", "indeed", "instead", "like", "likewise", "moreover", "most", "notably", "nevertheless", "of", "on",
  "our", "panel", "recent", "recently", "second", "section", "see", "similarly", "since", "so", "specifically",
  "such", "table", "that", "the", "then", "there", "therefore", "these", "third", "this", "those", "though",
  "thus", "to", "unlike", "using", "we", "when", "where", "whereas", "while", "with", "yet",
]);

/** Document parts that cannot be an author in any position (`Cohen and Section (2012)`). */
const DOCUMENT_PARTS = new Set(["appendix", "chapter", "equation", "figure", "panel", "section", "table"]);

const LATIN_FOLDS: Record<string, string> = {
  æ: "ae", œ: "oe", ø: "o", ß: "ss", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i",
};
const LATIN_FOLD_RE = /[æœøßłđðþı]/g;

export function normalizeName(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(LATIN_FOLD_RE, (ch) => LATIN_FOLDS[ch] || ch)
    .replace(/['’]/g, "").replace(/[^\p{L}\s-]/gu, " ").replace(/-/g, " ").replace(/\s+/g, " ").trim();
}

/** Whether `author` (a full name or surname) has the cited `surname`. */
export function surnameMatches(author: string, surname: string): boolean {
  const comma = author.indexOf(",");
  const name = normalizeName(comma > 0 ? author.slice(0, comma) : author);
  const cited = normalizeName(surname);
  if (!name || !cited) { return false; }
  return name === cited || name.endsWith(` ${cited}`);
}

function citationsFrom(authors: string, years: string): InTextCitation[] {
  const etAl = /\bet\s+al\b/.test(authors);
  const names = authors.replace(/\s*,?\s+et\s+al\.?$/, "").split(/\s*,\s*|\s+(?:and|&)\s+/)
    .map((name) => name.trim()).filter(Boolean);
  while (names.length && NOT_LEAD_NAMES.has(normalizeName(names[0]))) { names.shift(); }
  if (!names.length || names.some((name) => DOCUMENT_PARTS.has(normalizeName(name)))) { return []; }
  const many = etAl || names.length > 2;
  const first = names[0];
  const second = !many && names.length === 2 ? names[1] : undefined;
  const credit = many ? `${first} et al.` : second ? `${first} & ${second}` : first;
  return (years.match(YEAR_TOKEN) || []).map((written) => ({
    label: `${credit} (${written})`,
    first,
    ...(second ? { second } : {}),
    etAl: many,
    year: written.slice(0, 4),
  }));
}

/** Two citations with the same key name the same work: same authors as cited, same year. */
export function citationKey(citation: InTextCitation): string {
  return [normalizeName(citation.first), normalizeName(citation.second || ""), citation.etAl, citation.year].join("|");
}

/** The citations in `text`, in order of first appearance, each once. */
export function detectCitations(text: string): InTextCitation[] {
  const found: { at: number; citation: InTextCitation }[] = [];
  const flat = restoreParentheses(text).replace(/\s+/g, " ");
  for (const match of flat.matchAll(NARRATIVE)) {
    for (const citation of citationsFrom(match[1], match[2])) { found.push({ at: match.index ?? 0, citation }); }
  }
  for (const group of flat.matchAll(PARENTHESES)) {
    let offset = (group.index ?? 0) + 1;
    for (const part of group[1].split(";")) {
      const match = PARENTHETICAL_PART.exec(part);
      if (match) {
        for (const citation of citationsFrom(match[1], match[2])) { found.push({ at: offset + (match.index ?? 0), citation }); }
      }
      offset += part.length + 1;
    }
  }
  const seen = new Set<string>();
  return found.sort((a, b) => a.at - b.at).map((entry) => entry.citation).filter((citation) => {
    const key = citationKey(citation);
    if (seen.has(key)) { return false; }
    seen.add(key);
    return true;
  });
}

function hasEtAlPlaceholder(authors: readonly string[]): boolean {
  return authors.some((author) => /^(?:et al|others)$/.test(normalizeName(author)));
}

/** Same year, compatible author count, same first author, and same second author when named. */
export function citationNames(citation: InTextCitation, work: CitableWork): boolean {
  if (!work.year || work.year.slice(0, 4) !== citation.year) { return false; }
  if (!work.authors.length || !surnameMatches(work.authors[0], citation.first)) { return false; }
  if (citation.etAl) { return work.authors.length >= 3 || hasEtAlPlaceholder(work.authors); }
  if (citation.second) { return work.authors.length === 2 && surnameMatches(work.authors[1], citation.second); }
  return work.authors.length === 1 && !hasEtAlPlaceholder(work.authors);
}

function sameTitle(a: string, b: string): boolean {
  const left = normalizeName(a), right = normalizeName(b);
  return Boolean(left && right && left === right);
}

/**
 * Resolve `citation` against the source paper's cached `references` first (by identifier,
 * or by matching title when identifiers cannot link them), falling back to `bySurname`
 * only when cached `references` have no match for `citation`.
 */
export function resolveInTextCitation<TPaper>(
  citation: InTextCitation,
  references: readonly ReferenceCandidate[],
  byIdentity: ReadonlyMap<string, readonly TPaper[]>,
  bySurname: readonly LibraryCandidate<TPaper>[],
  samePaper: (a: TPaper, b: TPaper) => boolean,
): { inLibrary: TPaper[]; outside?: { title: string; url?: string } } {
  const inLibrary: TPaper[] = [];
  const add = (found: TPaper | undefined) => {
    if (found && !inLibrary.some((known) => samePaper(known, found))) {
      inLibrary.push(found);
    }
  };
  const cited = references.filter((reference) => citationNames(citation, reference));
  if (!cited.length) {
    for (const work of bySurname) {
      if (citationNames(citation, work)) { add(work.paper); }
    }
    return { inLibrary };
  }
  const unmatched: ReferenceCandidate[] = [];
  for (const reference of cited) {
    let matched = false;
    for (const identity of reference.identities) {
      for (const hit of byIdentity.get(identity) || []) { add(hit); matched = true; }
    }
    if (matched) { continue; }
    for (const work of bySurname) {
      if (!citationNames(citation, work)) { continue; }
      const titleMatch = sameTitle(reference.title, work.title);
      const unidentifiable = !reference.title && !(reference.identities.length && work.identities.length);
      if (titleMatch || unidentifiable) { add(work.paper); matched = true; }
    }
    if (!matched) { unmatched.push(reference); }
  }
  const outside = !inLibrary.length && unmatched.length
    ? unmatched.find((reference) => reference.url) || unmatched[0]
    : undefined;
  return {
    inLibrary,
    ...(outside ? { outside: { title: outside.title, ...(outside.url ? { url: outside.url } : {}) } } : {}),
  };
}

/** The key a library index files a work under: its first author's last surname word. */
export function surnameKey(surnameOrAuthor: string): string {
  const comma = surnameOrAuthor.indexOf(",");
  const words = normalizeName(comma > 0 ? surnameOrAuthor.slice(0, comma) : surnameOrAuthor).split(" ");
  return words[words.length - 1] || "";
}

/**
 * What to search a library's creator last names for (`contains`) to find works filed
 * under `surnameKey(surnameOrAuthor)`: the end of that last surname word as written,
 * so Zotero's own accent folding applies. Undefined when the name has no letters.
 */
export function surnameSearch(surnameOrAuthor: string): { key: string; term: string } | undefined {
  const key = surnameKey(surnameOrAuthor);
  if (!key) { return undefined; }
  const comma = surnameOrAuthor.indexOf(",");
  const surname = comma > 0 ? surnameOrAuthor.slice(0, comma) : surnameOrAuthor;
  // Apostrophes split too: `O’Hara` may be stored as `O'Hara`, and `Hara` finds both.
  const words = surname.split(/[\s\-‐–'’]+/).map((word) => word.replace(/[^\p{L}]/gu, "")).filter(Boolean);
  return { key, term: words[words.length - 1] || key };
}
