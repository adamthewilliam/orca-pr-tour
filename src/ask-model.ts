// Asking the agent about a PR from its guide tab: what a question carries, what is stored per PR,
// and the checks both sides run on it. No Node imports, so the guide tab reads it too;
// `src/ask.ts` runs the questions.
import { AGENT_IDS, type AgentId } from "./agent-names";
import { isObj } from "./json";

/** Characters of a question the worker accepts. */
export const QUESTION_MAX = 4_000;
/** Characters of selected text a question carries. */
export const SELECTION_MAX = 6_000;
/** Characters of an answer that are kept. */
export const ANSWER_MAX = 20_000;
/** Questions kept per PR; the oldest go first. */
export const TURNS_MAX = 20;
/** Review comments one answer may propose, and characters of each. */
export const COMMENTS_MAX = 5;
export const COMMENT_MAX = 4_000;
/** Orca refuses a storage value over 256 KiB; a thread is trimmed to stay well under it. */
export const THREAD_STORAGE_LIMIT = 200_000;

/**
 * What the reviewer had selected when they asked: lines of a changed file's diff, or text of the
 * guide itself (a finding, a stop's explanation, a claim).
 */
export type AskSelection =
  | {
      kind: "diff";
      path: string;
      /** PR-head lines the selection covers, first and last; null when it holds only removed lines. */
      startLine: number | null;
      endLine: number | null;
      text: string;
    }
  | { kind: "guide"; text: string };

/**
 * A review comment an answer proposes, placed by the worker: on `line` (and from `startLine`) when
 * GitHub takes a comment there at the guide's commit, else on the whole file (`line` null).
 */
export type AskComment = {
  id: string;
  path: string;
  line: number | null;
  startLine?: number;
  body: string;
};

/**
 * One thing the agent did on the way to its answer, as Claude Code reports it: its reasoning, a
 * tool it called (with what it read or searched), or what it said between tool calls.
 */
export type AskStep =
  | { kind: "thinking"; text: string }
  | { kind: "tool"; name: string; detail: string }
  | { kind: "text"; text: string };

/** Steps kept per answer, and characters of each step's text. */
export const STEPS_MAX = 60;
export const STEP_TEXT_MAX = 4_000;

/** What the agent has done so far on the question being answered, posted as it goes. */
export type AskProgress = {
  key: string;
  turnId: string;
  steps: AskStep[];
  /** The answer as written so far. */
  draft: string;
};

export type AskTurn = {
  id: string;
  question: string;
  selection: AskSelection | null;
  /** The guide commit the question was asked at; an answer about an older commit says so. */
  commit: string;
  /** ISO time the question was sent. */
  askedAt: string;
  /** The agent's reply as Markdown; null while it runs, or when it failed. */
  answer: string | null;
  /** Why there is no answer: the agent failed or was stopped; null otherwise. */
  error: string | null;
  /** The agent that answered (`src/agent-names.ts`). */
  harness: string;
  /** The model it was asked to use; empty for the agent's default. Absent in older threads. */
  model?: string;
  /** The effort it was asked for (Claude Code); absent for the default. */
  effort?: Effort;
  /** Context the answer took, when the agent's CLI reports it (Claude Code). */
  usage?: AskUsage;
  /** Review comments the answer proposes, taken out of its text. */
  comments?: AskComment[];
  /** What the agent did on the way, when its CLI reports it (Claude Code). */
  steps?: AskStep[];
};

/** How hard Claude Code thinks (`claude --effort`); empty for its default. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number] | "";

/**
 * The agent and model a question goes to: picked in the guide tab, else the settings'. `effort`
 * only applies to Claude Code; absent or empty for the agent's default.
 */
export type AskAgent = { harness: AgentId; model: string; effort?: Effort };

/** How full the agent's context was when it answered, from what its CLI reports. */
export type AskUsage = { tokens: number; window: number };

export type AskThread = {
  turns: AskTurn[];
  /** Whether a question is being answered now. */
  running: boolean;
};

/** What the guide tab's Ask panel shows for one PR; the worker posts it after every change. */
export type AskState = {
  key: string;
  /** The guide's title and commit, or null when the PR has no guide (nothing can be asked). */
  title: string | null;
  commit: string | null;
  thread: AskThread;
  /** The selection the next question is about, attached from the guide tab; null for none. */
  attached: AskSelection | null;
  /** Proposed comments (their ids) that are in the review draft. */
  inReview: string[];
  /** What the agent has done so far on the question running; null when none runs. */
  progress: AskProgress | null;
  /** The agent and model in Settings, which a question goes to unless the tab picks another. */
  agent: AskAgent;
};

const isString = (v: unknown): v is string => typeof v === "string";
const isLine = (v: unknown): v is number | null =>
  v === null || (typeof v === "number" && Number.isInteger(v) && v > 0);

/** A selection as sent or stored, or null when it is not one; text is cut to SELECTION_MAX. */
export function asSelection(v: unknown): AskSelection | null {
  if (!isObj(v) || !isString(v.text) || !v.text.trim()) return null;
  const text = v.text.slice(0, SELECTION_MAX);
  if (v.kind === "guide") return { kind: "guide", text };
  if (v.kind !== "diff" || !isString(v.path) || !v.path || v.path.includes("\0")) return null;
  if (!isLine(v.startLine) || !isLine(v.endLine)) return null;
  // Both or neither, first before last.
  const [startLine, endLine] =
    v.startLine === null || v.endLine === null
      ? [null, null]
      : [Math.min(v.startLine, v.endLine), Math.max(v.startLine, v.endLine)];
  return { kind: "diff", path: v.path, startLine, endLine, text };
}

/** A model name as an agent CLI takes it: letters, digits and `.`, `-`, `_`, `:`, `/`, `@`. */
const MODEL = /^[\w.:/@-]{0,80}$/;

/** An effort Claude Code takes, or "" for anything else (absent, unknown). */
export const asEffort = (v: unknown): Effort => EFFORTS.find((e) => e === v) ?? "";

/**
 * An agent and model as picked in the tab, or null when it is not one PR Tour can run. An effort
 * is kept for Claude Code only; any other value of it is refused.
 */
export function asAgent(v: unknown): AskAgent | null {
  if (!isObj(v) || typeof v.model !== "string" || !MODEL.test(v.model)) return null;
  const harness = AGENT_IDS.find((id) => id === v.harness);
  if (!harness) return null;
  if (v.effort === undefined || v.effort === "") return { harness, model: v.model };
  const effort = asEffort(v.effort);
  if (!effort || harness !== "claude") return null;
  return { harness, model: v.model, effort };
}

const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;

/** Usage as stored, or null when it is not two positive whole numbers. */
export function asUsage(v: unknown): AskUsage | null {
  if (!isObj(v)) return null;
  const { tokens, window } = v;
  return whole(tokens) && whole(window) ? { tokens, window } : null;
}

function asComment(v: unknown): AskComment | null {
  if (!isObj(v) || !isString(v.id) || !isString(v.path) || !isString(v.body)) return null;
  if (!(v.line === null || isLine(v.line))) return null;
  const line = v.line === null ? null : v.line;
  const start = isLine(v.startLine) && v.startLine !== null && line !== null && v.startLine < line;
  return {
    id: v.id,
    path: v.path,
    line,
    ...(start ? { startLine: Number(v.startLine) } : {}),
    body: v.body.slice(0, COMMENT_MAX),
  };
}

function asComments(v: unknown): AskComment[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((c) => {
    const comment = asComment(c);
    return comment ? [comment] : [];
  });
}

const cut = (t: string) => t.slice(0, STEP_TEXT_MAX);

function asStep(v: unknown): AskStep | null {
  if (!isObj(v)) return null;
  if ((v.kind === "thinking" || v.kind === "text") && isString(v.text))
    return { kind: v.kind, text: cut(v.text) };
  if (v.kind === "tool" && isString(v.name) && isString(v.detail))
    return { kind: "tool", name: v.name.slice(0, 80), detail: cut(v.detail) };
  return null;
}

/** Stored steps; anything not in this shape is dropped. */
export function asSteps(v: unknown): AskStep[] {
  if (!Array.isArray(v)) return [];
  return v
    .flatMap((s) => {
      const step = asStep(s);
      return step ? [step] : [];
    })
    .slice(0, STEPS_MAX);
}

function asTurn(v: unknown): AskTurn | null {
  if (!isObj(v)) return null;
  const { id, question, commit, askedAt, answer, error, harness } = v;
  if (!isString(id) || !isString(question) || !isString(commit) || !isString(askedAt)) return null;
  if (!(answer === null || isString(answer)) || !(error === null || isString(error))) return null;
  if (!isString(harness)) return null;
  const effort = asEffort(v.effort);
  const usage = asUsage(v.usage);
  const comments = asComments(v.comments).slice(0, COMMENTS_MAX);
  const steps = asSteps(v.steps);
  return {
    id,
    question,
    selection: v.selection === null ? null : asSelection(v.selection),
    commit,
    askedAt,
    answer,
    error,
    harness,
    ...(isString(v.model) ? { model: v.model } : {}),
    ...(effort ? { effort } : {}),
    ...(usage ? { usage } : {}),
    ...(comments.length ? { comments } : {}),
    ...(steps.length ? { steps } : {}),
  };
}

/** The stored turns of a PR's thread; anything not in this shape is dropped. */
export function asTurns(v: unknown): AskTurn[] {
  if (!isObj(v) || !Array.isArray(v.turns)) return [];
  return v.turns.flatMap((t) => {
    const turn = asTurn(t);
    return turn ? [turn] : [];
  });
}

/** The newest TURNS_MAX turns, dropping the oldest until the stored thread fits its limit. */
export function fitTurns(turns: readonly AskTurn[]): AskTurn[] {
  const kept = turns.slice(-TURNS_MAX);
  while (kept.length > 1 && JSON.stringify({ turns: kept }).length > THREAD_STORAGE_LIMIT)
    kept.shift();
  return kept;
}

/** "src/a.ts:12–18", "src/a.ts:12", "src/a.ts" or "the guide": where a selection is from. */
export function selectionPlace(s: AskSelection): string {
  if (s.kind === "guide") return "the guide";
  if (s.startLine === null || s.endLine === null) return s.path;
  return s.startLine === s.endLine
    ? `${s.path}:${s.endLine}`
    : `${s.path}:${s.startLine}–${s.endLine}`;
}

/** "src/a.ts:40–42", "src/a.ts:42" or "src/a.ts": where a comment goes. */
export function commentPlace(c: Pick<AskComment, "path" | "line" | "startLine">): string {
  if (c.line === null) return c.path;
  return c.startLine === undefined ? `${c.path}:${c.line}` : `${c.path}:${c.startLine}–${c.line}`;
}
