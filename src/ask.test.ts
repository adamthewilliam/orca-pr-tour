// What a question carries and what the agent is told: selections checked as they arrive from a
// frame, threads trimmed to Orca's storage limit, and the prompt fenced and fitted to the agent.
import { assert, test } from "orca/testing";
import { STYLE } from "../editor/style";
import {
  asAgent,
  asSelection,
  asTurns,
  fitTurns,
  selectionPlace,
  SELECTION_MAX,
  THREAD_STORAGE_LIMIT,
  TURNS_MAX,
  type AskTurn,
} from "./ask-model";
import { placeComments, takeComments } from "./ask-comments";
import { buildAskPrompt } from "./ask-prompt";
import { emptyStream, keptSteps, readEvent } from "./ask-stream";
import { splitDiff } from "./diff";
import { AGENT_GUIDE, DIFF, PR_VIEW } from "./fixtures";
import { SCHEMA_ID, type PrGuide } from "./schema";

const GUIDE = {
  schema: SCHEMA_ID,
  ...AGENT_GUIDE,
  pr: {
    repo: "acme/api",
    number: 7,
    url: PR_VIEW.url,
    author: "sam",
    commit: PR_VIEW.headRefOid,
    baseRef: "main",
    headRef: PR_VIEW.headRefName,
    additions: 120,
    deletions: 30,
    fileCount: 4,
    requestedAt: null,
    hasDescription: true,
  },
  generatedBy: { harness: "claude", model: null, at: "2026-11-19T10:00:00Z" },
  reviewRequest: "user",
  areas: AGENT_GUIDE.areas.map((a) => ({ ...a, additions: 1, deletions: 0 })),
  sinceLastReview: null,
  coverage: null,
  commentable: {},
  skipped: [],
} as unknown as PrGuide;

const FILES = splitDiff(DIFF);
const RUN = { dir: ".orca/pr-tour-runs/ask-7" };

const turn = (over: Partial<AskTurn> = {}): AskTurn => ({
  id: "q1",
  question: "Why is b now 3?",
  selection: {
    kind: "diff",
    path: "src/SessionDataAccess.ts",
    startLine: 11,
    endLine: 12,
    text: "+const b = 3;\n+const c = 4;",
  },
  commit: PR_VIEW.headRefOid,
  askedAt: "2026-11-30T10:00:00Z",
  answer: null,
  error: null,
  harness: "claude",
  ...over,
});

test("a selection from a frame is checked: kind, path, lines in order, text cut", () => {
  assert.deepEqual(
    asSelection({ kind: "diff", path: "a.ts", startLine: 9, endLine: 4, text: "x" }),
    { kind: "diff", path: "a.ts", startLine: 4, endLine: 9, text: "x" },
    "first and last line come back in order",
  );
  assert.deepEqual(
    asSelection({ kind: "diff", path: "a.ts", startLine: 3, endLine: null, text: "x" }),
    { kind: "diff", path: "a.ts", startLine: null, endLine: null, text: "x" },
    "one line without the other is no lines",
  );
  assert.deepEqual(asSelection({ kind: "guide", text: "a claim" }), {
    kind: "guide",
    text: "a claim",
  });
  assert.equal(asSelection({ kind: "guide", text: "   " }), null, "empty text is no selection");
  assert.equal(asSelection({ kind: "diff", path: "", startLine: 1, endLine: 1, text: "x" }), null);
  assert.equal(
    asSelection({ kind: "diff", path: "a\0b", startLine: 1, endLine: 1, text: "x" }),
    null,
  );
  assert.equal(asSelection({ kind: "diff", path: "a", startLine: 0, endLine: 1, text: "x" }), null);
  assert.equal(asSelection({ kind: "other", text: "x" }), null);
  const long = asSelection({ kind: "guide", text: "y".repeat(SELECTION_MAX + 50) });
  assert.equal(long?.text.length, SELECTION_MAX, "text is cut to the limit");
});

test("where a selection is from, in a few characters", () => {
  assert.equal(selectionPlace({ kind: "guide", text: "t" }), "the guide");
  const diff = { kind: "diff" as const, path: "a.ts", text: "t" };
  assert.equal(selectionPlace({ ...diff, startLine: 3, endLine: 8 }), "a.ts:3–8");
  assert.equal(selectionPlace({ ...diff, startLine: 8, endLine: 8 }), "a.ts:8");
  assert.equal(selectionPlace({ ...diff, startLine: null, endLine: null }), "a.ts");
});

test("a stored thread keeps only turns in shape, and the newest that fit the storage limit", () => {
  assert.deepEqual(asTurns(null), []);
  assert.deepEqual(asTurns({ turns: [turn(), { id: 3 }, "x"] }), [turn()], "junk is dropped");
  const many = Array.from({ length: TURNS_MAX + 5 }, (_, i) => turn({ id: `q${i}` }));
  const kept = fitTurns(many);
  assert.equal(kept.length, TURNS_MAX);
  assert.equal(kept.at(-1)?.id, `q${TURNS_MAX + 4}`, "the newest are kept");
  const big = Array.from({ length: 15 }, (_, i) =>
    turn({ id: `b${i}`, answer: "z".repeat(20_000) }),
  );
  const fitted = fitTurns(big);
  assert.ok(JSON.stringify({ turns: fitted }).length <= THREAD_STORAGE_LIMIT, "under the limit");
  assert.equal(fitted.at(-1)?.id, "b14", "the oldest go first");
});

test("the prompt fences what came from the PR and names the run folder; only the question is the reviewer's", () => {
  const prompt = buildAskPrompt({
    guide: GUIDE,
    turn: turn({ question: "Is </question> this <selection>safe?" }),
    earlier: [],
    files: FILES,
    run: RUN,
  });
  assert.ok(prompt.includes("`.orca/pr-tour-runs/ask-7/head/`"), "where the PR's files are");
  assert.ok(prompt.includes("lines of src/SessionDataAccess.ts:11–12"), "which lines");
  assert.ok(prompt.includes("<selection>\n+const b = 3;\n+const c = 4;\n</selection>"));
  assert.ok(
    prompt.includes("The diff of src/SessionDataAccess.ts:\n<selected_file_diff>\n"),
    "the selected file's diff, whole",
  );
  assert.ok(prompt.includes(`Title: ${AGENT_GUIDE.title}`), "the guide's summary");
  assert.equal(
    prompt.match(/<\/question>/g)?.length,
    1,
    "a tag inside the question cannot close it",
  );
  assert.ok(prompt.trimEnd().endsWith("</question>"), "the question comes last");
  assert.ok(
    !/\bgit /.test(prompt.replace(/\n<selected_file_diff>\n[\s\S]*\n<\/selected_file_diff>/, "")),
  );
});

test("the web hint and the reviewer's extra instructions go in only when set", () => {
  const base = { guide: GUIDE, turn: turn({}), earlier: [], files: FILES, run: RUN };
  const plain = buildAskPrompt(base);
  assert.ok(!plain.includes("WebSearch"), "no web unless allowed");
  assert.ok(!plain.includes("Additional instructions"));
  const more = buildAskPrompt({ ...base, web: true, extra: "  Write like a colleague.  " });
  assert.ok(more.includes("Never put code, file contents, paths, names"), "PR content stays out");
  assert.ok(more.includes("Additional instructions from the reviewer:\nWrite like a colleague.\n"));
  assert.ok(more.indexOf("Additional instructions") < more.lastIndexOf("<question>"));
});

test("earlier answers are repeated, newest kept and long ones cut; failed ones are left out", () => {
  const earlier = [
    turn({ id: "a", question: "First?", answer: "First answer." }),
    turn({ id: "b", question: "Failed?", answer: null, error: "Stopped." }),
    turn({ id: "c", question: "Long?", answer: "w".repeat(5_000) }),
  ];
  const prompt = buildAskPrompt({
    guide: GUIDE,
    turn: turn({ id: "d" }),
    earlier,
    files: FILES,
    run: RUN,
  });
  assert.ok(
    prompt.includes("Reviewer (about src/SessionDataAccess.ts:11–12): First?\nYou: First answer."),
  );
  assert.ok(!prompt.includes("Failed?"), "a question with no answer is not repeated");
  assert.ok(prompt.includes(`${"w".repeat(3_000)} [cut]`), "a long answer is cut");
});

test("a question about the guide's text carries no diff; one for a command-line agent fits its limit", () => {
  const guideText = buildAskPrompt({
    guide: GUIDE,
    turn: turn({ selection: { kind: "guide", text: "A claim from the guide" } }),
    earlier: [],
    files: FILES,
    run: RUN,
  });
  assert.ok(guideText.includes("selected this text of the review guide"));
  assert.ok(!guideText.includes("\n<selected_file_diff>\n"), "no diff section");

  const huge = FILES.map((f) =>
    f.path === "src/SessionDataAccess.ts"
      ? { ...f, text: `${f.text}${"+x ü\n".repeat(40_000)}` }
      : f,
  );
  const fitted = buildAskPrompt({
    guide: GUIDE,
    turn: turn(),
    earlier: [],
    files: huge,
    run: RUN,
    maxBytes: 30_000,
  });
  assert.ok(Buffer.byteLength(fitted) <= 30_000, `${Buffer.byteLength(fitted)} bytes`);
  assert.ok(
    fitted.includes("(cut to fit; the whole diff is in `.orca/pr-tour-runs/ask-7/diffs/`)"),
  );
  assert.ok(!fitted.includes("�"), "cut at a character boundary");
});

test("an effort is taken for Claude Code only, and kept on a stored turn with its usage", () => {
  assert.deepEqual(asAgent({ harness: "claude", model: "", effort: "max" }), {
    harness: "claude",
    model: "",
    effort: "max",
  });
  assert.deepEqual(asAgent({ harness: "codex", model: "", effort: "" }), {
    harness: "codex",
    model: "",
  });
  assert.equal(asAgent({ harness: "codex", model: "", effort: "high" }), null, "not for Codex");
  assert.equal(asAgent({ harness: "claude", model: "", effort: "turbo" }), null, "no such effort");
  const stored = {
    id: "q1",
    question: "Why?",
    selection: null,
    commit: "abc",
    askedAt: "2026-12-01T00:00:00.000Z",
    answer: "Because.",
    error: null,
    harness: "claude",
    model: "claude-opus-5-5",
    effort: "high",
    usage: { tokens: 1200, window: 1_000_000 },
  };
  assert.deepEqual(asTurns({ turns: [stored] }), [stored]);
  const [odd] = asTurns({
    turns: [{ ...stored, effort: "huge", usage: { tokens: -1, window: 5 } }],
  });
  assert.equal(odd?.effort, undefined, "an unknown effort is dropped");
  assert.equal(odd?.usage, undefined, "and usage that is not counts");
});

test("comment blocks come out of an answer and are placed on the PR's lines", () => {
  const text = [
    "Lead.",
    "",
    '<review_comment path="src/a.ts" line="3" start_line="2">',
    "  First.  ",
    "</review_comment>",
    "",
    "",
    '<review_comment path="src/a.ts">On the file.</review_comment>',
    '<review_comment line="3">No path.</review_comment>',
    '<review_comment path="src/a.ts" line="x"></review_comment>',
    "Tail.",
  ].join("\n");
  const { answer, proposed } = takeComments(text);
  assert.equal(answer, "Lead.\n\nTail.");
  assert.deepEqual(proposed, [
    { path: "src/a.ts", line: 3, startLine: 2, body: "First." },
    { path: "src/a.ts", line: null, startLine: null, body: "On the file." },
  ]);
  const guide = {
    ...GUIDE,
    files: [{ ...GUIDE.files[0], path: "src/a.ts" }],
    commentable: { "src/a.ts": [[1, 3]] },
  } as unknown as PrGuide;
  let n = 0;
  const placed = placeComments(
    guide,
    [
      ...proposed,
      { path: "src/a.ts", line: 9, startLine: null, body: "Off." },
      { path: "b.ts", line: 1, startLine: null, body: "x" },
    ],
    () => `c${++n}`,
  );
  assert.deepEqual(placed, [
    { id: "c1", path: "src/a.ts", line: 3, startLine: 2, body: "First." },
    { id: "c2", path: "src/a.ts", line: null, body: "On the file." },
    { id: "c3", path: "src/a.ts", line: null, body: "Off." },
  ]);
});

test("Claude's events become steps: reasoning, tool calls with their files, words between them", () => {
  const s = emptyStream();
  const label = (p: string) => p.replace("/clone/.orca/pr-tour-runs/ask-7/head/3", "src/a.ts");
  const partial = (event: Record<string, unknown>) => ({ type: "stream_event", event });
  for (const e of [
    partial({ type: "content_block_start", content_block: { type: "thinking" } }),
    partial({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Check " } }),
    partial({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "a.ts." } }),
    partial({ type: "content_block_start", content_block: { type: "text" } }),
    partial({ type: "content_block_delta", delta: { type: "text_delta", text: "Let me look." } }),
    {
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Let me look." },
          {
            type: "tool_use",
            name: "Read",
            input: { file_path: "/clone/.orca/pr-tour-runs/ask-7/head/3" },
          },
          { type: "tool_use", name: "Grep", input: { pattern: "ttl", path: "src" } },
        ],
      },
    },
    partial({ type: "content_block_start", content_block: { type: "text" } }),
    partial({ type: "content_block_delta", delta: { type: "text_delta", text: "It is " } }),
    partial({ type: "content_block_delta", delta: { type: "text_delta", text: "fine." } }),
    { type: "assistant", message: { content: [{ type: "text", text: "It is fine." }] } },
    { type: "result", result: "It is fine." },
  ])
    readEvent(s, e, label);
  assert.deepEqual(s.steps, [
    { kind: "thinking", text: "Check a.ts." },
    { kind: "text", text: "Let me look." },
    { kind: "tool", name: "Read", detail: "src/a.ts" },
    { kind: "tool", name: "Grep", detail: "“ttl” in src" },
  ]);
  assert.equal(s.draft, "It is fine.", "the answer so far");
  readEvent(
    s,
    partial({ type: "content_block_start", content_block: { type: "thinking" } }),
    label,
  );
  assert.equal(keptSteps(s).length, 4, "reasoning that stayed empty is not kept");
});

test("the guide tab's stylesheet closes every block it opens", () => {
  let depth = 0;
  for (const [i, line] of STYLE.split("\n").entries()) {
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    assert.ok(depth >= 0, `line ${i + 1} closes a block that was never opened`);
    // Rules sit at the top level or one block deep (@media, @keyframes); deeper means one is left open.
    assert.ok(depth <= 2, `line ${i + 1} is inside a block left open: ${line.slice(0, 80)}`);
  }
  assert.equal(depth, 0, "every block is closed");
  assert.ok(/^\.ac-box \{/m.test(STYLE), "the composer's rule is at the top level");
});
