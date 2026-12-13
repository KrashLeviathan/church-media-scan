/**
 * Small, dependency-free SVG charts for the report. Colors are CSS roles defined in report.ts
 * (--series-N, --seq-N, text and grid inks), so light and dark mode swap in one place. Every mark
 * carries a data-tip for the hover tooltip, and every chart has a table view in the report.
 */
import type { Mode } from "./types";

export const MODE_SLOT: Record<Mode, number> = { full: 1, "quick-search": 2, "quick-decisions": 3 };

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export interface Point {
  x: number;
  y: number;
  mode: Mode;
  label: string;
  tip: string;
  /** Draw its name beside it (frontier points); the rest rely on hover and the table. */
  named?: boolean;
}

function niceTicks(lo: number, hi: number, count = 5): number[] {
  const step0 = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? step0;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

function logTicks(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
    for (const m of [1, 2, 5]) {
      const v = m * 10 ** e;
      if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v);
    }
  }
  return out;
}

/** Quality (y) against a log-scaled cost or time (x), with the Pareto frontier drawn as a dashed line. */
export function scatter(points: Point[], frontier: Point[], o: { xLabel: string; yLabel: string; fmtX: (v: number) => string }): string {
  const W = 760;
  const H = 420;
  const m = { t: 16, r: 150, b: 48, l: 56 };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const xLo = Math.min(...xs) / 1.4;
  const xHi = Math.max(...xs) * 1.4;
  const yLo = Math.max(0, Math.floor((Math.min(...ys) - 5) / 5) * 5);
  const yHi = Math.min(100, Math.ceil((Math.max(...ys) + 3) / 5) * 5);
  const sx = (v: number) => m.l + ((Math.log(v) - Math.log(xLo)) / (Math.log(xHi) - Math.log(xLo))) * (W - m.l - m.r);
  const sy = (v: number) => H - m.b - ((v - yLo) / (yHi - yLo)) * (H - m.t - m.b);
  const parts: string[] = [];
  for (const t of niceTicks(yLo, yHi)) {
    parts.push(`<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${sy(t)}" y2="${sy(t)}"/><text class="tick" x="${m.l - 8}" y="${sy(t) + 4}" text-anchor="end">${t}</text>`);
  }
  for (const t of logTicks(xLo, xHi)) {
    parts.push(`<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${m.t}" y2="${H - m.b}"/><text class="tick" x="${sx(t)}" y="${H - m.b + 18}" text-anchor="middle">${esc(o.fmtX(t))}</text>`);
  }
  parts.push(`<text class="axis" x="${(m.l + W - m.r) / 2}" y="${H - 8}" text-anchor="middle">${esc(o.xLabel)} (log scale)</text>`);
  parts.push(`<text class="axis" transform="translate(14 ${(m.t + H - m.b) / 2}) rotate(-90)" text-anchor="middle">${esc(o.yLabel)}</text>`);
  if (frontier.length > 1) {
    parts.push(`<polyline class="ref" points="${frontier.map((p) => `${sx(p.x)},${sy(p.y)}`).join(" ")}"/>`);
  }
  for (const p of points) {
    parts.push(
      `<g class="hit" data-tip="${esc(p.tip)}"><circle cx="${sx(p.x)}" cy="${sy(p.y)}" r="12" fill="transparent"/>` +
        `<circle class="dot s${MODE_SLOT[p.mode]}" cx="${sx(p.x)}" cy="${sy(p.y)}" r="5"/></g>`,
    );
  }
  // Names for frontier points: right of the mark if there's room, else left, above or below,
  // else pushed down clear of the others with a thin leader line back to the mark.
  type Box = { x: number; y: number; w: number; h: number };
  const placed: Box[] = [];
  const overlaps = (b: Box) =>
    placed.some((q) => b.x < q.x + q.w && q.x < b.x + b.w && b.y < q.y + q.h && q.y < b.y + b.h) ||
    points.some((q) => {
      const cx = sx(q.x);
      const cy = sy(q.y);
      return cx + 5 > b.x && cx - 5 < b.x + b.w && cy + 5 > b.y && cy - 5 < b.y + b.h;
    });
  for (const p of points.filter((q) => q.named).sort((a, b) => sy(a.y) - sy(b.y))) {
    const cx = sx(p.x);
    const cy = sy(p.y);
    const w = p.label.length * 6.6 + 4;
    const h = 14;
    const candidates: Box[] = [
      { x: cx + 9, y: cy - 7, w, h },
      { x: cx - 9 - w, y: cy - 7, w, h },
      { x: cx - w / 2, y: cy - 22, w, h },
      { x: cx - w / 2, y: cy + 8, w, h },
    ];
    let box = candidates.find((b) => !overlaps(b) && b.x >= m.l && b.x + b.w <= W);
    let leader = false;
    if (!box) {
      box = { x: cx + 14, y: cy - 7, w, h };
      while (overlaps(box) && box.y < H - m.b) box = { ...box, y: box.y + h + 2 };
      leader = true;
    }
    placed.push(box);
    if (leader) parts.push(`<line class="leader" x1="${cx + 5}" y1="${cy}" x2="${box.x - 2}" y2="${box.y + h / 2}"/>`);
    parts.push(`<text class="lbl" x="${box.x + 2}" y="${box.y + 11}">${esc(p.label)}</text>`);
  }
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.yLabel)} against ${esc(o.xLabel)}">${parts.join("")}</svg>`;
}

export interface Bar {
  label: string;
  value: number;
  mode: Mode;
  tip: string;
  /** Half-width of a 95% interval, drawn as a whisker. */
  ci?: number;
  text: string;
}

/** Horizontal bars from a zero baseline, one row per configuration, colored by mode. */
export function hbars(bars: Bar[], o: { max: number; fmt: (v: number) => string }): string {
  const W = 760;
  const row = 26;
  const m = { t: 8, r: 70, b: 28, l: labelWidth(bars.map((b) => b.label)) };
  const H = m.t + m.b + bars.length * row;
  const sx = (v: number) => m.l + (Math.max(0, v) / o.max) * (W - m.l - m.r);
  const parts: string[] = [];
  for (const t of niceTicks(0, o.max, 4)) {
    parts.push(`<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${m.t}" y2="${H - m.b}"/><text class="tick" x="${sx(t)}" y="${H - m.b + 18}" text-anchor="middle">${esc(o.fmt(t))}</text>`);
  }
  bars.forEach((b, i) => {
    const y = m.t + i * row + (row - 14) / 2;
    const x1 = sx(b.value);
    const w = Math.max(0, x1 - m.l);
    // Square at the baseline, 4px round at the data end.
    const r = Math.min(4, w);
    const path = `M${m.l},${y} H${x1 - r} Q${x1},${y} ${x1},${y + r} V${y + 14 - r} Q${x1},${y + 14} ${x1 - r},${y + 14} H${m.l} Z`;
    parts.push(
      `<g class="hit" data-tip="${esc(b.tip)}"><rect x="0" y="${m.t + i * row}" width="${W}" height="${row}" fill="transparent"/>` +
        `<text class="tick" x="${m.l - 10}" y="${y + 11}" text-anchor="end">${esc(b.label)}</text>` +
        `<path class="bar s${MODE_SLOT[b.mode]}" d="${path}"/>` +
        (b.ci ? `<line class="whisker" x1="${sx(b.value - b.ci)}" x2="${sx(b.value + b.ci)}" y1="${y + 7}" y2="${y + 7}"/>` : "") +
        `<text class="val" x="${Math.max(x1, b.ci ? sx(b.value + b.ci) : x1) + 6}" y="${y + 11}">${esc(b.text)}</text></g>`,
    );
  });
  parts.push(`<line class="axisline" x1="${m.l}" x2="${m.l}" y1="${m.t}" y2="${H - m.b}"/>`);
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${parts.join("")}</svg>`;
}

/** Room for the longest row label (12px text, about 6.6px a character). */
function labelWidth(labels: string[]): number {
  return Math.min(340, Math.max(120, Math.max(...labels.map((l) => l.length)) * 6.6 + 16));
}

/**
 * Rows x columns of 0-1 values on the sequential blue ramp, each cell labelled. The ramp spans
 * from the lowest value (rounded down to a twentieth) to 1, so a table of 80s and 90s still shows
 * which cells are weaker.
 */
export function heatmap(rows: string[], cols: string[], value: (r: number, c: number) => number | null, o: { fmt: (v: number) => string; tip: (r: number, c: number) => string }): string {
  const cell = { w: Math.max(54, Math.min(84, 560 / cols.length)), h: 26 };
  const longestCol = Math.max(...cols.map((c) => c.length)) * 6.6;
  // Column labels are rotated 35 degrees: they rise by sin(35) and run right by cos(35) of their length.
  const m = { t: Math.ceil(longestCol * 0.58) + 16, l: labelWidth(rows), r: Math.max(8, Math.ceil(longestCol * 0.82) - cell.w / 2), b: 8 };
  const all: number[] = [];
  rows.forEach((_, i) => cols.forEach((_, j) => { const v = value(i, j); if (v !== null) all.push(v); }));
  const lo = Math.min(0.95, Math.floor(Math.min(1, ...all) * 20) / 20);
  const W = m.l + cols.length * cell.w + m.r;
  const H = m.t + rows.length * cell.h + m.b;
  const parts: string[] = [];
  cols.forEach((c, j) => {
    const x = m.l + j * cell.w + cell.w / 2;
    parts.push(`<text class="tick" transform="translate(${x} ${m.t - 8}) rotate(-35)" text-anchor="start">${esc(c)}</text>`);
  });
  rows.forEach((r, i) => {
    const y = m.t + i * cell.h;
    parts.push(`<text class="tick" x="${m.l - 10}" y="${y + 17}" text-anchor="end">${esc(r)}</text>`);
    cols.forEach((_, j) => {
      const v = value(i, j);
      if (v === null) return;
      // Seven steps of the sequential ramp; text flips to white on the dark half.
      const step = Math.min(6, Math.max(0, Math.round(((v - lo) / (1 - lo)) * 6)));
      parts.push(
        `<g class="hit" data-tip="${esc(o.tip(i, j))}"><rect class="seq${step}" x="${m.l + j * cell.w + 1}" y="${y + 1}" width="${cell.w - 2}" height="${cell.h - 2}" rx="3"/>` +
          `<text class="${step >= 4 ? "cell-dark" : "cell-light"}" x="${m.l + j * cell.w + cell.w / 2}" y="${y + 17}" text-anchor="middle">${esc(o.fmt(v))}</text></g>`,
      );
    });
  });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" style="max-width:${W}px">${parts.join("")}</svg>`;
}
