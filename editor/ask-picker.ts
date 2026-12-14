// The Ask composer's model picker, drawn after Orca's own: a search field, the models with what
// each is for and a check on the one in use, and below them the effort. Claude Code's models are
// listed by name; every other agent offers its default, and a search that names no listed model
// offers to use what was typed as the model. editor/ask.ts keeps the pick and wires the menu.
import { AGENT_IDS, AGENT_NAMES, type AgentId } from "../src/agent-names";
import { EFFORTS, type AskAgent, type Effort } from "../src/ask-model";
import { h } from "./dom";
import { iconOf } from "./icons";

/** Claude Code's models, as Orca's picker lists them. */
export const CLAUDE_MODELS: readonly { id: string; name: string; about: string }[] = [
  { id: "claude-opus-5-5", name: "Opus 5.5", about: "For complex work and everyday tasks" },
  { id: "claude-fable-5-2", name: "Fable 5.2", about: "For your toughest challenges" },
  { id: "claude-sonnet-5-5", name: "Sonnet 5.5", about: "Most efficient for simpler tasks" },
  { id: "claude-haiku-5-5", name: "Haiku 5.5", about: "Fastest for quick answers" },
  {
    id: "claude-fable-5-1",
    name: "Fable 5.1",
    about: "Most capable for your hardest and longest-running tasks",
  },
];

export const EFFORT_NAMES: Record<(typeof EFFORTS)[number], string> = {
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

const agentName = (harness: string): string => {
  const id = AGENT_IDS.find((i) => i === harness);
  return id ? AGENT_NAMES[id].label : harness;
};

/** "Opus 5.5", "Codex", "Codex · gpt-5": an agent and model as the picker shows it. */
export function agentLabel(a: { harness: string; model?: string }): string {
  const known = CLAUDE_MODELS.find((m) => a.harness === "claude" && m.id === a.model);
  if (known) return known.name;
  const name = agentName(a.harness);
  return a.model ? `${name} · ${a.model}` : name;
}

/** The label on the picker's button: the model, and the effort when one is picked. */
export function pickerLabel(a: AskAgent): string {
  return a.effort ? `${agentLabel(a)} · ${EFFORT_NAMES[a.effort]}` : agentLabel(a);
}

/** One entry of the list; `value` null is the settings' agent. */
type Choice = { name: string; about: string; value: AskAgent | null; group: string };

/** Every entry, before a search: the settings' agent, Claude's models, the other agents. */
export function choices(settings: AskAgent): Choice[] {
  const others = AGENT_IDS.filter((id) => id !== "claude");
  return [
    { name: agentLabel(settings), about: "As set in PR Tour's settings", value: null, group: "" },
    ...CLAUDE_MODELS.map((m): Choice => ({
      name: m.name,
      about: m.about,
      value: { harness: "claude", model: m.id },
      group: AGENT_NAMES.claude.label,
    })),
    ...others.map((harness): Choice => ({
      name: AGENT_NAMES[harness].label,
      about: "Its default model",
      value: { harness, model: "" },
      group: "Other agents",
    })),
  ];
}

/** A model name an agent CLI takes; the worker checks it again. */
const MODEL = /^[\w.:/@-]{1,80}$/;

/** The entries a search keeps; when it keeps none, one to use the typed text as the model. */
export function filtered(all: Choice[], query: string, harness: AgentId): Choice[] {
  const q = query.trim().toLowerCase();
  if (!q) return all;
  const kept = all.filter((c) =>
    [c.name, c.about, c.group, c.value?.model ?? ""].some((t) => t.toLowerCase().includes(q)),
  );
  if (kept.length || !MODEL.test(query.trim())) return kept;
  const typed = query.trim();
  return [
    ...kept,
    {
      name: `Use “${typed}”`,
      about: `As the model for ${AGENT_NAMES[harness].label}`,
      value: { harness, model: typed },
      group: "",
    },
  ];
}

const same = (a: AskAgent | null, b: AskAgent | null): boolean =>
  a === null || b === null ? a === b : a.harness === b.harness && a.model === b.model;

/** The list's rows, with a header where the group changes; `current` gets the check. */
export function listNodes(
  list: Choice[],
  current: AskAgent | null,
  pick: (a: AskAgent | null) => void,
): HTMLElement[] {
  const out: HTMLElement[] = [];
  let group = "";
  for (const c of list) {
    if (c.group && c.group !== group && out.length)
      out.push(h("div", { class: "ac-group", role: "presentation" }, c.group));
    group = c.group || group;
    const selected = same(c.value, current);
    const row = h(
      "button",
      { type: "button", class: "ac-item", role: "option", "aria-selected": String(selected) },
      h(
        "span",
        { class: "ac-item-text" },
        h("span", { class: "ac-item-name" }, c.name),
        h("span", { class: "ac-item-about" }, c.about),
      ),
      selected ? iconOf("check", "ac-check") : null,
    );
    row.addEventListener("click", () => pick(c.value));
    out.push(row);
  }
  if (!out.length) out.push(h("p", { class: "ac-none" }, "No model matches"));
  return out;
}

/** The effort row: Claude Code's levels; pressing the one in use goes back to the default. */
export function effortNode(current: Effort, set: (e: Effort) => void): HTMLElement {
  const buttons = EFFORTS.map((e) => {
    const b = h(
      "button",
      { type: "button", class: "ac-seg", "aria-pressed": String(current === e) },
      EFFORT_NAMES[e],
    );
    b.addEventListener("click", () => set(current === e ? "" : e));
    return b;
  });
  return h(
    "div",
    { class: "ac-opt", role: "group", "aria-label": "Effort" },
    h("span", { class: "ac-opt-label" }, "Effort"),
    h("div", { class: "ac-segs" }, ...buttons),
  );
}

/** The menu's frame: the search field, the list and the foot for the effort. */
export function buildMenu() {
  const search = h("input", {
    class: "ac-search-input",
    type: "search",
    placeholder: "Search models…",
    "aria-label": "Search models",
    autocomplete: "off",
    spellcheck: "false",
  });
  const list = h("div", { class: "ac-list", role: "listbox", "aria-label": "Model" });
  const foot = h("div", { class: "ac-menu-foot" });
  const menu = h(
    "div",
    { class: "ac-menu", role: "dialog", "aria-label": "Model and effort", hidden: "" },
    h("div", { class: "ac-search" }, iconOf("search", "ac-search-icon"), search),
    list,
    foot,
  );
  return { menu, search, list, menuFoot: foot };
}
