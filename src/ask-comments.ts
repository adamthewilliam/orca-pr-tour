// Review comments an answer proposes. The agent runs read-only and cannot add a comment itself, so
// the prompt asks it to write each one as a `<review_comment>` block; the worker takes the blocks
// out of the answer, keeps those on a file the PR changes, and places each on its lines when
// GitHub takes a comment there, else on the whole file. The guide tab shows each as a card with
// Add to review.
import { COMMENT_MAX, COMMENTS_MAX, type AskComment } from "./ask-model";
import { inRanges } from "./diff";
import { rangeProblem } from "./review";
import type { PrGuide } from "./schema";

/** What the prompt asks for; the worker reads exactly this back. */
export const COMMENT_FORMAT = [
  '<review_comment path="src/example.ts" line="42">',
  "The comment, written as the reviewer would post it.",
  "</review_comment>",
].join("\n");

/** A block as the agent wrote it, before it is checked against the PR. */
export type ProposedComment = {
  path: string;
  line: number | null;
  startLine: number | null;
  body: string;
};

const BLOCK = /<review_comment\b([^>]*)>([\s\S]*?)<\/review_comment>/g;
const ATTR = /([a-z_]+)\s*=\s*"([^"]*)"/g;

const lineOf = (v: string | undefined): number | null => {
  const n = Number(v);
  return v !== undefined && Number.isInteger(n) && n > 0 ? n : null;
};

/** The answer without its comment blocks, and the blocks it held, in order. */
export function takeComments(text: string): { answer: string; proposed: ProposedComment[] } {
  const proposed: ProposedComment[] = [];
  const answer = text.replace(BLOCK, (_, attrs: string, body: string) => {
    const a = new Map(Array.from(attrs.matchAll(ATTR), (m) => [m[1] ?? "", m[2] ?? ""]));
    const path = (a.get("path") ?? "").trim();
    const content = body.trim();
    if (path && content)
      proposed.push({
        path,
        line: lineOf(a.get("line")),
        startLine: lineOf(a.get("start_line")),
        body: content.slice(0, COMMENT_MAX),
      });
    return "";
  });
  return { answer: answer.replace(/\n{3,}/g, "\n\n").trim(), proposed };
}

/**
 * The proposals placed on the PR at the guide's commit: a file it doesn't change is dropped, a
 * line GitHub won't take a comment on makes it a comment on the file, a range that crosses lines
 * it won't take keeps only the last line.
 */
export function placeComments(
  guide: PrGuide,
  proposed: readonly ProposedComment[],
  newId: () => string,
): AskComment[] {
  const canComment = (path: string, line: number) => inRanges(guide.commentable[path] ?? [], line);
  return proposed
    .filter((p) => guide.files.some((f) => f.path === p.path))
    .slice(0, COMMENTS_MAX)
    .map((p) => {
      const line = p.line !== null && canComment(p.path, p.line) ? p.line : null;
      const first = p.startLine;
      const range =
        line !== null &&
        first !== null &&
        first < line &&
        rangeProblem(canComment, p.path, first, line) === null;
      return {
        id: newId(),
        path: p.path,
        line,
        ...(range ? { startLine: first } : {}),
        body: p.body,
      };
    });
}
