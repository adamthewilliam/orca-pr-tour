// Claude Code's event stream (`--output-format stream-json --include-partial-messages`) read into
// what the Ask panel shows while a question is answered: reasoning as it is written, each tool
// call with what it read or searched, what the agent said between calls, and the answer so far.
import { STEP_TEXT_MAX, STEPS_MAX, type AskStep } from "./ask-model";
import { asList, asObj, asString, isObj } from "./json";

export type StreamState = {
  steps: AskStep[];
  /** Text of the message being written; an answer, unless a tool call follows it. */
  draft: string;
};

export const emptyStream = (): StreamState => ({ steps: [], draft: "" });

/** Shows a path the agent read as the PR path it holds, relative to the clone. */
export type PathLabel = (path: string) => string;

const cut = (text: string) => text.slice(0, STEP_TEXT_MAX);

/** What a tool call is about, in a few words: the file read, the pattern searched. */
export function toolDetail(name: string, input: Record<string, unknown>, label: PathLabel): string {
  const path = asString(input.file_path) || asString(input.path);
  const pattern = asString(input.pattern);
  if (name === "Read") return path ? label(path) : "";
  if (name === "Grep" || name === "Glob")
    return [pattern && `“${pattern}”`, path && `in ${label(path)}`].filter(Boolean).join(" ");
  const first = Object.values(input).find((v) => typeof v === "string");
  return typeof first === "string" ? first : "";
}

function push(s: StreamState, step: AskStep): void {
  if (s.steps.length < STEPS_MAX) s.steps.push(step);
}

/** A partial message's piece: reasoning or text as it is written. */
function onPartial(s: StreamState, event: Record<string, unknown>): void {
  const block = asObj(event.content_block);
  const delta = asObj(event.delta);
  if (event.type === "content_block_start" && block.type === "thinking")
    push(s, { kind: "thinking", text: "" });
  if (event.type === "content_block_start" && block.type === "text") s.draft = "";
  if (delta.type === "text_delta") s.draft = cut(s.draft + asString(delta.text));
  const last = s.steps.at(-1);
  if (delta.type === "thinking_delta" && last?.kind === "thinking")
    last.text = cut(last.text + asString(delta.thinking));
}

/** A whole assistant message: its tool calls; the text before them was said on the way. */
function onMessage(s: StreamState, message: Record<string, unknown>, label: PathLabel): void {
  const calls = asList(message.content).filter(
    (c): c is Record<string, unknown> => isObj(c) && c.type === "tool_use",
  );
  if (!calls.length) return;
  if (s.draft.trim()) push(s, { kind: "text", text: s.draft.trim() });
  s.draft = "";
  for (const c of calls) {
    const name = asString(c.name);
    push(s, { kind: "tool", name, detail: cut(toolDetail(name, asObj(c.input), label)) });
  }
}

/** The state after one event; events it doesn't know leave it as it was. */
export function readEvent(s: StreamState, event: Record<string, unknown>, label: PathLabel): void {
  if (event.type === "stream_event") onPartial(s, asObj(event.event));
  else if (event.type === "assistant") onMessage(s, asObj(event.message), label);
}

/** The steps as kept with the answer: reasoning that stayed empty left out. */
export const keptSteps = (s: StreamState): AskStep[] =>
  s.steps.filter((step) => step.kind === "tool" || step.text.trim());
