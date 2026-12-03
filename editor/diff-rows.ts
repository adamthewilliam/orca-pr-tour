import hljs from "./vendor/highlight.js";

// The pieces a diff view is drawn from: one row per diff line, the "⋯ 12 unchanged lines" gap, a
// finding's card, the notes above a file, and the gutter marks for pending comments. Each takes
// what it draws and returns nodes; editor/diff-view.ts keeps the state. Diff text goes in as text
// nodes only.
import {
  wordChanges,
  type DiffFile,
  type DiffRow,
  type FocusPiece,
  type Span,
} from "../src/diff-model";
import type { DraftComment } from "../src/review";
import type { Finding } from "../src/schema";
import { h, prose } from "./dom";
import { paragraphs, plural, SEVERITY_LABEL } from "./parts";
import type { Review } from "./review";

const SVG = "http://www.w3.org/2000/svg";
const SIGN = { add: "+", del: "−", ctx: " " } as const;

/** A row with line numbers: an added, removed or unchanged line. */
type LineRow = Extract<DiffRow, { kind: "add" | "del" | "ctx" }>;

const isLineRow = (r: DiffRow): r is LineRow => r.kind !== "hunk" && r.kind !== "eof";

/** The gutter's pending-comment marker: a small speech bubble, decorative (the row says it in words). */
function commentMark(): SVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "c-mark");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute(
    "d",
    "M3 2.5h10A1.5 1.5 0 0 1 14.5 4v6a1.5 1.5 0 0 1-1.5 1.5H8l-3.2 2.4a.5.5 0 0 1-.8-.4v-2H3A1.5 1.5 0 0 1 1.5 10V4A1.5 1.5 0 0 1 3 2.5Z",
  );
  svg.append(path);
  return svg;
}

/** The "+" that opens a composer under PR-head line `line`. */
const plusButton = (line: number): HTMLElement =>
  h(
    "span",
    { class: "slot" },
    h(
      "button",
      {
        type: "button",
        class: "plus",
        "aria-label": `Comment on line ${line}`,
        "aria-keyshortcuts": "Shift+Enter",
        title: "Comment on this line · Shift+click another line for a range",
      },
      "+",
    ),
  );

/** Render known languages with escaped syntax markup and preserve word-change marks. */
function codeText(
  text: string,
  marks: readonly Span[] | undefined,
  path: string,
): DocumentFragment {
  const extension = path.split(".").pop()?.toLowerCase();
  const languages: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    mts: "typescript",
    cts: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    json: "json",
    jsonc: "json",
  };
  const language = extension ? languages[extension] : undefined;
  const template = document.createElement("template");
  if (language) {
    template.innerHTML = hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } else {
    template.content.append(document.createTextNode(text));
  }

  if (!marks?.length) return template.content;
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    if (walker.currentNode instanceof Text) nodes.push(walker.currentNode);
  }
  let offset = 0;
  for (const node of nodes) {
    const original = node.data;
    const fragment = document.createDocumentFragment();
    let at = 0;
    for (const [start, end] of marks) {
      const from = Math.max(0, start - offset);
      const to = Math.min(original.length, end - offset);
      if (from >= to) continue;
      fragment.append(document.createTextNode(original.slice(at, from)));
      fragment.append(h("span", { class: "word" }, original.slice(from, to)));
      at = to;
    }
    fragment.append(document.createTextNode(original.slice(at)));
    node.replaceWith(fragment);
    offset += original.length;
  }
  return template.content;
}

/**
 * One row of the diff. `canComment` says whether GitHub takes a comment on a PR-head line; such
 * a row gets a "+", in a slot that also holds the pending-comment marker `drawMarks` adds.
 */
export function rowNode(
  r: DiffRow,
  canComment: (line: number) => boolean,
  marks?: readonly Span[],
  path = "",
): HTMLElement {
  if (r.kind === "hunk")
    return h(
      "div",
      { class: "dl hunk" },
      h("span", { class: "gut" }),
      h("span", { class: "code" }, r.text),
    );
  if (r.kind === "eof")
    return h(
      "div",
      { class: "dl eof" },
      h("span", { class: "gut" }),
      h("span", { class: "code" }, `↳ ${r.text}`),
    );
  return h(
    "div",
    { class: `dl k-${r.kind}`, ...(r.new === null ? {} : { "data-line": String(r.new) }) },
    h(
      "span",
      { class: "gut" },
      h("span", { class: "ln" }, r.old === null ? "" : String(r.old)),
      h("span", { class: "ln" }, r.new === null ? "" : String(r.new)),
      r.new !== null && canComment(r.new) ? plusButton(r.new) : h("span", { class: "plus-space" }),
      h("span", { class: "sign" }, SIGN[r.kind]),
    ),
    h("span", { class: "code" }, codeText(r.text, marks, path)),
  );
}

/** The button standing in for the rows a stop's focus hides; `hidden` are those rows. */
export function gapNode(
  p: Extract<FocusPiece, { kind: "gap" }>,
  hidden: readonly DiffRow[],
): HTMLElement {
  const unchanged = hidden.every((r) => r.kind === "ctx" || r.kind === "hunk" || r.kind === "eof");
  const numbered = hidden.filter(isLineRow).flatMap((r) => (r.new === null ? [] : [r.new]));
  const first = numbered.at(0);
  const last = numbered.at(-1);
  const label = plural(p.lines, unchanged ? "unchanged line" : "other line");
  return h(
    "div",
    { class: "dl gap-row" },
    h(
      "button",
      {
        type: "button",
        class: "gap",
        "data-from": String(p.from),
        "aria-expanded": "false",
        "aria-label": `Show ${label}${first && last ? `, lines ${first} to ${last}` : ""}`,
      },
      h("span", { "aria-hidden": "true" }, "⋯"),
      ` ${label}`,
    ),
  );
}

export const notice = (text: string): HTMLElement => h("p", { class: "dv-notice small" }, text);

/** A finding's severity and headline on one line, as its card and its "Also in this file" entry show it. */
export const findingHead = (f: Finding): HTMLElement[] => [
  h("span", { class: `tag sev ${f.severity}` }, `⚑ ${SEVERITY_LABEL[f.severity]}`),
  h("span", { class: "finding-headline" }, prose(f.headline)),
];

/** What the folded line says became of the suggested comment; one in the review has no card. */
const FINDING_NOTE = { open: "", added: "", dismissed: "Dismissed" } as const;

/**
 * A finding under its line, as a card that folds to its first line: severity, headline and what
 * became of its suggested comment. Open, it adds the detail and the suggested comment.
 */
export function findingCard(
  f: Finding,
  review: Review | null,
  o: { state: keyof typeof FINDING_NOTE; open: boolean; onToggle: (open: boolean) => void },
): HTMLElement {
  const note = FINDING_NOTE[o.state];
  const summary = h(
    "summary",
    {},
    ...findingHead(f),
    note ? h("span", { class: `small finding-state ${o.state}` }, note) : null,
  );
  const card = h(
    "details",
    { class: `finding-card ${f.severity}`, ...(o.open ? { open: "" } : {}) },
    summary,
    f.detail.trim() ? h("div", { class: "detail" }, ...paragraphs(f.detail)) : null,
    review?.finding(f) ?? null,
  );
  // A click, not the toggle event: only the reviewer's own choice is remembered.
  summary.addEventListener("click", () => o.onToggle(!card.open));
  return card;
}

/** Why a file with no lines has none, in words. */
function emptyReason(data: DiffFile): string {
  if (data.status === "renamed" && data.oldPath)
    return `Renamed from ${data.oldPath}, with no line changes.`;
  if (data.status === "added") return "New empty file.";
  return "No line changes in this file at the guide’s commit.";
}

/** What a reviewer should know before reading the rows: binary, renamed, empty, cut short. */
export function fileNotes(data: DiffFile): HTMLElement[] {
  const notes: HTMLElement[] = [];
  if (data.binary) notes.push(notice("Binary file: there is no text diff to show."));
  else if (!data.lines.length) notes.push(notice(emptyReason(data)));
  else if (data.status === "renamed" && data.oldPath)
    notes.push(notice(`Renamed from ${data.oldPath}.`));
  if (data.truncated)
    notes.push(
      notice(
        `Showing the first ${plural(data.lines.length, "line")} of ${data.totalLines}: the rest is too long for the guide tab. Open in Orca to see the whole file.`,
      ),
    );
  return notes;
}

/**
 * Gutter markers for lines with a pending comment (the marker is decorative; the "+" and a hidden
 * note say it in words), and a tint over every line a range comment or the open composer
 * (`composing`) covers. `rowEl` maps a PR-head line to its row among those drawn in `lines`.
 */
export function drawMarks(
  lines: HTMLElement,
  rowEl: ReadonlyMap<number, HTMLElement>,
  comments: readonly DraftComment[],
  composing: { start: number; end: number } | null,
): void {
  lines.querySelectorAll(".dl.in-range").forEach((r) => r.classList.remove("in-range"));
  lines.querySelectorAll(".dl.has-comment").forEach((r) => {
    r.classList.remove("has-comment");
    r.querySelectorAll(".c-mark, .c-note").forEach((m) => m.remove());
    const plus = r.querySelector("button.plus");
    plus?.setAttribute("aria-label", `Comment on line ${r.getAttribute("data-line")}`);
  });
  const tint = (from: number, to: number) => {
    for (let n = from; n <= to; n++) rowEl.get(n)?.classList.add("in-range");
  };
  for (const c of comments) {
    if (c.line === null) continue;
    if (c.startLine !== undefined) tint(c.startLine, c.line);
    const row = rowEl.get(c.line);
    if (!row || row.classList.contains("has-comment")) continue;
    row.classList.add("has-comment");
    row.querySelector(".slot")?.prepend(commentMark());
    row
      .querySelector(".gut")
      ?.append(h("span", { class: "sr-only c-note" }, "Has a pending comment"));
    row
      .querySelector("button.plus")
      ?.setAttribute("aria-label", `Comment on line ${c.line} (has a pending comment)`);
  }
  if (composing) tint(composing.start, composing.end);
}

/**
 * The rows of `pieces` as nodes, gaps as their buttons, and each drawn PR-head line's row, for
 * putting notes under lines and marking them.
 */
/** Word marks per rows array: a view redraws its rows often (comments, gaps), the marks don't change. */
const wordCache = new WeakMap<readonly DiffRow[], Map<number, Span[]>>();
function wordsOf(rows: readonly DiffRow[]): Map<number, Span[]> {
  let words = wordCache.get(rows);
  if (!words) wordCache.set(rows, (words = wordChanges(rows)));
  return words;
}

export function renderPieces(
  pieces: readonly FocusPiece[],
  rows: readonly DiffRow[],
  canComment: (line: number) => boolean,
  path = "",
): { nodes: DocumentFragment; rowEl: Map<number, HTMLElement> } {
  const rowEl = new Map<number, HTMLElement>();
  const nodes = document.createDocumentFragment();
  const words = wordsOf(rows);
  for (const p of pieces) {
    const part = rows.slice(p.from, p.to);
    if (p.kind === "gap") {
      nodes.append(gapNode(p, part));
      continue;
    }
    part.forEach((r, k) => {
      const row = rowNode(r, canComment, words.get(p.from + k), path);
      if (isLineRow(r) && r.new !== null) rowEl.set(r.new, row);
      nodes.append(row);
    });
  }
  return { nodes, rowEl };
}

/** Something drawn under a line (or above the rows, for the whole file): a finding, a comment, a composer. */
export type Note = {
  line: number | null;
  node: Node;
  /** One line standing in for it when its line is in the diff but not drawn now. */
  summary: () => Node;
};

/** Where each note goes, given which lines are drawn (`isDrawn`) and which exist at all (`inDiff`). */
export function layoutNotes(
  notes: readonly Note[],
  isDrawn: (line: number) => boolean,
  inDiff: (line: number) => boolean,
): {
  /** Above the rows: whole-file notes, and notes on a line the diff does not have. */
  top: Node[];
  byLine: Map<number, Node[]>;
  /** Notes whose line is in the diff but hidden, each with the line to show. */
  elsewhere: { line: number; summary: Node }[];
} {
  const top: Node[] = [];
  const byLine = new Map<number, Node[]>();
  const elsewhere: { line: number; summary: Node }[] = [];
  for (const { line, node, summary } of notes) {
    if (line === null) top.push(node);
    else if (isDrawn(line)) byLine.set(line, [...(byLine.get(line) ?? []), node]);
    else if (inDiff(line)) elsewhere.push({ line, summary: summary() });
    else top.push(h("p", { class: "muted small" }, `Line ${line} is not in this diff.`), node);
  }
  return { top, byLine, elsewhere };
}
