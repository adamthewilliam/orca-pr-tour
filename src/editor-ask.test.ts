// Runs the real guide tab (editor/main.ts) in a headless DOM and asks the agent about two lines of
// a stop's diff in its Ask panel: select them, Ask about this, pick a model, ask, read the answer,
// put it in the review. The worker is stood in by request answers and the events it would post.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { assert, test } from "orca/testing";
import type { AskState, AskTurn } from "./ask-model";
import { splitDiff } from "./diff";
import { fileDiffView } from "./diff-model";
import { AGENT_GUIDE, DIFF, PR_VIEW } from "./fixtures";
import { emptyDraft, type Draft } from "./review";
import { freshTour } from "./tour";

const commit = PR_VIEW.headRefOid;
const files = splitDiff(DIFF, { keepLockfiles: true });
const GUIDE = {
  schema: "prguide/v2",
  ...AGENT_GUIDE,
  pr: {
    repo: "acme/api",
    number: 7,
    url: PR_VIEW.url,
    author: "sam",
    commit,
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
  commentable: Object.fromEntries(files.map((f) => [f.path, [[1, 40]]])),
  skipped: [],
};

const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

/** Selects from the start of `first` to the end of `last`, as a drag across them would. */
function select(first: Node, last: Node): void {
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(last, last.childNodes.length);
  const sel = document.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

const KEY = "acme/api#7";
const SELECTION = {
  kind: "diff" as const,
  path: "src/SessionDataAccess.ts",
  startLine: 11,
  endLine: 12,
  text: "−const b = 2;\n+const b = 3;\n+const c = 4;",
};
const ANSWER = "It feeds `c`:\n\n- line 12 reads it\n- **nothing** else does";
const SETTINGS_AGENT = { harness: "claude" as const, model: "claude-opus-5-5" };
const EMPTY_STATE: AskState = {
  key: KEY,
  title: AGENT_GUIDE.title,
  commit,
  thread: { turns: [], running: false },
  attached: null,
  inReview: [],
  progress: null,
  agent: SETTINGS_AGENT,
};
const TURN: AskTurn = {
  id: "q1",
  question: "Why is b now 3?",
  selection: SELECTION,
  commit,
  askedAt: new Date().toISOString(),
  answer: null,
  error: null,
  harness: "claude",
  model: "claude-sonnet-5-5",
  effort: "high",
};

const PROPOSED = {
  id: "p1",
  path: "src/SessionDataAccess.ts",
  line: 12,
  startLine: 11,
  body: "Rename `c` to `ttl`.",
};

/** The stand-in worker: request answers, what it was asked, and the events it can post. */
function standIn(draftRef: { draft: Draft }) {
  const asked: { name: string; input: unknown }[] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  const storage = new Map<string, unknown>();
  let state = EMPTY_STATE;
  const answers: Record<string, (input: never) => unknown> = {
    "review.get": () => ({ draft: draftRef.draft, canApprove: true, head: commit }),
    "review.save": (input: { draft: Draft }) => {
      draftRef.draft = input.draft;
      return { saved: true };
    },
    "diff.get": (input: { path: string }) =>
      fileDiffView(files.find((f) => f.path === input.path) ?? null, input.path, commit),
    "tour.get": () => freshTour(commit),
    "tour.save": () => ({ saved: true }),
    "ask.get": () => state,
    "ask.attach": (input: { selection: AskState["attached"] }) =>
      (state = { ...state, attached: input.selection }),
    "ask.send": () =>
      (state = { ...state, attached: null, thread: { running: true, turns: [TURN] } }),
    "ask.toReview": () => state,
  };
  const orca = {
    plugin: {
      request: async (name: string, input: never) => {
        asked.push({ name, input });
        const answer = answers[name];
        if (!answer) throw new Error(`no answer for ${name}`);
        return structuredClone(await answer(input));
      },
      on: (event: string, handler: (payload: unknown) => void) => {
        listeners.set(event, handler);
        return { dispose: () => listeners.delete(event) };
      },
    },
    storage: {
      get: async (key: string) => storage.get(key) ?? null,
      set: async (key: string, value: unknown) => void storage.set(key, value),
    },
    host: { has: () => false },
    on: () => undefined,
    shell: { openExternal: () => undefined },
    document: {
      session: () => Promise.resolve({ value: JSON.stringify(GUIDE), onReplace: () => undefined }),
    },
  };
  /** The worker posting an event, as `orca.panels.post` would. */
  const post = async (event: string, payload: unknown) => {
    if (event === "ask.changed") state = payload as AskState;
    listeners.get(event)?.(payload);
    await tick();
  };
  return {
    orca,
    asked,
    storage,
    post,
    last: (name: string) => asked.filter((a) => a.name === name).at(-1)?.input,
  };
}

const click = async (el: Element | null | undefined, what: string) => {
  assert.ok(el, what);
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  await tick();
};
const $ = (q: string) => document.querySelector<HTMLElement>(q);

test("selected lines are asked about in the tab's Ask panel, answered, and put in the review", async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  const ref = { draft: emptyDraft(commit) };
  const w = standIn(ref);
  Object.assign(globalThis, { orca: w.orca });
  window.scrollTo = () => undefined;
  try {
    await import("../editor/main.ts");
    await tick(150);
    assert.equal($(".ask-panel")?.hidden, true, "the panel starts closed");
    assert.equal($(".ask-launch")?.hidden, false, "with Ask in the corner");
    assert.deepEqual(w.last("ask.get"), { key: KEY });

    await click(
      Array.from(document.querySelectorAll("button")).find((b) =>
        (b.textContent ?? "").trim().startsWith("Start tour"),
      ),
      "Start tour",
    );
    await tick(100);
    const removed = $(".diff-view[data-path] .dl.k-del");
    const added = Array.from(document.querySelectorAll(".diff-view[data-path] .dl.k-add"));
    assert.ok(removed && added.length === 2, "stop 1 shows the changed lines");
    select(removed, added[1] as Node);
    await tick();
    await click($(".ask-sel:not([hidden])"), "Ask about this beside the selection");
    assert.equal($(".ask-panel")?.hidden, false, "Ask about this opens the panel");
    assert.deepEqual(w.last("ask.attach"), { key: KEY, selection: SELECTION });
    assert.equal($(".ac-chip span")?.textContent, "src/SessionDataAccess.ts:11–12", "as a chip");
    assert.deepEqual(w.storage.get("askOpen"), [KEY], "remembered open for this PR");
    $(".ac-resize")?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
    );
    await tick();
    assert.equal(w.storage.get("askWidth"), 300, "the width changes, no narrower than 300");
    assert.equal(document.documentElement.style.getPropertyValue("--ask-w"), "300px");

    // The model picker: the settings' agent until another is picked, Orca's list and effort.
    assert.equal($(".ac-model-text")?.textContent, "Opus 5.5");
    await click($(".ac-model"), "the model picker");
    const names = () =>
      Array.from(document.querySelectorAll(".ac-item-name")).map((n) => n.textContent);
    assert.deepEqual(names().slice(0, 6), [
      "Opus 5.5",
      "Opus 5.5",
      "Fable 5.2",
      "Sonnet 5.5",
      "Haiku 5.5",
      "Fable 5.1",
    ]);
    assert.ok($('.ac-item[aria-selected="true"] .ac-check'), "the settings' row has the check");
    const search = document.querySelector<HTMLInputElement>(".ac-search-input");
    assert.ok(search);
    search.value = "sonn";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    assert.deepEqual(names(), ["Sonnet 5.5"], "the search keeps what matches");
    search.value = "gpt-5.2";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    assert.deepEqual(names(), ["Use “gpt-5.2”"], "a name nothing matches can be used as typed");
    search.value = "sonn";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const segs = () => Array.from(document.querySelectorAll<HTMLElement>(".ac-seg"));
    await click(
      segs().find((b) => b.textContent === "High"),
      "High effort",
    );
    assert.equal($(".ac-menu")?.hidden, false, "the menu stays open for the effort");
    await click($(".ac-item"), "Sonnet in the menu");
    assert.equal($(".ac-model-text")?.textContent, "Sonnet 5.5 · High");
    assert.equal($(".ac-menu")?.hidden, true, "the menu closes");
    assert.deepEqual(w.storage.get("askAgent"), {
      harness: "claude",
      model: "claude-sonnet-5-5",
      effort: "high",
    });

    const input = document.querySelector<HTMLTextAreaElement>(".ac-input");
    assert.ok(input);
    assert.equal(
      document.querySelector<HTMLButtonElement>(".ac-send")?.disabled,
      true,
      "nothing typed, nothing to send",
    );
    input.value = "Why is b now 3?";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await tick();
    assert.deepEqual(w.last("ask.send"), {
      key: KEY,
      question: "Why is b now 3?",
      agent: { harness: "claude", model: "claude-sonnet-5-5", effort: "high" },
    });
    assert.equal(input.value, "", "the text is emptied");
    assert.equal($(".ac-ring")?.hidden, true, "no ring before an answer reports usage");
    assert.equal($(".ac-live .ac-shimmer")?.textContent, "Thinking", "no timer, just Thinking");
    assert.equal($(".ac-send")?.getAttribute("aria-label"), "Stop", "send becomes Stop");

    // What the agent does shows as it goes: reasoning, tool calls, the answer being written.
    await w.post("ask.progress", {
      key: KEY,
      turnId: "q1",
      steps: [
        { kind: "thinking", text: "Where is b read?" },
        { kind: "tool", name: "Read", detail: "src/SessionDataAccess.ts" },
        { kind: "tool", name: "Grep", detail: "“b” in src" },
      ],
      draft: "Because `c`",
    });
    assert.deepEqual(
      Array.from(document.querySelectorAll(".ac-live .ac-tool-call")).map((n) => n.textContent),
      ["Readsrc/SessionDataAccess.ts", "Searched“b” in src"],
    );
    assert.equal($(".ac-live .ac-think-text")?.textContent, "Where is b read?");
    assert.equal($(".ac-live .ac-answer code")?.textContent, "c", "the answer as it is written");

    await w.post("ask.changed", {
      ...EMPTY_STATE,
      thread: {
        running: false,
        turns: [
          {
            ...TURN,
            answer: ANSWER,
            usage: { tokens: 240_000, window: 1_000_000 },
            comments: [PROPOSED],
            steps: [{ kind: "tool", name: "Read", detail: "src/SessionDataAccess.ts" }],
          },
        ],
      },
    });
    assert.equal($(".ac-ring")?.hidden, false, "the context ring shows the answer's usage");
    const worked = document.querySelector<HTMLDetailsElement>(".ac-turn > div > .ac-fold");
    assert.equal(worked?.querySelector("summary")?.textContent, "Read 1 file", "steps fold away");
    assert.equal(worked?.open, false);
    assert.equal(
      $(".ac-ring")?.getAttribute("aria-label"),
      "Context: 240k of 1M tokens (24%) in the last answer",
    );
    assert.equal($(".ac-ring-used")?.textContent, "240k/1M (24%)", "the hover card's figures");
    assert.equal($(".ac-ring-bar-fill")?.style.width, "24%");
    const md = $(".ac-answer");
    assert.equal(md?.querySelector("code")?.textContent, "c", "inline code, as text");
    assert.equal(md?.querySelectorAll("li").length, 2, "a list");
    assert.equal(md?.querySelector("strong")?.textContent, "nothing");
    assert.ok(
      $(".ac-meta")?.textContent?.includes("Sonnet 5.5 · High"),
      "who answered, and how hard",
    );

    await click(
      Array.from(document.querySelectorAll(".ac-act")).find(
        (b) => b.textContent === "Add to review",
      ),
      "Add to review",
    );
    assert.equal(
      $(".ac-comment-place")?.textContent,
      "src/SessionDataAccess.ts:11–12",
      "the proposed comment, as a card with where it goes",
    );
    assert.equal($(".ac-comment-body")?.textContent, "Rename c to ttl.", "as Markdown");
    assert.deepEqual(w.last("ask.toReview"), { key: KEY, turnId: "q1", commentId: "p1" });
    const comment = {
      id: "c-ask",
      path: "src/SessionDataAccess.ts",
      line: 12,
      startLine: 11,
      body: PROPOSED.body,
      source: "manual",
    };
    await w.post("review.added", { key: KEY, comments: [comment] });
    await w.post("review.added", { key: "acme/other#1", comments: [{ ...comment, id: "x" }] });
    await w.post("ask.changed", {
      ...EMPTY_STATE,
      thread: { running: false, turns: [{ ...TURN, answer: ANSWER, comments: [PROPOSED] }] },
      inReview: ["p1"],
    });
    await tick(400);
    assert.deepEqual(ref.draft.comments, [comment], "taken into the draft once, for this PR only");
    assert.equal(document.querySelectorAll('[data-comment="c-ask"]').length, 1, "as a card");
    assert.ok($(".ac-comment-foot")?.textContent?.includes("✓ In your review"));

    // Keys in the panel are its own: Esc closes it instead of leaving the stop.
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await tick();
    assert.equal($(".ask-panel")?.hidden, true, "Esc closes the panel");
    assert.equal($(".view-heading")?.textContent, AGENT_GUIDE.readingOrder[0]?.headline);
    assert.deepEqual(w.storage.get("askOpen"), [], "and it is remembered closed");
  } finally {
    await GlobalRegistrator.unregister();
  }
});
