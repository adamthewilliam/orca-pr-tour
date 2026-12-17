// The Ask panel's elements, drawn after Orca's own chat: messages on the chat canvas (your
// questions as bubbles, answers as prose), and below them the composer, a lifted rounded box with
// the attached selection as a chip, the text, the model picker and the round send button.
// editor/ask.ts keeps the state and wires them; everything from a question or answer goes in as
// text nodes (answers through editor/markdown.ts).
import {
  commentPlace,
  QUESTION_MAX,
  selectionPlace,
  type AskComment,
  type AskProgress,
  type AskSelection,
  type AskTurn,
} from "../src/ask-model";
import { agentLabel, buildMenu, EFFORT_NAMES } from "./ask-picker";
import { stepsNode, waitingNode, workedNode, type Folds } from "./ask-steps";
import { h } from "./dom";
import { iconOf, ringOf } from "./icons";
import { markdown } from "./markdown";

/** The context ring, with the card that shows its figures on hover or focus. */
function ringNode() {
  const ring = ringOf();
  const ringBox = h("span", { class: "ac-ring", tabindex: "0", hidden: "" });
  const ringUsed = h("span", { class: "ac-ring-used" });
  const ringBar = h("span", { class: "ac-ring-bar-fill" });
  ringBox.append(
    ring.el,
    h(
      "span",
      { class: "ac-ring-tip", "aria-hidden": "true" },
      h("span", { class: "ac-ring-head" }, h("span", {}, "Context"), ringUsed),
      h("span", { class: "ac-ring-bar" }, ringBar),
    ),
  );
  return { ringBox, ringUsed, ringBar, setRing: ring.set };
}

/** The composer: chips, the text, and the bar with the model picker and send. */
function buildComposer() {
  const chips = h("div", { class: "ac-chips" });
  const input = h("textarea", {
    class: "ac-input",
    rows: "1",
    maxlength: String(QUESTION_MAX),
    "aria-label": "Your question",
    placeholder: "Ask about this PR, or what you selected",
  });
  const modelText = h("span", { class: "ac-model-text" });
  const model = h(
    "button",
    { type: "button", class: "ac-model", "aria-haspopup": "listbox", "aria-expanded": "false" },
    modelText,
    iconOf("down", "ac-chev"),
  );
  const picker = buildMenu();
  const { ringBox, ringUsed, ringBar, setRing } = ringNode();
  const send = h("button", { type: "button", class: "ac-send", "aria-label": "Ask" });
  const box = h(
    "div",
    { class: "ac-box" },
    chips,
    input,
    h(
      "div",
      { class: "ac-bar" },
      ringBox,
      h("div", { class: "ac-picker" }, model, picker.menu),
      send,
    ),
  );
  return {
    box,
    chips,
    input,
    model,
    modelText,
    ringBox,
    ringUsed,
    ringBar,
    setRing,
    send,
    ...picker,
  };
}

/** The whole panel, the floating launcher and the button beside a selection. */
export function buildPanel() {
  const composer = buildComposer();
  const clear = h("button", { type: "button", class: "ac-tool", "aria-label": "Clear" });
  clear.append(iconOf("trash"));
  const close = h("button", { type: "button", class: "ac-tool", "aria-label": "Close" });
  close.append(iconOf("close"));
  const number = h("span", { class: "ac-number" });
  const msgs = h("div", { class: "ac-msgs", role: "log", "aria-label": "Questions and answers" });
  const status = h("p", { class: "ac-status", role: "status" });
  const foot = h("p", { class: "ac-foot" });
  const resize = h("div", {
    class: "ac-resize",
    role: "separator",
    tabindex: "0",
    "aria-orientation": "vertical",
    "aria-label": "Resize the Ask panel",
  });
  const panel = h(
    "aside",
    { class: "ask-panel", "aria-labelledby": "ac-title", hidden: "" },
    resize,
    h(
      "header",
      { class: "ac-head" },
      h("h2", { class: "ac-title", id: "ac-title" }, "Ask ", number),
      h("div", { class: "ac-tools" }, clear, close),
    ),
    msgs,
    h("div", { class: "ac-dock" }, status, composer.box, foot),
  );
  const launcher = h("button", { type: "button", class: "ask-launch", hidden: "" }, "Ask");
  const selButton = h("button", { type: "button", class: "ask-sel", hidden: "" }, "Ask about this");
  return {
    panel,
    resize,
    launcher,
    selButton,
    clear,
    close,
    number,
    msgs,
    status,
    foot,
    ...composer,
  };
}

export type PanelParts = ReturnType<typeof buildPanel>;

/** The attached selection as a chip, like an attachment in Orca's composer, with × to drop it. */
export function chipNode(s: AskSelection, onRemove: () => void): HTMLElement {
  const remove = h("button", {
    type: "button",
    class: "ac-chip-x",
    "aria-label": "Don’t ask about the selection",
  });
  remove.append(iconOf("close"));
  remove.addEventListener("click", onRemove);
  return h(
    "div",
    { class: "ac-chip", title: s.text.slice(0, 600) },
    iconOf(s.kind === "diff" ? "code" : "text"),
    h("span", {}, selectionPlace(s)),
    remove,
  );
}

export type TurnView = {
  last: boolean;
  running: boolean;
  /** Whether a proposed comment (by id) is in the review draft. */
  inReview: (commentId: string) => boolean;
  /** The guide's commit, to say when an answer is about an older one. */
  commit: string | null;
  onAdd: (commentId: string) => void;
  /** What the agent has done so far, for the turn being answered. */
  progress: AskProgress | null;
  folds: Folds;
};

/** The turn being answered: its steps so far and the answer as it is written. */
function liveNode(t: AskTurn, v: TurnView): HTMLElement {
  const p = v.progress?.turnId === t.id ? v.progress : null;
  const steps = p?.steps ?? [];
  const writing = (p?.draft ?? "").trim();
  return h(
    "div",
    { class: "ac-live" },
    steps.length ? stepsNode(steps, t.id, !writing, v.folds) : null,
    writing
      ? h("div", { class: "ac-answer md" }, markdown(writing))
      : steps.length
        ? null
        : waitingNode(t.harness === "claude" ? "Thinking" : "Working"),
  );
}

function answerNode(t: AskTurn, v: TurnView): HTMLElement | null {
  const worked = t.steps?.length ? workedNode(t.steps, t.id, v.folds) : null;
  if (t.answer !== null)
    return h("div", {}, worked, h("div", { class: "ac-answer md" }, markdown(t.answer)));
  if (t.error !== null) return h("div", {}, worked, h("p", { class: "ac-error" }, t.error));
  return v.last && v.running ? liveNode(t, v) : null;
}

/** Under an answer: who answered, with which effort, and about which commit. */
function footNode(t: AskTurn, v: TurnView): HTMLElement | null {
  if (t.answer === null && t.error === null) return null;
  const older = v.commit !== null && t.commit !== v.commit;
  const who = [
    agentLabel(t),
    t.effort ? EFFORT_NAMES[t.effort] : "",
    older ? `about ${t.commit.slice(0, 7)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return h("div", { class: "ac-meta" }, h("span", {}, who));
}

/** A comment the answer proposes, as a card: where it goes, its text, and Add to review. */
function commentNode(p: AskComment, t: AskTurn, v: TurnView): HTMLElement {
  const older = v.commit !== null && t.commit !== v.commit;
  let action: HTMLElement;
  if (v.inReview(p.id)) action = h("span", { class: "ac-done" }, "✓ In your review");
  else if (older) action = h("span", { class: "ac-note" }, "About an older commit");
  else {
    action = h("button", { type: "button", class: "ac-act" }, "Add to review");
    action.addEventListener("click", () => v.onAdd(p.id));
  }
  return h(
    "div",
    { class: "ac-comment" },
    h(
      "div",
      { class: "ac-comment-head" },
      iconOf("comment"),
      h(
        "span",
        { class: "ac-comment-place" },
        p.line === null ? `${p.path} (file)` : commentPlace(p),
      ),
    ),
    h("div", { class: "ac-comment-body md" }, markdown(p.body)),
    h("div", { class: "ac-comment-foot" }, action),
  );
}

export function turnNode(t: AskTurn, v: TurnView): HTMLElement {
  return h(
    "div",
    { class: "ac-turn" },
    h(
      "div",
      { class: "ac-user" },
      t.selection ? h("div", { class: "ac-user-ref" }, selectionPlace(t.selection)) : null,
      h("p", {}, t.question),
    ),
    answerNode(t, v),
    ...(t.comments ?? []).map((p) => commentNode(p, t, v)),
    footNode(t, v),
  );
}

export const EMPTY =
  "Select lines of a diff or text of the guide and press Ask about this, or just ask about the PR. Your agent answers with read-only access to the PR's files.";
