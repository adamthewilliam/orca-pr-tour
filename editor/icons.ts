// The Ask panel's icons: 24px stroke shapes after Lucide's, decorative (each button says what it
// does in words).
const SVG = "http://www.w3.org/2000/svg";

export const ICONS = {
  up: "M12 19V5M5 12l7-7 7 7",
  stop: "M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z",
  down: "M6 9l6 6 6-6",
  close: "M18 6 6 18M6 6l12 12",
  trash: "M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14",
  code: "M16 18l6-6-6-6M8 6l-6 6 6 6",
  text: "M4 7V5h16v2M9 19h6M12 5v14",
  check: "M20 6 9 17l-5-5",
  comment: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  file: "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5",
  folder: "M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z",
  tool: "M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-2.5z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.3-4.3",
} as const;

export function iconOf(name: keyof typeof ICONS, cls = ""): SVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", `ac-icon ${cls}`.trim());
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

/**
 * A ring that fills with how much of the agent's context the last answer took, as Orca's
 * composer shows it. `set` draws a share from 0 to 1.
 */
export function ringOf(): { el: SVGElement; set: (share: number) => void } {
  const r = 7;
  const length = 2 * Math.PI * r;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "ac-ring-svg");
  svg.setAttribute("viewBox", "0 0 18 18");
  svg.setAttribute("aria-hidden", "true");
  const circle = (cls: string) => {
    const c = document.createElementNS(SVG, "circle");
    c.setAttribute("class", cls);
    c.setAttribute("cx", "9");
    c.setAttribute("cy", "9");
    c.setAttribute("r", String(r));
    svg.append(c);
    return c;
  };
  circle("ac-ring-track");
  const fill = circle("ac-ring-fill");
  fill.setAttribute("stroke-dasharray", `${length} ${length}`);
  return {
    el: svg,
    set: (share) => {
      const s = Math.max(0, Math.min(1, share));
      fill.setAttribute("stroke-dashoffset", String(length * (1 - s)));
    },
  };
}
