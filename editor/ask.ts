// Asking the agent about the PR from its guide tab. Select lines of a diff or text of the guide and
// Ask about this attaches the selection and opens the Ask panel, drawn after Orca's own chat
// (editor/ask-view.ts). The worker (src/ask.ts) runs each question with the agent and model
// picked here, keeps the thread per PR and posts every change (`ask.changed`); an answer put in
// the review comes back as `review.added`, which this tab's draft takes in. Whether the panel is
// open is remembered per PR, and the picked agent across PRs.
//
// Everything here lives outside the tour's root, so a redraw of the tour never loses what was
// typed.
import {
  asAgent,
  SELECTION_MAX,
  type AskAgent,
  type AskSelection,
  type AskProgress,
  type AskState,
  type Effort,
} from "../src/ask-model";
import { message } from "../src/errors";
import { prKey } from "../src/repo";
import type { PrGuide } from "../src/schema";
import { choices, effortNode, filtered, listNodes, pickerLabel } from "./ask-picker";
import type { Folds } from "./ask-steps";
import { buildPanel, chipNode, EMPTY, turnNode, type PanelParts } from "./ask-view";
import { h } from "./dom";
import { iconOf } from "./icons";
import type { Review } from "./review";

/** Where a selection is not the guide's to ask about: text the reviewer is typing. */
const TYPING = "input, textarea, select, [contenteditable=''], [contenteditable='true']";
/** How long Clear waits for its confirming second press. */
const CONFIRM_MS = 4_000;
/** PRs whose Ask panel was left open, newest last; kept in the plugin's storage. */
const OPEN_KEY = "askOpen";
const OPEN_MAX = 50;
/** The agent and model last picked; kept in the plugin's storage. */
const AGENT_KEY = "askAgent";
/** The panel's width as dragged; kept in the plugin's storage. */
const WIDTH_KEY = "askWidth";
const WIDTH_MIN = 300;
/** Room the guide keeps beside the panel. */
const GUIDE_MIN = 360;

export type Ask = {
  /** Shows Ask for a guide, or nothing at all (no guide, or one too old to ask about). */
  show: (guide: PrGuide | null) => void;
  /** The review the worker's added comments go into; null while there is none. */
  setReview: (review: Review | null) => void;
};

const elementOf = (node: Node): Element | null =>
  node instanceof Element ? node : node.parentElement;

/** A diff row as the agent reads it: its sign, then its code. */
const rowText = (row: Element): string =>
  `${row.querySelector(".sign")?.textContent ?? " "}${row.querySelector(".code")?.textContent ?? ""}`;

/** The diff rows a range touches, as a selection of their file; null when it touches none. */
function diffSelection(range: Range, view: HTMLElement, path: string): AskSelection | null {
  const rows = Array.from(view.querySelectorAll(".dl.k-add, .dl.k-del, .dl.k-ctx")).filter((r) =>
    range.intersectsNode(r),
  );
  if (!rows.length) return null;
  const lines = rows.flatMap((r) => {
    const n = Number(r.getAttribute("data-line"));
    return Number.isInteger(n) && n > 0 ? [n] : [];
  });
  return {
    kind: "diff",
    path,
    startLine: lines.length ? Math.min(...lines) : null,
    endLine: lines.length ? Math.max(...lines) : null,
    text: rows.map(rowText).join("\n").slice(0, SELECTION_MAX),
  };
}

/**
 * What the reviewer has selected inside `root`, as a question carries it: the diff rows a
 * selection touches (whole rows, with the PR-head lines they cover), or else the selected text
 * of the guide. Null for no selection, a selection outside `root`, or one in a text field.
 */
export function selectionContext(sel: Selection, root: Element): AskSelection | null {
  if (sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const start = elementOf(range.startContainer);
  const end = elementOf(range.endContainer);
  if (!start || !end || !root.contains(start) || !root.contains(end)) return null;
  if (start.closest(TYPING) || end.closest(TYPING)) return null;
  const view = start.closest<HTMLElement>(".diff-view[data-path]");
  const path = view?.dataset.path;
  const inDiff = view && path && view.contains(end) ? diffSelection(range, view, path) : null;
  if (inDiff) return inDiff;
  const text = sel.toString().trim();
  return text ? { kind: "guide", text: text.slice(0, SELECTION_MAX) } : null;
}

/** The Ask feature as it runs in one tab. */
type Ctx = {
  readonly p: PanelParts;
  readonly root: HTMLElement;
  readonly announce: (text: string) => void;
  guide: PrGuide | null;
  key: string | null;
  review: Review | null;
  state: AskState | null;
  /** What is selected on the page now. */
  selected: AskSelection | null;
  /** The agent and model picked in the menu; null: the settings'. */
  pick: AskAgent | null;
  /** What the agent has done so far on the question running. */
  progress: AskProgress | null;
  /** Folds the reviewer opened or closed, by step. */
  folds: Folds;
};

const say = (c: Ctx, text: string) => {
  c.p.status.textContent = text;
};

// --- stored per tab: open panels and the picked agent ---------------------------------------

async function openKeys(): Promise<string[]> {
  try {
    const v = await orca.storage.get(OPEN_KEY);
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

function rememberOpen(key: string, open: boolean): void {
  void openKeys()
    .then((keys) => {
      const next = [...keys.filter((k) => k !== key), ...(open ? [key] : [])].slice(-OPEN_MAX);
      return orca.storage.set(OPEN_KEY, next);
    })
    .catch(() => undefined);
}

async function storedPick(): Promise<AskAgent | null> {
  try {
    return asAgent(await orca.storage.get(AGENT_KEY));
  } catch {
    return null;
  }
}

// --- the panel ------------------------------------------------------------------------------

/** The header as tall as the guide's top bar, so the two lines up. */
function alignHead(c: Ctx): void {
  const bar = c.root.querySelector(".topbar");
  const height = bar ? Math.round(bar.getBoundingClientRect().height) : 0;
  if (height > 0) c.p.panel.style.setProperty("--ac-head-h", `${height}px`);
  else c.p.panel.style.removeProperty("--ac-head-h");
}

/** The panel's width, kept between WIDTH_MIN and what leaves the guide its room. */
function setWidth(c: Ctx, width: number, remember = false): void {
  const max = Math.max(WIDTH_MIN, window.innerWidth - GUIDE_MIN);
  const w = Math.round(Math.min(max, Math.max(WIDTH_MIN, width)));
  document.documentElement.style.setProperty("--ask-w", `${w}px`);
  c.p.resize.setAttribute("aria-valuenow", String(w));
  c.p.resize.setAttribute("aria-valuemin", String(WIDTH_MIN));
  c.p.resize.setAttribute("aria-valuemax", String(max));
  if (remember) orca.storage.set(WIDTH_KEY, w).catch(() => undefined);
}

/** Dragging the left edge, or arrows on it, changes the width; it is remembered. */
function wireResize(c: Ctx): void {
  const { resize, panel } = c.p;
  const move = (m: PointerEvent) => setWidth(c, window.innerWidth - m.clientX);
  const up = () => {
    resize.removeEventListener("pointermove", move);
    document.documentElement.classList.remove("ac-resizing");
    setWidth(c, panel.getBoundingClientRect().width, true);
  };
  resize.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    resize.setPointerCapture(e.pointerId);
    document.documentElement.classList.add("ac-resizing");
    resize.addEventListener("pointermove", move);
    resize.addEventListener("pointerup", up, { once: true });
    resize.addEventListener("pointercancel", up, { once: true });
  });
  resize.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.key === "ArrowLeft" ? 24 : -24;
    setWidth(c, panel.getBoundingClientRect().width + step, true);
  });
  window.addEventListener("resize", () => {
    const now = Number(resize.getAttribute("aria-valuenow"));
    if (now) setWidth(c, now);
    alignHead(c);
  });
  if (typeof ResizeObserver === "function") new ResizeObserver(() => alignHead(c)).observe(c.root);
}

async function loadWidth(c: Ctx): Promise<void> {
  try {
    const w = await orca.storage.get(WIDTH_KEY);
    if (typeof w === "number" && Number.isFinite(w)) setWidth(c, w);
  } catch {
    // The default width stays.
  }
}

function setOpen(c: Ctx, open: boolean, remember = true): void {
  c.p.panel.hidden = !open;
  if (open) alignHead(c);
  c.p.launcher.hidden = open || !c.key;
  document.documentElement.classList.toggle("ask-open", open);
  if (remember && c.key) rememberOpen(c.key, open);
  if (open) requestAnimationFrame(() => (c.p.msgs.scrollTop = c.p.msgs.scrollHeight));
}

function closeMenu(c: Ctx): void {
  c.p.menu.hidden = true;
  c.p.model.setAttribute("aria-expanded", "false");
}

/** Stores the pick and shows it on the picker's button. */
function setPick(c: Ctx, pick: AskAgent | null): void {
  c.pick = pick;
  orca.storage.set(AGENT_KEY, pick).catch(() => undefined);
  drawBar(c);
}

/** A model picked in the list; the effort stays while the agent is still Claude Code. */
function pickModel(c: Ctx, settings: AskAgent, value: AskAgent | null): void {
  const effort = c.pick?.effort ?? "";
  const base = value ?? settings;
  setPick(c, effort && base.harness === "claude" ? { ...base, effort } : value);
  closeMenu(c);
  c.p.input.focus();
}

/** An effort pressed: kept with the model in use; none goes back to the agent's default. */
function pickEffort(c: Ctx, settings: AskAgent, effort: Effort): void {
  const { harness, model } = c.pick ?? settings;
  setPick(c, effort ? { harness, model, effort } : c.pick ? { harness, model } : null);
  drawMenu(c);
}

/** The list for what is typed in the search, and the effort for Claude Code. */
function drawMenu(c: Ctx): void {
  const settings = c.state?.agent;
  if (!settings) return;
  const { harness } = c.pick ?? settings;
  const list = filtered(choices(settings), c.p.search.value, harness);
  c.p.list.replaceChildren(...listNodes(list, c.pick, (v) => pickModel(c, settings, v)));
  const claude = harness === "claude";
  c.p.menuFoot.hidden = !claude;
  c.p.menuFoot.replaceChildren(
    ...(claude ? [effortNode(c.pick?.effort ?? "", (e) => pickEffort(c, settings, e))] : []),
  );
}

function openMenu(c: Ctx): void {
  if (!c.state) return;
  c.p.search.value = "";
  drawMenu(c);
  c.p.menu.hidden = false;
  c.p.model.setAttribute("aria-expanded", "true");
  c.p.search.focus();
}

/** Arrows move between the search and the rows; Enter in the search picks the first row. */
function wireMenuKeys(c: Ctx): void {
  const { search, list } = c.p;
  const rows = () => Array.from(list.querySelectorAll<HTMLElement>(".ac-item"));
  search.addEventListener("input", () => drawMenu(c));
  search.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") rows()[0]?.focus();
    else if (e.key === "Enter") rows()[0]?.click();
    else return;
    e.preventDefault();
  });
  list.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = rows();
    const at = all.findIndex((r) => r === document.activeElement);
    const next = at + (e.key === "ArrowDown" ? 1 : -1);
    if (next < 0) search.focus();
    else all[Math.min(next, all.length - 1)]?.focus();
  });
}

/** "61.6k", "1M": a token count, short. */
const tokens = (n: number): string =>
  n >= 1_000_000
    ? `${Number((n / 1_000_000).toFixed(1))}M`
    : n >= 1_000
      ? `${Number((n / 1_000).toFixed(1))}k`
      : String(n);

/** The ring: how much of its context window the latest answer that reports it took. */
function drawRing(c: Ctx): void {
  const usage = [...(c.state?.thread.turns ?? [])].reverse().find((t) => t.usage)?.usage;
  c.p.ringBox.hidden = !usage;
  if (!usage) return;
  const share = usage.tokens / usage.window;
  const pct = Math.round(share * 100);
  const text = `Context: ${tokens(usage.tokens)} of ${tokens(usage.window)} tokens (${pct}%) in the last answer`;
  c.p.ringBox.setAttribute("aria-label", text);
  c.p.ringUsed.textContent = `${tokens(usage.tokens)}/${tokens(usage.window)} (${pct}%)`;
  c.p.ringBar.style.width = `${Math.min(100, share * 100)}%`;
  c.p.ringBox.classList.toggle("is-full", share >= 0.8);
  c.p.setRing(share);
}

/** The chips above the text: the selection the next question carries. */
function drawChips(c: Ctx): void {
  const s = c.state?.attached;
  c.p.chips.replaceChildren(
    ...(s && c.key
      ? [
          chipNode(
            s,
            () =>
              void act(c, () =>
                orca.plugin.request("ask.attach", { key: c.key ?? "", selection: null }),
              ),
          ),
        ]
      : []),
  );
}

/** The model picker's label, and send as Ask, or Stop while a question runs. */
function drawBar(c: Ctx): void {
  const { p } = c;
  const running = c.state?.thread.running === true;
  const agent = c.pick ?? c.state?.agent;
  p.modelText.textContent = agent ? pickerLabel(agent) : "";
  drawRing(c);
  p.send.replaceChildren(iconOf(running ? "stop" : "up"));
  p.send.classList.toggle("is-stop", running);
  p.send.setAttribute("aria-label", running ? "Stop" : "Ask");
  p.send.disabled = !running && !p.input.value.trim();
  p.clear.disabled = running || !c.state?.thread.turns.length;
}

function drawMessages(c: Ctx): void {
  const { msgs } = c.p;
  // Stay at the end while it grows, unless the reviewer scrolled up to read.
  const atEnd = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 48;
  const top = msgs.scrollTop;
  const s = c.state;
  const turns = s?.thread.turns ?? [];
  c.p.msgs.replaceChildren(
    ...(turns.length && s
      ? turns.map((t, i) =>
          turnNode(t, {
            last: i === turns.length - 1,
            running: s.thread.running,
            inReview: (id) => s.inReview.includes(id),
            commit: s.commit,
            progress: c.progress,
            folds: c.folds,
            onAdd: (commentId) =>
              void act(c, () =>
                orca.plugin.request("ask.toReview", { key: s.key, turnId: t.id, commentId }),
              ),
          }),
        )
      : [h("p", { class: "ac-empty" }, EMPTY)]),
  );
  msgs.scrollTop = atEnd ? msgs.scrollHeight : top;
}

/** Open or closed folds, remembered while the tab is open. */
function foldsOf(): Folds {
  const open = new Map<string, boolean>();
  return { isOpen: (id) => open.get(id), set: (id, o) => open.set(id, o) };
}

function draw(c: Ctx): void {
  drawMessages(c);
  drawChips(c);
  drawBar(c);
  const n = c.key?.split("#")[1];
  c.p.number.textContent = n ? `#${n}` : "";
  c.p.foot.textContent = "Read-only access to the PR's files · answers can go into your review";
}

/** Takes the worker's state for this tab's PR in. */
function take(c: Ctx, state: AskState): void {
  if (state.key !== c.key) return;
  const finished = c.state?.thread.running === true && !state.thread.running;
  c.state = state;
  c.progress = state.thread.running ? (state.progress ?? c.progress) : null;
  draw(c);
  if (finished) c.announce(state.thread.turns.at(-1)?.answer ? "The agent answered" : "No answer");
}

/** Runs a request the worker answers with the PR's state; a failure shows above the composer. */
async function act(c: Ctx, run: () => Promise<AskState>): Promise<void> {
  say(c, "");
  try {
    take(c, await run());
  } catch (e) {
    say(c, message(e));
  }
}

// --- asking ---------------------------------------------------------------------------------

async function send(c: Ctx): Promise<void> {
  const { input } = c.p;
  const question = input.value.trim();
  if (!c.key || !question || c.state?.thread.running) return;
  say(c, "");
  try {
    const state = await orca.plugin.request("ask.send", {
      key: c.key,
      question,
      agent: c.pick,
    });
    input.value = "";
    fit(input);
    take(c, state);
  } catch (e) {
    say(c, message(e));
  }
}

/** Grows the text with what is typed, one to eight lines, then scrolls inside. */
function fit(input: HTMLTextAreaElement): void {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 8 * 20 + 4)}px`;
}

function wireComposer(c: Ctx): void {
  const { p } = c;
  p.input.addEventListener("input", () => {
    fit(p.input);
    drawBar(c);
  });
  // Enter asks, Shift+Enter starts a new line, as in Orca's chat.
  p.input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    void send(c);
  });
  p.send.addEventListener("click", () => {
    if (c.state?.thread.running && c.key)
      void act(c, () => orca.plugin.request("ask.stop", { key: c.key ?? "" }));
    else void send(c);
  });
  p.model.addEventListener("click", () => (p.menu.hidden ? openMenu(c) : closeMenu(c)));
  document.addEventListener("mousedown", (e) => {
    if (!p.menu.hidden && e.target instanceof Node && !p.model.parentElement?.contains(e.target))
      closeMenu(c);
  });
}

function wireClear(c: Ctx): void {
  const { clear } = c.p;
  let armed: ReturnType<typeof setTimeout> | undefined;
  const unarm = () => {
    clearTimeout(armed);
    armed = undefined;
    clear.classList.remove("is-armed");
    clear.setAttribute("aria-label", "Clear");
  };
  // Two presses: the first asks, the second clears.
  clear.addEventListener("click", () => {
    if (armed === undefined) {
      clear.classList.add("is-armed");
      clear.setAttribute("aria-label", "Clear all questions? Press again");
      say(c, "Press again to clear every question about this PR.");
      armed = setTimeout(() => {
        unarm();
        say(c, "");
      }, CONFIRM_MS);
      return;
    }
    unarm();
    if (c.key) void act(c, () => orca.plugin.request("ask.clear", { key: c.key ?? "" }));
  });
}

function wirePanel(c: Ctx): void {
  const { p } = c;
  p.launcher.addEventListener("click", () => {
    setOpen(c, true);
    p.input.focus();
  });
  p.close.addEventListener("click", () => {
    setOpen(c, false);
    p.launcher.focus();
  });
  // Esc closes the menu first, then the panel.
  p.panel.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    if (!p.menu.hidden) {
      closeMenu(c);
      p.model.focus();
      return;
    }
    setOpen(c, false);
    p.launcher.focus();
  });
}

// --- the selection button -------------------------------------------------------------------

function hideSelButton(c: Ctx): void {
  c.selected = null;
  c.p.selButton.hidden = true;
}

function placeSelButton(c: Ctx): void {
  const sel = document.getSelection();
  c.selected = c.key && sel ? selectionContext(sel, c.root) : null;
  if (!c.selected || !sel) {
    hideSelButton(c);
    return;
  }
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  const b = c.p.selButton;
  b.hidden = false;
  b.style.left = `${Math.round(Math.max(8, Math.min(rect.right - 8, window.innerWidth - 160)))}px`;
  b.style.top = `${Math.round(Math.min(rect.bottom + 6, window.innerHeight - 40))}px`;
}

function wireSelection(c: Ctx): void {
  const b = c.p.selButton;
  document.addEventListener("selectionchange", () =>
    requestAnimationFrame(() => placeSelButton(c)),
  );
  window.addEventListener("scroll", () => !b.hidden && placeSelButton(c), {
    passive: true,
    capture: true,
  });
  // A press would otherwise collapse the selection before the click lands.
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", () => {
    const { key, selected } = c;
    if (!key || !selected) return;
    hideSelButton(c);
    setOpen(c, true);
    c.p.input.focus();
    void act(c, () => orca.plugin.request("ask.attach", { key, selection: selected }));
  });
}

// --- what the worker posts ------------------------------------------------------------------

function listen(c: Ctx): void {
  orca.plugin.on("ask.changed", ({ focus, ...state }) => {
    if (state.key !== c.key) return;
    take(c, state);
    if (focus && c.p.panel.hidden) setOpen(c, true);
  });
  // What the agent is doing, as it goes.
  orca.plugin.on("ask.progress", (progress) => {
    if (progress.key !== c.key || !c.state?.thread.running) return;
    c.progress = progress;
    drawMessages(c);
  });
  // An answer put in the review: the worker saved it; this tab's draft takes it in.
  orca.plugin.on("review.added", (payload) => {
    if (payload.key !== c.key || !c.review) return;
    if (c.review.adopt(payload.comments))
      c.announce("The answer is in your review. Edit it on its card.");
  });
}

function show(c: Ctx, guide: PrGuide | null): void {
  const key = guide ? prKey(guide.pr.repo, guide.pr.number) : null;
  c.guide = guide;
  if (key === c.key) return;
  c.key = key;
  c.state = null;
  hideSelButton(c);
  setOpen(c, false, false);
  c.p.launcher.hidden = key === null;
  if (!key) return;
  draw(c);
  void act(c, () => orca.plugin.request("ask.get", { key }));
  void reopen(c, key);
}

/** Left open last time on this PR: open again. */
async function reopen(c: Ctx, key: string): Promise<void> {
  const keys = await openKeys();
  if (c.key === key && keys.includes(key)) setOpen(c, true, false);
}

/** The agent and model picked last time, if still one PR Tour can run. */
async function loadPick(c: Ctx): Promise<void> {
  c.pick = await storedPick();
  drawBar(c);
}

export function createAsk(o: { root: HTMLElement; announce: (text: string) => void }): Ask {
  const p = buildPanel();
  document.body.append(p.selButton, p.launcher, p.panel);
  const c: Ctx = {
    p,
    root: o.root,
    announce: o.announce,
    guide: null,
    key: null,
    review: null,
    state: null,
    selected: null,
    pick: null,
    progress: null,
    folds: foldsOf(),
  };
  wireSelection(c);
  wirePanel(c);
  wireComposer(c);
  wireMenuKeys(c);
  wireClear(c);
  wireResize(c);
  listen(c);
  void loadPick(c);
  void loadWidth(c);
  return {
    show: (guide) => show(c, guide),
    setReview: (review) => {
      c.review = review;
    },
  };
}
