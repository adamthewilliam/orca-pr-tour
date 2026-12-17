// Questions about a PR, asked from its guide tab's Ask panel, about a selection or the PR as a
// whole: each one is a single read-only run of the reviewer's agent in the local clone, with
// the PR's files written to its own run folder (`.orca/pr-tour-runs/ask-<n>/`, beside any guide
// run of the same PR). One question per PR runs at a time. The thread is stored per PR; after
// every change the worker posts the PR's state (`ask.changed`), so the tab never has to ask.
import { AGENTS, runAgent } from "./agent";
import {
  ANSWER_MAX,
  fitTurns,
  QUESTION_MAX,
  type AskSelection,
  type AskState,
  type AskAgent,
  type AskComment,
  type AskProgress,
  type AskThread,
  type AskTurn,
} from "./ask-model";
import { placeComments, takeComments } from "./ask-comments";
import { buildAskPrompt } from "./ask-prompt";
import { emptyStream, keptSteps, readEvent, type StreamState } from "./ask-stream";
import type { FileDiff } from "./diff";
import { fail, message } from "./errors";
import { fetchPr, hasCommit, hidePrTourFolders, prFiles, prRefs, type Clone } from "./git";
import { watchGit } from "./git-guard";
import type { Draft, DraftComment } from "./review";
import { removeRunFiles, writeRunFiles, type RunFiles } from "./run-files";
import { SCHEMA_ID, type PrGuide } from "./schema";
import { findSecret } from "./secrets";
import type { Settings } from "./settings";
import type { Store, StoredGuide } from "./store";

/** Shown for a question whose run ended without an answer while no run was looking after it. */
const INTERRUPTED = "Stopped before it answered (PR Tour restarted).";
const STOPPED = "Stopped.";

export type AskService = {
  /** What the Ask tab shows for the PR. */
  get: (key: string) => Promise<AskState>;
  /** The selection the next question carries; null drops it. Tells the tab to open Ask. */
  attach: (key: string, selection: AskSelection | null) => Promise<AskState>;
  /** Stores the question with the attached selection and starts answering it. */
  /** With `agent`, the question goes to that agent and model instead of the settings'. */
  send: (key: string, question: string, agent: AskAgent | null) => Promise<AskState>;
  /** Stops the question being answered, if any, and answers once it has stopped. */
  stop: (key: string) => Promise<AskState>;
  /** Forgets the PR's thread; refused while a question is being answered. */
  clear: (key: string) => Promise<AskState>;
  /** Adds a comment an answer proposed to the review draft, where the worker placed it. */
  toReview: (key: string, turnId: string, commentId: string) => Promise<AskState>;
};

type Deps = {
  store: Store;
  settings: () => Pick<Settings, "harness" | "model" | "extraInstructions" | "askWeb">;
  requireGuide: (key: string) => Promise<StoredGuide>;
  /** The local clone of the guide's repository, or null when Orca has none. */
  cloneOf: (key: string, repo: string) => Promise<Clone | null>;
  /** Saves a review draft as the guide tab would (the queue row's pending count follows). */
  saveDraft: (key: string, draft: Draft) => Promise<void>;
  /** Tells the guide tabs a PR's Ask state; `focus` asks them to open Ask. */
  post: (state: AskState & { focus?: boolean }) => void;
  /** Tells the guide tabs what the agent has done so far on a question. */
  progress: (progress: AskProgress) => void;
  /** Tells an open guide tab the comments added to its draft. */
  added: (key: string, comments: DraftComment[]) => void;
  log: (text: string) => void;
  /** Aborted when the worker stops: a running question stops with it. */
  signal: AbortSignal;
};

type Running = { controller: AbortController; done: Promise<void> };

const newId = (prefix: string): string =>
  `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const isStop = (e: unknown): boolean =>
  typeof e === "object" && e !== null && (e as { code?: unknown }).code === "cancelled";

/** The guide commit and its base, in the clone; fetched when the clone lacks either. */
async function prepareCommits(clone: Clone, guide: PrGuide, signal: AbortSignal) {
  const { pr } = guide;
  const refs = { head: pr.commit, base: prRefs(pr.number).base };
  const present = async () =>
    (await hasCommit(clone.path, refs.head)) && (await hasCommit(clone.path, refs.base));
  if (await present()) return refs;
  await fetchPr(clone, pr.repo, { number: pr.number, baseRefName: pr.baseRef }, signal);
  if (await present()) return refs;
  throw new Error(
    `The guide's commit ${pr.commit.slice(0, 7)} is no longer on GitHub (force-pushed?). Regenerate the guide, then ask again.`,
  );
}

/** The answer as kept: the comments it proposed taken out of its text and placed on the PR. */
function keptAnswer(
  deps: Deps,
  guide: PrGuide,
  turnId: string,
  text: string,
): Pick<AskTurn, "answer" | "comments"> {
  const { answer: rest, proposed } = takeComments(text);
  const comments = placeComments(guide, proposed, () => newId("c"));
  if (proposed.length > comments.length)
    deps.log(
      `${turnId}: dropped ${proposed.length - comments.length} comment(s) on files the PR doesn't change`,
    );
  return {
    answer: (rest || (comments.length ? "Proposed comments:" : text)).slice(0, ANSWER_MAX),
    ...(comments.length ? { comments } : {}),
  };
}

/**
 * The agent run itself, reporting what it does as it goes; what it reads shows as the PR path it
 * holds, relative to the clone. A run that changed the clone's git config or hooks keeps nothing
 * (GitTampered).
 */
async function askAgent(
  input: { clone: Clone; run: RunFiles; agent: AskAgent; prompt: string; web: boolean },
  signal: AbortSignal,
  report: (s: StreamState) => void,
) {
  const { clone, run, prompt } = input;
  const { harness, model, effort = "" } = input.agent;
  const stream = emptyStream();
  const label = (path: string) => {
    const rel = path.startsWith(`${clone.path}/`) ? path.slice(clone.path.length + 1) : path;
    return run.byPrepared.get(rel) ?? rel;
  };
  const reply = await watchGit(clone.path, () =>
    runAgent(harness, model, prompt, clone.path, signal, {
      effort,
      web: input.web,
      onEvent: (event) => {
        readEvent(stream, event, label);
        report(stream);
      },
    }),
  );
  return { reply, steps: keptSteps(stream) };
}

/** What is kept may be quoted into a review: no credentials, unless the PR or question has them. */
function refuseSecrets(text: string, known: readonly string[]): void {
  const secret = findSecret(text, known.join("\n"));
  if (secret) throw new Error(`The answer holds what looks like ${secret}, so it was not kept.`);
}

/** The question's prompt, and whether the agent may use the web, from the settings. */
function promptFor(
  deps: Deps,
  input: { guide: PrGuide; turn: AskTurn; earlier: AskTurn[]; agent: AskAgent },
  files: readonly FileDiff[],
  run: RunFiles,
): { prompt: string; web: boolean } {
  const { askWeb, extraInstructions } = deps.settings();
  const web = askWeb && input.agent.harness === "claude";
  const prompt = buildAskPrompt({
    guide: input.guide,
    turn: input.turn,
    earlier: input.earlier,
    files,
    run,
    maxBytes: AGENTS[input.agent.harness].maxPromptBytes,
    web,
    extra: extraInstructions,
  });
  return { prompt, web };
}

/** One question's answer: the run folder written, the agent asked, the folder removed again. */
async function answer(
  deps: Deps,
  input: { guide: PrGuide; clone: Clone; turn: AskTurn; earlier: AskTurn[]; agent: AskAgent },
  signal: AbortSignal,
  report: (s: StreamState) => void,
): Promise<Pick<AskTurn, "answer" | "usage" | "comments" | "steps">> {
  const { guide, clone, turn } = input;
  const name = `ask-${guide.pr.number}`;
  const refs = await prepareCommits(clone, guide, signal);
  const { files } = await prFiles(clone.path, refs);
  await hidePrTourFolders(clone.path).catch((e: unknown) =>
    deps.log(`could not add PR Tour's folders to git's exclude list: ${message(e)}`),
  );
  try {
    const skipped = new Set((guide.skipped ?? []).map((f) => f.path));
    const at = { cwd: clone.path, pr: guide.pr.number, name, headRef: refs.head };
    const run = await writeRunFiles({ ...at, files, outside: files, skipped });
    const { prompt, web } = promptFor(deps, input, files, run);
    const { reply, steps } = await askAgent(
      { clone, run, agent: input.agent, prompt, web },
      signal,
      report,
    );
    const text = reply.text.trim();
    if (!text) throw new Error("The agent gave no answer.");
    refuseSecrets(text, [
      turn.question,
      turn.selection?.text ?? "",
      ...files.map((f) => f.text),
      ...run.heads,
    ]);
    return {
      ...keptAnswer(deps, guide, turn.id, text),
      ...(reply.usage ? { usage: reply.usage } : {}),
      ...(steps.length ? { steps } : {}),
    };
  } finally {
    await removeRunFiles(clone.path, guide.pr.number, name).catch((e: unknown) =>
      deps.log(`${turn.id}: could not remove the run's files: ${message(e)}`),
    );
  }
}

/** The service's state: what it was given, the question running and the selection per PR. */
type Ctx = {
  deps: Deps;
  running: Map<string, Running>;
  attached: Map<string, AskSelection>;
  /** What the agent has done so far on the question running, per PR. */
  live: Map<string, AskProgress>;
};

/** How often progress is posted at most, so a fast stream doesn't flood the tabs. */
const PROGRESS_MS = 150;

/** Keeps a run's progress and posts it, at most every PROGRESS_MS. */
function reporter(c: Ctx, key: string, turnId: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    const live = c.live.get(key);
    if (live) c.deps.progress(live);
  };
  return {
    report: (s: StreamState) => {
      c.live.set(key, { key, turnId, steps: s.steps.map((x) => ({ ...x })), draft: s.draft });
      timer ??= setTimeout(flush, PROGRESS_MS);
    },
    end: () => {
      clearTimeout(timer);
      c.live.delete(key);
    },
  };
}

/** The thread as stored; a turn left unanswered by a restart says so. */
async function threadOf(c: Ctx, key: string): Promise<AskThread> {
  const turns = await c.deps.store.ask(key);
  if (c.running.has(key)) return { turns, running: true };
  return {
    turns: turns.map((t) =>
      t.answer === null && t.error === null ? { ...t, error: INTERRUPTED } : t,
    ),
    running: false,
  };
}

/** A comment of the draft that holds this proposed comment. */
const holds = (d: DraftComment, c: AskComment): boolean => d.path === c.path && d.body === c.body;

async function stateOf(c: Ctx, key: string): Promise<AskState> {
  const thread = await threadOf(c, key);
  const stored = await c.deps.store.guide(key);
  const guide = stored?.schema === SCHEMA_ID ? stored : null;
  const draft = guide ? await c.deps.store.draft(key, guide.pr.commit) : null;
  return {
    key,
    title: guide?.title ?? null,
    commit: guide?.pr.commit ?? null,
    thread,
    attached: c.attached.get(key) ?? null,
    progress: c.live.get(key) ?? null,
    agent: { harness: c.deps.settings().harness, model: c.deps.settings().model },
    inReview: thread.turns
      .flatMap((t) => t.comments ?? [])
      .filter((p) => draft?.comments.some((d) => holds(d, p)))
      .map((p) => p.id),
  };
}

/** Posts the PR's state to the panels; a failure to read it is only logged. */
async function publish(c: Ctx, key: string, focus = false): Promise<AskState> {
  const state = await stateOf(c, key);
  c.deps.post(focus ? { ...state, focus } : state);
  return state;
}

/** Stores what became of one turn, leaving every other turn as stored now. */
async function settle(c: Ctx, key: string, id: string, patch: Partial<AskTurn>): Promise<void> {
  const turns = await c.deps.store.ask(key);
  await c.deps.store.setAsk(
    key,
    turns.map((t) => (t.id === id ? { ...t, ...patch } : t)),
  );
}

/** Starts answering `turn`; its outcome is stored and posted when the run ends, however it ends. */
function start(c: Ctx, key: string, input: Parameters<typeof answer>[1]): void {
  const { deps } = c;
  const { turn } = input;
  const controller = new AbortController();
  const signal = AbortSignal.any([deps.signal, controller.signal]);
  const started = Date.now();
  const live = reporter(c, key, turn.id);
  const done = answer(deps, input, signal, live.report)
    .then(
      (answered) => {
        deps.log(`${key}: answered ${turn.id} in ${Math.round((Date.now() - started) / 1000)} s`);
        return settle(c, key, turn.id, { ...answered, error: null });
      },
      (e: unknown) => {
        const why = isStop(e) || signal.aborted ? STOPPED : message(e);
        deps.log(`${key}: ${turn.id} has no answer: ${why}`);
        return settle(c, key, turn.id, { answer: null, error: why });
      },
    )
    .finally(() => {
      live.end();
      c.running.delete(key);
    })
    .then(() => publish(c, key))
    .then(
      () => undefined,
      (e: unknown) => deps.log(`${key}: could not store the answer: ${message(e)}`),
    );
  c.running.set(key, { controller, done });
}

/** The PR's guide, in the current shape; refused with the reason when there is none. */
async function guideOf(c: Ctx, key: string): Promise<PrGuide> {
  const stored = await c.deps.requireGuide(key);
  if (stored.schema !== SCHEMA_ID)
    throw fail(
      "unavailable",
      "This guide was made by an older version; regenerate it to ask about it",
    );
  return stored;
}

async function send(
  c: Ctx,
  key: string,
  questionIn: string,
  picked: AskAgent | null,
): Promise<AskState> {
  const question = questionIn.trim();
  if (!question) throw fail("invalid", "Type a question first");
  if (question.length > QUESTION_MAX)
    throw fail(
      "invalid",
      `Keep the question under ${QUESTION_MAX.toLocaleString("en-US")} characters`,
    );
  if (c.running.has(key))
    throw fail("conflict", "Wait for the answer, or stop it, before asking again");
  const guide = await guideOf(c, key);
  const { harness, model } = c.deps.settings();
  const agent = picked ?? { harness, model };
  const clone = await c.deps.cloneOf(key, guide.pr.repo);
  if (!clone) throw fail("unavailable", `No local clone of ${guide.pr.repo} in Orca`);
  const turn: AskTurn = {
    id: newId("q"),
    question,
    selection: c.attached.get(key) ?? null,
    commit: guide.pr.commit,
    askedAt: new Date().toISOString(),
    answer: null,
    error: null,
    harness: agent.harness,
    model: agent.model,
    ...(agent.effort ? { effort: agent.effort } : {}),
  };
  const earlier = await c.deps.store.ask(key);
  await c.deps.store.setAsk(key, fitTurns([...earlier, turn]));
  c.attached.delete(key);
  start(c, key, { guide, clone, turn, earlier, agent });
  return publish(c, key);
}

async function toReview(c: Ctx, key: string, turnId: string, commentId: string): Promise<AskState> {
  const guide = await guideOf(c, key);
  const turn = (await c.deps.store.ask(key)).find((t) => t.id === turnId);
  const proposed = turn?.comments?.find((p) => p.id === commentId);
  if (!turn || !proposed) throw fail("conflict", "That comment is no longer in the thread");
  if (turn.commit !== guide.pr.commit)
    throw fail("conflict", "That comment is about an older commit; ask again on this one");
  const draft = await c.deps.store.draft(key, guide.pr.commit);
  if (draft.comments.some((d) => holds(d, proposed))) return stateOf(c, key);
  const comment: DraftComment = {
    id: newId("c"),
    path: proposed.path,
    line: proposed.line,
    ...(proposed.startLine === undefined ? {} : { startLine: proposed.startLine }),
    body: proposed.body,
    source: "manual",
  };
  await c.deps.saveDraft(key, { ...draft, comments: [...draft.comments, comment] });
  c.deps.added(key, [comment]);
  return publish(c, key);
}

export function createAsk(deps: Deps): AskService {
  const c: Ctx = { deps, running: new Map(), attached: new Map(), live: new Map() };
  return {
    get: (key) => stateOf(c, key),
    attach: (key, selection) => {
      if (selection) c.attached.set(key, selection);
      else c.attached.delete(key);
      return publish(c, key, selection !== null);
    },
    send: (key, question, agent) => send(c, key, question, agent),
    async stop(key) {
      const run = c.running.get(key);
      if (run) {
        run.controller.abort();
        await run.done;
      }
      return stateOf(c, key);
    },
    async clear(key) {
      if (c.running.has(key))
        throw fail("conflict", "Stop the question being answered before clearing");
      await deps.store.deleteAsk(key);
      return publish(c, key);
    },
    toReview: (key, turnId, commentId) => toReview(c, key, turnId, commentId),
  };
}
