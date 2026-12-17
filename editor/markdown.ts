// An agent's answer drawn from the Markdown it was asked to write: paragraphs, headings, lists,
// fenced code, `code` and **bold**. Everything goes in as text nodes; nothing is parsed as HTML,
// and anything else (tables, links, images) stays as the text it is.
import { h } from "./dom";

/** `code` and **bold** inside one line of text. */
function inline(text: string): (string | HTMLElement)[] {
  return text
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)
    .filter((part) => part !== "")
    .map((part) => {
      if (part.length > 2 && part.startsWith("`") && part.endsWith("`"))
        return h("code", {}, part.slice(1, -1));
      if (part.length > 4 && part.startsWith("**") && part.endsWith("**"))
        return h("strong", {}, part.slice(2, -2));
      return part;
    });
}

const FENCE = /^\s*(```|~~~)/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;
const startsBlock = (l: string) =>
  !l.trim() || FENCE.test(l) || HEADING.test(l) || BULLET.test(l) || NUMBERED.test(l);

type Block = { node: HTMLElement | null; next: number };

function fenced(lines: readonly string[], at: number, mark: string): Block {
  const body: string[] = [];
  let i = at + 1;
  while (i < lines.length && !(lines[i] ?? "").trimStart().startsWith(mark))
    body.push(lines[i++] ?? "");
  return { node: h("pre", { class: "md-code" }, h("code", {}, body.join("\n"))), next: i + 1 };
}

function list(lines: readonly string[], at: number, pattern: RegExp, tag: "ul" | "ol"): Block {
  const el = h(tag, { class: "md-list" });
  let i = at;
  for (let m = pattern.exec(lines[i] ?? ""); m; m = pattern.exec(lines[i] ?? "")) {
    // A following indented line that starts no new item continues this one.
    let text = m[1] ?? "";
    i++;
    while (i < lines.length && /^\s{2,}\S/.test(lines[i] ?? "") && !pattern.test(lines[i] ?? ""))
      text += ` ${(lines[i++] ?? "").trim()}`;
    el.append(h("li", {}, ...inline(text)));
  }
  return { node: el, next: i };
}

/** One block starting at `lines[at]`, and the index after it. */
function block(lines: readonly string[], at: number): Block {
  const line = lines[at] ?? "";
  const fence = FENCE.exec(line);
  if (fence) return fenced(lines, at, fence[1] ?? "```");
  const heading = HEADING.exec(line);
  if (heading)
    return { node: h("p", { class: "md-h" }, ...inline(heading[1] ?? "")), next: at + 1 };
  if (BULLET.test(line)) return list(lines, at, BULLET, "ul");
  if (NUMBERED.test(line)) return list(lines, at, NUMBERED, "ol");
  if (!line.trim()) return { node: null, next: at + 1 };
  // A paragraph runs to a blank line or the start of another kind of block.
  const text: string[] = [];
  let i = at;
  while (i < lines.length && (i === at || !startsBlock(lines[i] ?? "")))
    text.push((lines[i++] ?? "").trim());
  return { node: h("p", {}, ...inline(text.join(" "))), next: i };
}

export function markdown(text: string): DocumentFragment {
  const out = document.createDocumentFragment();
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let at = 0; at < lines.length;) {
    const { node, next } = block(lines, at);
    if (node) out.append(node);
    at = next;
  }
  return out;
}
