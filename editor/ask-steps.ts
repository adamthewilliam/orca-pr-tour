// What the agent did on the way to an answer, as a chat UI shows it: its reasoning (folded, the
// one being written open), each tool call with what it read or searched, and what it said
// between calls. While a question runs this is drawn live; afterwards it folds into one line
// ("Read 4 files, searched 2 times") above the answer.
import type { AskStep } from "../src/ask-model";
import { h } from "./dom";
import { iconOf, type ICONS } from "./icons";

/** Which reasoning blocks the reviewer opened or closed, kept across redraws. */
export type Folds = {
  isOpen: (id: string) => boolean | undefined;
  set: (id: string, open: boolean) => void;
};

const TOOL_ICON: Record<string, keyof typeof ICONS> = {
  Read: "file",
  Grep: "search",
  Glob: "folder",
  WebSearch: "search",
  WebFetch: "file",
};
const TOOL_VERB: Record<string, string> = {
  Read: "Read",
  Grep: "Searched",
  Glob: "Listed",
  WebSearch: "Searched the web",
  WebFetch: "Fetched",
};

/** A fold that remembers being opened or closed under `id`; `open` until then. */
function fold(id: string, folds: Folds, open: boolean, summary: Node[], body: Node): HTMLElement {
  const d = h("details", { class: "ac-fold" }, h("summary", {}, ...summary), body);
  d.open = folds.isOpen(id) ?? open;
  d.addEventListener("toggle", () => folds.set(id, d.open));
  return d;
}

function stepNode(step: AskStep, id: string, live: boolean, folds: Folds): HTMLElement {
  if (step.kind === "tool")
    return h(
      "div",
      { class: "ac-step ac-tool-call" },
      iconOf(TOOL_ICON[step.name] ?? "tool"),
      h("span", { class: "ac-tool-name" }, TOOL_VERB[step.name] ?? step.name),
      step.detail ? h("span", { class: "ac-tool-detail" }, step.detail) : null,
    );
  if (step.kind === "text") return h("p", { class: "ac-step ac-said" }, step.text);
  const label = h("span", { class: live ? "ac-shimmer" : "" }, live ? "Thinking" : "Thought");
  return fold(id, folds, live, [label], h("p", { class: "ac-think-text" }, step.text));
}

/** The steps as a list; the last reasoning block is open while it is being written. */
export function stepsNode(
  steps: readonly AskStep[],
  turnId: string,
  live: boolean,
  folds: Folds,
): HTMLElement {
  return h(
    "div",
    { class: "ac-steps" },
    ...steps.map((s, i) => stepNode(s, `${turnId}:${i}`, live && i === steps.length - 1, folds)),
  );
}

/** "Read 4 files, searched 2 times": the steps of a finished answer in one line. */
export function stepsSummary(steps: readonly AskStep[]): string {
  const count = (name: string) => steps.filter((s) => s.kind === "tool" && s.name === name).length;
  const reads = count("Read");
  const searches = count("Grep") + count("Glob");
  const web = count("WebSearch") + count("WebFetch");
  const other = steps.filter((s) => s.kind === "tool" && !TOOL_VERB[s.name]).length;
  const parts = [
    reads ? `read ${reads} file${reads === 1 ? "" : "s"}` : "",
    searches ? `searched ${searches} time${searches === 1 ? "" : "s"}` : "",
    web ? `${web} web lookup${web === 1 ? "" : "s"}` : "",
    other ? `${other} other tool call${other === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  const text = parts.length ? parts.join(", ") : "thought it through";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A finished answer's steps, folded into their summary. */
export function workedNode(steps: readonly AskStep[], turnId: string, folds: Folds): HTMLElement {
  return fold(
    `${turnId}:worked`,
    folds,
    false,
    [h("span", {}, stepsSummary(steps))],
    stepsNode(steps, turnId, false, folds),
  );
}

/** Before the first step: one shimmering word, no timer. */
export const waitingNode = (label: string): HTMLElement =>
  h("p", { class: "ac-step" }, h("span", { class: "ac-shimmer" }, label));
