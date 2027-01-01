import { defineMount } from "../mount";
import type content from "./uk.json";

type Strings = typeof content.strings;
type Key = keyof Strings["models"];
type Part = keyof Strings["parts"];
type Point = [number, number];
type Model = {
  h: number;
  foot: number;
  profile: Point[];
  stem: [number, number, number, number];
  accent: keyof typeof palettes;
  bend?: boolean;
  disk?: number;
  stages?: Point;
};
type Mark = [Part, number, number, number, number];

// All dimensions are in millimetres. Profile knots describe the inner wall above the chamber floor.
const forms: Record<Key, Model> = {
  straight: {
    h: 340,
    foot: 54,
    profile: [
      [0, 20],
      [321, 20]
    ],
    stem: [-32, 142, 7, 1],
    accent: "aqua"
  },
  beaker: {
    h: 340,
    foot: 50,
    profile: [
      [0, 43],
      [1, 44],
      [3, 44.8],
      [7, 45],
      [12, 44.6],
      [23, 42],
      [96, 21.3],
      [100, 20.4],
      [104, 20],
      [321, 20]
    ],
    stem: [-43, 133, 6, 1],
    accent: "amber"
  },
  bubbler: {
    h: 180,
    foot: 43,
    profile: [
      [0, 34],
      [2, 36],
      [5, 37.5],
      [9, 38],
      [40, 38],
      [47, 37.4],
      [55, 35.6],
      [64, 31.4],
      [71, 25.8],
      [77, 20],
      [80, 16],
      [82, 14]
    ],
    stem: [0, 90, -12, 0.75],
    bend: true,
    accent: "mint"
  },
  mini: {
    h: 155,
    foot: 44,
    profile: [
      [0, 30],
      [1, 32],
      [4, 35],
      [8, 38],
      [14, 39.8],
      [21, 40],
      [26, 39.4],
      [33, 37.5],
      [40, 34],
      [47, 28],
      [53, 20],
      [57, 15.7],
      [60, 14],
      [64, 13.5],
      [136, 13.5]
    ],
    stem: [-48, 94, 3, 0.72],
    accent: "violet"
  },
  disc: {
    h: 360,
    foot: 58,
    profile: [
      [0, 28],
      [137, 28],
      [142, 27.7],
      [148, 26],
      [157, 20],
      [162, 18.8],
      [165, 18.5],
      [341, 18.5]
    ],
    stem: [-39, 120, 7, 0.92],
    accent: "indigo",
    disk: 114
  },
  multi: {
    h: 395,
    foot: 58,
    profile: [
      [0, 27],
      [105, 27],
      [109, 25],
      [112, 23],
      [116, 23],
      [120, 25],
      [124, 27],
      [192, 27],
      [196, 25],
      [199, 23],
      [203, 23],
      [207, 25],
      [211, 27],
      [278, 27],
      [283, 26],
      [289, 23],
      [296, 18.5],
      [301, 17],
      [306, 17],
      [376, 17]
    ],
    stem: [-40, 119, 7, 0.9],
    accent: "coral",
    stages: [114, 201]
  }
};
const keys = Object.keys(forms) as Key[];
const qty = (n: number) => Math.round(n * 100) / 100;
const decimalComma = (n: number) =>
  String(Math.round(n * 10) / 10).replace(".", ",");
const point = (x: number, y: number) => qty(x) + " " + qty(y);
function radius(model: Model, z: number) {
  const p = model.profile;
  if (z <= 0) return p[0][1];
  for (let i = 1; i < p.length; i++) {
    const [a, r] = p[i - 1],
      [b, s] = p[i];
    if (z <= b) return r + ((s - r) * (z - a)) / (b - a);
  }
  return p[p.length - 1][1];
}
// Exact volume of each frustum in a rotationally symmetric hollow vessel.
function capacity(model: Model, z: number) {
  let volume = 0;
  for (let i = 1; i < model.profile.length; i++) {
    const [a, r] = model.profile[i - 1],
      b = Math.min(z, model.profile[i][0]);
    if (b <= a) break;
    const s = radius(model, b);
    volume += (Math.PI * (b - a) * (r * r + r * s + s * s)) / 3000;
  }
  return volume;
}
function heightAt(model: Model, ml: number) {
  if (!ml) return 0;
  let lo = 0,
    hi = model.disk || model.stages?.[0] || model.profile.at(-1)![0];
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (capacity(model, mid) < ml) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
const palettes = {
  aqua: ["#03202e", "#075479", "#29bbdc", "#aff6ff", "#067290"],
  amber: ["#391803", "#9d4406", "#fe9226", "#ffe2a8", "#ba560b"],
  mint: ["#002720", "#0b6c53", "#46e5aa", "#c4fff1", "#058071"],
  violet: ["#200d48", "#642aaa", "#b592ff", "#f6e7ff", "#643bce"],
  indigo: ["#0a1f46", "#244da2", "#67aaff", "#d9f2fc", "#356ed2"],
  coral: ["#4c161a", "#931b36", "#ff6b6a", "#ffd3a1", "#e03547"]
};
const paint = (id: string) => "url(#" + id + ")";
const path = (d: string, fill = "none", extra = "") =>
  `<path d="${d}" fill="${fill}" ${extra}/>`;
const line = (d: string, stroke: string, width = 1, opacity = 1, extra = "") =>
  path(
    d,
    "none",
    `stroke="${stroke}" stroke-width="${width}" opacity="${opacity}" stroke-linejoin="round" stroke-linecap="round" ${extra}`
  );
const oval = (
  x: number,
  y: number,
  rx: number,
  ry: number,
  fill: string,
  extra = ""
) =>
  `<ellipse cx="${qty(x)}" cy="${qty(y)}" rx="${qty(rx)}" ry="${qty(ry)}" fill="${fill}" ${extra}/>`;
const rect = (
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  r = 0,
  extra = ""
) =>
  `<rect x="${qty(x)}" y="${qty(y)}" width="${qty(w)}" height="${qty(h)}" rx="${r}" fill="${fill}" ${extra}/>`;
const group = (content: string, attributes = "") =>
  `<g ${attributes}>${content}</g>`;
const translate = (x: number, y: number, content: string) =>
  group(content, `transform="translate(${point(x, y)})"`);
function ring(
  r: number,
  y: number,
  h: number,
  id: Model["accent"],
  inside = true
) {
  const [dark, mid, c, bright] = palettes[id],
    d = Math.min(r * 0.131, 4);
  let g =
    rect(
      -r,
      y - h / 2,
      r * 2,
      h,
      paint(id),
      h * 0.32,
      `stroke="${c}" stroke-opacity=".72" stroke-width=".75"`
    ) +
    oval(0, y + h * 0.33, r - 0.45, d, paint(id)) +
    line(
      `M${-r + 0.8} ${y + h * 0.19} Q0 ${y + h * 1.02} ${r - 0.8} ${y + h * 0.19}`,
      bright,
      0.8,
      0.74
    ) +
    oval(
      0,
      y - h * 0.33,
      r - 0.65,
      d,
      paint(id + "-top"),
      `stroke="${bright}" stroke-width=".85"`
    );
  if (inside)
    g +=
      oval(
        0,
        y - h * 0.33,
        r - 5,
        d * 0.67,
        dark,
        `stroke="${mid}" stroke-width="1.1"`
      ) + oval(0, y - h * 0.33, r - 6, d * 0.49, "#0b1319");
  return (
    g +
    line(
      `M${-r * 0.76} ${y - h * 0.18} q${r * 0.28} ${d * 0.75} ${r * 0.43} ${d * 0.59}`,
      "#fff",
      0.95,
      0.9
    )
  );
}
function contour(model: Model, extra = 0): Point[] {
  return model.profile.map(([y, r]) => [r + extra, -10 - y]);
}
function both(points: Point[]) {
  return (
    "M" +
    points.map(([x, y]) => point(-x, y)).join("L") +
    "L" +
    points
      .slice()
      .reverse()
      .map(([x, y]) => point(x, y))
      .join("L") +
    "Z"
  );
}
function sideTrail(points: Point[], sign: number, fraction: number) {
  return "M" + points.map(([x, y]) => point(sign * fraction * x, y)).join("L");
}
function foot(model: Model) {
  const r = model.foot,
    id = model.accent;
  return (
    oval(0, 2, r * 1.48, 11, paint("floor-shadow")) +
    oval(0, 3, r * 1.31, 6.1, paint(id + "-pool")) +
    ring(r, -6, 7, id, false) +
    oval(
      0,
      -8,
      r - 4,
      3.3,
      paint("lens"),
      `stroke="${palettes[id][3]}" stroke-opacity=".85" stroke-width=".8"`
    ) +
    line(`M${-r + 6} -6 Q-6 .5 ${r - 6} -6`, "#ebffff", 0.9, 0.79)
  );
}
function surface(model: Model, mm: number, bottom = 10, rOverride?: number) {
  if (mm < 0.02) return "";
  const curve = model.profile
    .filter(([h]) => h < mm)
    .map(([h, r]): Point => [rOverride || r, -bottom - h]);
  const w = rOverride || radius(model, mm),
    y = -bottom - mm,
    d = Math.min(3.5, w * 0.108, mm / 3);
  curve.push([w, y]);
  const body = both(curve);
  return (
    path(body, paint("water-shade"), 'opacity=".91"') +
    path(body, paint("water-sheen")) +
    oval(
      0,
      y,
      w,
      d,
      paint("plane"),
      'fill-opacity=".8" stroke="#aee8ff" stroke-width=".75"'
    ) +
    line(
      `M${-w + 0.5} ${y} Q0 ${y + d * 2} ${w - 0.5} ${y}`,
      "#e3ffff",
      0.95,
      0.96
    ) +
    line(`M${-w * 0.8} ${y + 0.65} l${w * 0.42} ${d * 0.4}`, "white", 1.2)
  );
}
function airPath(d: string) {
  return group(
    line(d, "#196984", 3.6, 0.71) + line(d, "#abf7ff", 2.35, 1, 'class="air"'),
    'class="cut"'
  );
}
function airDots(
  x: number,
  y: number,
  distance: number,
  spread = 10,
  count = 11
) {
  if (distance <= 0.8) return "";
  let dots = "";
  for (let i = 0; i < count; i++) {
    const r = [1, 1.5, 2.15, 1.19, 1.76, 0.84][i % 6];
    const dx = spread * Math.sin(i * 8.71);
    dots += group(
      oval(0, 0, r, r, paint("mist"), 'stroke="#dbfaff" stroke-width=".27"') +
        oval(-0.22 * r, -0.44 * r, r * 0.3, r * 0.16, "#fff"),
      `class="pearl" style="--rise:${-qty(distance)}px;--sway:${qty(dx)}px;--lag:${qty((-1.35 * i) / count)}s"`
    );
  }
  return translate(x, y, group(dots, 'class="cut"'));
}

function shaftPosition(m: Model, d: number): Point {
  const [angle, , x] = m.stem;
  return [
    x + d * Math.sin((angle * Math.PI) / 180),
    -19 - d * Math.cos((angle * Math.PI) / 180)
  ];
}
function inlet(m: Model, silhouette = false) {
  const [angle, d, x, k] = m.stem,
    id = m.accent;
  const transform = `transform="translate(${x} -19) rotate(${angle})"`;
  const y = -d;
  const glass = paint("tube");
  const outline =
    "M-8 3 L-10 -7 Q-20 -16 -20 -30 Q-23 -31 -22 -36 Q-22 -39 -18 -39 H18 Q22 -39 22 -36 Q23 -31 20 -30 Q20 -16 10 -7 L8 3Z";
  const bowl = `transform="translate(0 ${y}) scale(${k})"`;
  if (silhouette)
    return group(
      rect(-7, y, 14, d, "currentColor", 3) +
        rect(-12, y, 24, 19, "currentColor", 3) +
        group(path(outline, "currentColor"), bowl),
      transform
    );
  let tube =
    rect(
      -6.8,
      y,
      13.6,
      d,
      glass,
      1.6,
      'opacity=".85" stroke="#bedcea" stroke-width=".7"'
    ) +
    rect(-3.6, y, 7.2, d, "#132a38", 1, 'opacity=".8"') +
    oval(0, 0, 6.5, 1.4, "#152731", 'stroke="#acc8d7" stroke-width=".7"') +
    line(`M-5.8 -2V${y + 6}`, "#e6ffff", 0.75, 0.6);
  const at = m.bend ? 28 : d * 0.45;
  tube +=
    rect(
      -9.4,
      y + 4,
      18.8,
      at,
      glass,
      3,
      'opacity=".83" stroke="#cbe4ea" stroke-width=".8"'
    ) +
    rect(
      -10,
      y + 2,
      20,
      18,
      paint("frost"),
      2,
      'stroke="#b6d0de" stroke-width=".65"'
    ) +
    ring(12, y + 2, 5, id, false) +
    ring(10.5, y + 20, 3.2, id, false);
  for (let i = 0; i < 6; i++)
    tube += line(`M-9 ${y + 6 + i * 2}h18`, "#ffffff", 0.7, 0.23);
  const cup =
    path(outline, paint(id), `stroke="${palettes[id][2]}" stroke-width=".95"`) +
    path(
      "M-16 -34Q-15 -17 -5 -12L-4 -2 H4L5 -12 Q15 -17 16 -34Z",
      "#0f171f",
      'opacity=".84"'
    ) +
    line("M-17 -29 Q-16 -19 -10 -14", "#fff", 1.55, 0.85) +
    line("M14 -29 Q13 -20 9 -17", "#fff", 2.8, 0.64) +
    ring(22, -35, 5.8, id) +
    ring(9.8, -4, 4, id, false);
  return group(
    group(tube, 'data-part="shaft"') +
      group(cup, bowl + ' data-part="bowl"') +
      airPath(`M0 ${y - 43 * k} V-1`) +
      rect(-13, y + 2, 26, 22, "transparent", 2, 'data-part="joint"'),
    transform
  );
}
function bentPipe(m: Model, silhouette = false) {
  const d = "M7 -86 C8 -107 13 -124 35 -133 S68 -145 68 -170";
  if (silhouette)
    return (
      line(d, "currentColor", 24) + rect(52, -178, 32, 8, "currentColor", 3)
    );
  const a =
    line(d, "#aeccda", 24) +
    line(d, "#263643", 22.3) +
    line(d, "#7292a2", 18) +
    line(d, "#172832", 14) +
    line(
      "M-2 -81 C-2 -116 12 -133 33 -141 Q59 -151 59 -168",
      "#ddf6ff",
      2.2,
      0.85
    ) +
    line(
      "M15 -89 C16 -107 23 -118 40 -126 Q77 -140 77 -167",
      "#daf6ff",
      1.5,
      0.68
    ) +
    translate(68, 0, ring(16, -174, 9, m.accent));
  return group(a, 'data-part="rim"');
}
function partition(m: Model, base: number) {
  const disc = !!m.disk,
    id = m.accent;
  let body = surface(m, disc ? 19 : 23, base, disc ? 27.9 : 25);
  if (disc) {
    body += rect(
      -28,
      -base - 3,
      56,
      6,
      paint("tube"),
      2,
      'stroke="#bae3fc" stroke-width=".8"'
    );
    for (let j = -5; j <= 5; j++) {
      body += oval(
        j * 4.8,
        -base - 1,
        1.58,
        2.16,
        "#143851",
        'stroke="#ceeeff" stroke-width=".6"'
      );
      if (j % 2 === 0) body += airDots(j * 4.5, -base - 3, 16, 3.6, 4);
    }
    body += airPath(`M0 ${-base + 6} V${-base - 19}`);
  } else {
    body += translate(
      0,
      -base,
      rect(
        -24,
        -3,
        48,
        5.5,
        paint("tube"),
        2,
        'stroke="#bddcee" stroke-width=".6"'
      ) +
        rect(
          -5,
          -42,
          10,
          45,
          paint("tube"),
          1,
          'stroke="#e1ffff" stroke-width=".7"'
        ) +
        path(
          "M-16 -8 V-36 Q-16 -55 0 -55 Q16 -55 16 -36V-8Z",
          paint("vessel"),
          'stroke="#c5e4fc" stroke-width="1"'
        ) +
        line("M-12 -17 V-37 Q-12 -46 -5 -49", "#ecffff", 1.2, 0.93) +
        [-12, -6, 0, 6, 12]
          .map((v) => line("M" + v + " -8v-6", "#082f4c", 2.9))
          .join("") +
        line("M-15 -7 H15", "#e3fdff", 1, 0.78) +
        airPath("M0 5V-42C0 -49 11 -49 11 -39V-9") +
        airDots(12, -8, 15, 6, 7) +
        airDots(-12, -8, 15, 6, 7) +
        airPath("M0 -43C0 -49 -11 -49 -11 -39V-9") +
        airPath("M19 -23Q22 -51 0 -61")
    );
  }
  return group(
    body + ring(disc ? 33.7 : 28.8, -base, 4.2, id, false),
    `data-part="${disc ? "disk" : "stages"}"`
  );
}
function flow(m: Model, depth: number) {
  const start = m.stem[2],
    top = -(depth + 10);
  let y = Math.min(-19, top),
    out = "";
  if (depth > 9)
    out += airDots(
      start,
      -19,
      depth - 9,
      10,
      Math.min(24, Math.ceil(depth / 3) + 8)
    );
  const levels = m.stages ? [...m.stages] : [];
  if (m.disk) levels.push(m.disk);
  for (let i = 0; i < levels.length; i++) {
    const base = levels[i];
    out += airPath(
      `M${i ? 0 : start} ${y} Q0 ${(y - base) / 2} 0 ${-base + 4}`
    );
    y = -base - (m.disk ? 19 : 61);
  }
  const end = m.bend
    ? "L7 -86 C8 -107 13 -124 35 -133 S68 -145 68 -170V-178"
    : `L0 ${-m.h + 1}`;
  return (
    out +
    airPath(`M${levels.length ? 0 : start} ${y} Q0 ${y - 7} 0 ${y - 14} ${end}`)
  );
}
function vessel(key: Key, depth: number, silhouette = false) {
  const m = forms[key],
    id = m.accent,
    outer = contour(m, 4.5);
  const r = outer.at(-1)![0];
  if (!m.bend) outer.push([r, -m.h + 7]);
  const outline = both(outer);
  if (silhouette) {
    let filled =
      path(outline, "currentColor") +
      rect(-m.foot, -11, m.foot * 2, 10, "currentColor", 4) +
      inlet(m, true);
    filled += m.bend
      ? bentPipe(m, true)
      : rect(-r - 5, -m.h, r * 2 + 10, 12, "currentColor", 4);
    for (const y of m.stages || (m.disk ? [m.disk] : [])) {
      filled +=
        rect(-r - 7, -y - 3, r * 2 + 14, 6, "currentColor", 2) +
        rect(-18, -y - 1, 36, 3.2, "#22282f", 1);
    }
    return filled;
  }
  let result = foot(m);
  if (m.bend) result += bentPipe(m);
  result += group(
    path(outline, paint("vessel"), 'stroke="#a2bccc" stroke-width=".95"') +
      path(outline, paint("cool")) +
      surface(m, depth),
    'data-part="basin"'
  );
  if (m.disk) result += partition(m, m.disk);
  if (m.stages)
    m.stages.forEach((z) => {
      result += partition(m, z);
    });
  result += inlet(m);
  let front =
    path(outline, paint("lens"), 'opacity=".65"') +
    line(sideTrail(outer, 1, 0.963), "#e5ffff", 0.78, 0.73) +
    line(sideTrail(outer, -1, 0.963), "#e7faff", 0.95, 0.73) +
    line(sideTrail(outer, -1, 0.795), "#cef3ff", 1.5, 0.5) +
    line(sideTrail(outer, 1, 0.747), "#ebffff", 0.67, 0.29) +
    line(sideTrail(outer, -1, 0.637), "#f6ffff", 3, 0.13) +
    line(sideTrail(outer, 1, 0.875), "#edffff", 0.75, 0.5);
  if (!m.bend) {
    const neck = m.profile.at(-2)![0],
      startY = -m.h + 11;
    const length = Math.max(23, Math.min(m.h * 0.55, m.h - neck - 24));
    front +=
      rect(-r * 0.78, startY + 1, 2.4, length, paint("shine"), 1.2) +
      rect(r * 0.64, startY + 4, 1, length * 0.75, paint("shine"), 0.5);
    result += group(
      ring(r + 4.6, -m.h + 6.8, 10.7, id) +
        ring(r + 0.45, -m.h + 18, 1.75, id, false) +
        ring(r + 0.38, -m.h + 22, 1, id, false),
      'data-part="rim"'
    );
  }
  if (key === "beaker" || key === "mini")
    front += line(sideTrail(outer.slice(2, 7), -1, 0.86), "#f6ffff", 2.4, 0.66);
  result += group(
    path(outline, paint("vessel"), 'opacity=".74"') +
      path(outline, paint("lens"), 'opacity=".24"'),
    'class="outer-surface" pointer-events="none"'
  );
  result +=
    group(front, 'pointer-events="none"') +
    group(flow(m, depth), 'pointer-events="none"');
  return result;
}
function ruler(unit: string) {
  let ticks = "";
  for (let i = 0; i <= 40; i++) {
    const y = 424 - 10 * i;
    const len = i % 10 === 0 ? 16 : i % 5 === 0 ? 10 : 4;
    if (i % 10 === 0)
      ticks += `<text x="320" y="${y + 5}" text-anchor="middle">${i}</text>`;
    for (const dir of [-1, 1]) {
      const x = i % 10 === 0 ? 320 + dir * 19 : 320 + dir * (35 - len);
      ticks += line(
        `M${x} ${y}h${len * dir}`,
        "#d6e2f4",
        1.15,
        i % 10 === 0 ? 0.7 : 0.28
      );
    }
  }
  return group(
    ticks + '<text x="320" y="454" text-anchor="middle">' + unit + "</text>",
    'class="ruler"'
  );
}
function comparison(a: Key, b: Key, ml: number, unit: string) {
  let out = ruler(unit);
  [a, b].forEach((key, i) => {
    const m = forms[key],
      level = heightAt(m, ml),
      x = i ? 465 : 175,
      y = 424;
    const dir = i ? -1 : 1,
      yLine = 414 - level;
    let graphics = vessel(key, level);
    if (ml) {
      const w = radius(m, level);
      graphics +=
        line(
          `M${w + 3} ${-level - 10} H100`,
          "#94e3fc",
          1.3,
          0.85,
          'stroke-dasharray="4 4"'
        ) + oval(w + 3, -level - 10, 2.8, 2.8, "#b8f0ff");
    }
    out += group(graphics, `transform="translate(${x} ${y}) scale(${dir} 1)"`);
    const itemLabel = `<text class="level-number" text-anchor="middle" x="${x + dir * 78}" y="${yLine - 10}">${decimalComma(level / 10)} ${unit}</text>`;
    out += ml ? itemLabel : "";
  });
  return out;
}
function anatomy(key: Key, ml: number, selected: Part) {
  const model = forms[key];
  const scale = Math.min(
    390 / model.h,
    model.bend ? 1.94 : key === "mini" ? 2.16 : 1.54
  );
  const x = model.bend ? 305 : 355;
  const y = (460 + model.h * scale) / 2;
  const relative = ([a, b]: Point): Point => [x + a * scale, y + b * scale];
  let art = group(
    vessel(key, heightAt(model, ml)),
    `transform="translate(${x} ${y}) scale(${scale})"`
  );
  const [, d, , k] = model.stem;
  const marks: Mark[] = [
    [
      "bowl",
      ...relative(shaftPosition(model, d + 24 * k)),
      0,
      model.bend ? 81 : 183
    ],
    [
      "joint",
      ...relative(shaftPosition(model, d - 10)),
      0,
      model.bend ? 187 : 279
    ],
    ["shaft", ...relative(shaftPosition(model, 19)), 0, model.bend ? 350 : 392],
    [
      "rim",
      ...relative(model.bend ? [68, -model.h + 8] : [18, -model.h + 7]),
      1,
      66
    ],
    ["basin", ...relative([radius(model, 22), -32]), 1, 357]
  ];
  if (model.disk) marks.push(["disk", ...relative([22, -model.disk]), 1, 209]);
  if (model.stages)
    marks.push(["stages", ...relative([16, -model.stages[1] - 23]), 1, 209]);
  for (const [id, tx, ty, side, cy] of marks) {
    const on = selected === id,
      a = side ? (["stages", "disk"].includes(id) ? 424 : 450) : 137,
      b = side ? (["stages", "disk"].includes(id) ? 408 : 438) : 168;
    const clr = on ? "#ff9b3d" : "#d2d9e2";
    art += line(
      `M${a} ${cy}H${b}L${point(tx, ty)}`,
      clr,
      on ? 2.4 : 1.4,
      on ? 1 : 0.74,
      'pointer-events="none"'
    );
    art += group(
      oval(
        tx,
        ty,
        on ? 14 : 9,
        on ? 14 : 9,
        clr,
        `opacity="${on ? 0.3 : 0.14}"`
      ) +
        oval(tx, ty, on ? 6 : 4, on ? 6 : 4, clr) +
        oval(tx, ty, 28, 28, "transparent"),
      `data-part="${id}"`
    );
  }
  return { art, marks };
}
function shadow(key: Key, silhouette = true) {
  const m = forms[key],
    size = key === "bubbler" ? 1.45 : key === "mini" ? 1.8 : 1;
  const scale = 0.702 * size;
  const y = (290 + m.h * scale) / 2;
  return `<g transform="translate(${m.bend ? 112 : 150} ${y}) scale(${scale})">${vessel(key, 0, silhouette)}</g>`;
}

function shuffle(array: Key[]) {
  const clone = array.slice();
  for (let i = clone.length - 1; i > 0; i--) {
    const k = Math.floor(Math.random() * (i + 1));
    [clone[i], clone[k]] = [clone[k], clone[i]];
  }
  return clone;
}

function isKey(key: string | undefined): key is Key {
  return keys.some((item) => item === key);
}

export const mount = defineMount(({ root, strings, signal, bringIntoView }) => {
  const missing = (name: string): never => {
    throw new Error("The guide has no " + name);
  };
  const find = <T extends Element = HTMLElement>(selector: string) =>
    root.querySelector<T>(selector) ?? missing(selector);
  const all = <T extends Element = HTMLElement>(selector: string) => {
    const list = Array.from(root.querySelectorAll<T>(selector));
    if (!list.length) missing(selector);
    return list;
  };
  const lab = find(".lab"),
    modes = find(".modes"),
    figure = find("#model"),
    canvas = find<SVGGElement>("#render");
  const lead = find(".lead"),
    introCopy = lead.textContent;
  const names = find(".nameplates"),
    parts = find("#parts");
  const compare = find('button#compare[aria-controls="compare-panel"]');
  const explore = find('button#explore[aria-controls="study-panel"]');
  const comparePanel = find("#compare-panel"),
    studyPanel = find("#study-panel");
  const reset = find("button#reset"),
    exchange = find("button#exchange");
  const volume = find<HTMLInputElement>(
    'input#volume[type="range"][min="0"][max="150"][step="5"]'
  );
  const amount = find<HTMLOutputElement>("output#amount");
  const cutaway = find<HTMLInputElement>('input#cutaway[type="checkbox"]');
  const motionButton = find<HTMLButtonElement>("button#motion"),
    motionText = find("#motion span"),
    motionIcon = find("#motion use");
  find("#pause");
  find("#play");
  const leftName = find("#name-left b"),
    rightName = find("#name-right b");
  const leftHeight = find("#name-left span"),
    rightHeight = find("#name-right span");
  const result = find("#result"),
    resultText = find("#result-text");
  const sceneTitle = find("#scene-title"),
    sceneDesc = find("#scene-desc"),
    scale = find("#scale");
  const category = find("#category"),
    partTitle = find("#part-title"),
    partCopy = find("#part-copy");
  const game = find(".game"),
    silhouette = find("#shadow"),
    roundLabel = find("#round"),
    score = find("#score");
  const answers = find("#answers"),
    next = find("button#next"),
    prompt = find("#prompt"),
    progress = find("#progress");

  function modelSelect(selector: string) {
    const select = find<HTMLSelectElement>(selector);
    const values = Array.from(select.options, (option) => option.value);
    if (values.length !== keys.length || !keys.every((k) => values.includes(k)))
      missing(selector + " option[value]");
    return select;
  }
  const left = modelSelect("select#left"),
    right = modelSelect("select#right");
  const modelButtons = (selector: string) => {
    const buttons = new Map<HTMLButtonElement, Key>();
    for (const button of all<HTMLButtonElement>(selector)) {
      const key = button.dataset.key;
      if (button.tagName !== "BUTTON" || !isKey(key))
        return missing(selector + "[data-key]");
      buttons.set(button, key);
    }
    if (
      buttons.size !== keys.length ||
      new Set(buttons.values()).size !== keys.length
    )
      missing(selector + "[data-key]");
    return buttons;
  };
  const pickers = modelButtons(".form-picker button"),
    inspectors = modelButtons(".inspect");
  const plates = all(".plate").map((plate) => {
    const button = plate
      .closest(".specimen")
      ?.querySelector<HTMLButtonElement>(".inspect");
    if (!button || !inspectors.has(button))
      return missing(".specimen .inspect");
    return { plate, button };
  });
  if (
    plates.length !== inspectors.size ||
    new Set(plates.map((p) => p.button)).size !== inspectors.size
  )
    missing(".plate with a matching .inspect");
  const demos = all(".text-action").map((button) => {
    const demo = button.dataset.demo;
    if (
      button.tagName !== "BUTTON" ||
      (demo !== "baseline" && demo !== "chambers")
    )
      return missing(".text-action[data-demo]");
    return { button, demo };
  });
  if (new Set(demos.map((d) => d.demo)).size !== 2)
    missing(".text-action[data-demo]");
  const menu = all<HTMLAnchorElement>(".toc a");
  const sections = menu.map((link) => {
    const id = link.hash.slice(1);
    if (!id) missing(".toc a[href]");
    return find("#" + CSS.escape(id));
  });
  const gameLink = find<HTMLAnchorElement>(".game-link");
  if (gameLink.hash !== "#guess" || !menu.includes(gameLink))
    missing('.game-link[href="#guess"]');

  const text = strings as Strings;
  const cm = (mm: number) => decimalComma(mm / 10) + " " + text.centimetres;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const narrow = window.matchMedia("(max-width:767px)");
  const state: {
    mode: "compare" | "study";
    a: Key;
    b: Key;
    ml: number;
    key: Key;
    part: Part;
    paused: boolean;
  } = {
    mode: "compare",
    a: "straight",
    b: "beaker",
    ml: 120,
    key: "straight",
    part: "basin",
    paused: reduced.matches
  };
  // The site header covers the top of the window.
  const viewTop = () =>
    parseFloat(window.getComputedStyle(root).getPropertyValue("--guide-top")) ||
    0;
  function shift(target: HTMLElement) {
    bringIntoView(target, {
      behavior: reduced.matches ? "instant" : "smooth",
      block: "start"
    });
  }
  function motion() {
    figure.classList.toggle("still", state.paused);
    figure.classList.toggle("exterior", !cutaway.checked);
    motionButton.disabled = !cutaway.checked;
    motionText.textContent = state.paused ? text.play : text.pause;
    motionIcon.setAttribute("href", state.paused ? "#play" : "#pause");
    motionButton.setAttribute(
      "aria-label",
      !cutaway.checked
        ? text.cutawayOnly
        : state.paused
          ? text.resumeMotion
          : text.pauseMotion
    );
  }
  function describePair(difference: number) {
    const { a, b, ml } = state;
    const extras = [a, b].some((key) => forms[key].stages || forms[key].disk);
    if (!ml) return extras ? text.emptyLower : text.empty;
    if (Math.abs(difference) < 1) return text.equal;
    if ([a, b].includes("straight") && [a, b].includes("beaker"))
      return text.straightBeaker;
    return (
      text.higher.replace("{side}", difference > 0 ? text.left : text.right) +
      (extras ? " " + text.lowerOnly : "")
    );
  }
  function explainMode() {
    const { a, b, ml } = state;
    lead.textContent =
      state.mode === "study"
        ? text.study
        : a === "straight" && b === "beaker" && ml === 120
          ? introCopy
          : text.compare;
  }
  function comparePair() {
    const { a, b, ml } = state;
    explainMode();
    const first = text.models[a],
      second = text.models[b];
    const h1 = heightAt(forms[a], ml),
      h2 = heightAt(forms[b], ml);
    const delta = Math.round(h1) - Math.round(h2);
    left.value = a;
    right.value = b;
    volume.value = String(ml);
    volume.setAttribute(
      "aria-valuetext",
      text.volume.replace("{ml}", String(ml))
    );
    volume.style.setProperty("--fill", (ml / 150) * 100 + "%");
    amount.value = text.amount.replace("{ml}", String(ml));
    leftName.textContent = first.name;
    rightName.textContent = second.name;
    leftHeight.textContent = cm(forms[a].h);
    rightHeight.textContent = cm(forms[b].h);
    result.textContent = text.difference.replace(
      "{height}",
      cm(Math.abs(delta))
    );
    resultText.textContent = describePair(delta);
    sceneTitle.textContent = text.scene
      .replace("{left}", first.name)
      .replace("{right}", second.name);
    sceneDesc.textContent = text.levels
      .replace("{ml}", String(ml))
      .replace("{left}", cm(h1))
      .replace("{right}", cm(h2));
    canvas.innerHTML = comparison(a, b, ml, text.centimetres);
    Array.from(canvas.children)
      .slice(1)
      .forEach((node, i) => node.setAttribute("data-model", i ? b : a));
    scale.textContent = text.scale;
  }

  const callouts = new Map<HTMLButtonElement, Part>();
  function study(focus = false) {
    const { key, part } = state,
      model = text.models[key];
    explainMode();
    const { art, marks } = anatomy(key, 120, part);
    canvas.innerHTML = art;
    if (parts.dataset.key !== key || !callouts.size) {
      parts.replaceChildren();
      parts.dataset.key = key;
      callouts.clear();
      for (const [id, , , side, cy] of marks) {
        const button = root.ownerDocument.createElement("button");
        button.type = "button";
        button.className = "callout " + (side ? "right-hand" : "left-hand");
        button.textContent =
          id === "disk" ? text.diskLabel : text.parts[id].title;
        button.id = "part-" + id;
        button.style.top = (cy / 474) * 100 + "%";
        callouts.set(button, id);
        parts.append(button);
      }
    }
    callouts.forEach((id, button) =>
      button.setAttribute("aria-pressed", String(part === id))
    );
    pickers.forEach((id, button) =>
      button.setAttribute("aria-pressed", String(key === id))
    );
    const { title, definition } = text.parts[part];
    const body = part === "basin" ? model.basin : definition;
    category.textContent = model.name + " · " + cm(forms[key].h);
    partTitle.textContent = title;
    partCopy.textContent = body;
    sceneTitle.textContent = model.name + ". " + title;
    sceneDesc.textContent = body;
    scale.textContent =
      model.name + " · " + cm(forms[key].h).replace(" ", "\u00a0");
    if (focus && narrow.matches) {
      const top = figure.getBoundingClientRect().top;
      if (top > window.innerHeight * 0.22 || top < viewTop()) shift(figure);
    }
  }
  function setMode(mode: typeof state.mode, move = false) {
    state.mode = mode;
    const isCompare = mode === "compare";
    lab.classList.toggle("studying", !isCompare);
    compare.setAttribute("aria-pressed", String(isCompare));
    explore.setAttribute("aria-pressed", String(!isCompare));
    comparePanel.hidden = !isCompare;
    studyPanel.hidden = isCompare;
    parts.hidden = isCompare;
    names.hidden = !isCompare;
    if (isCompare) comparePair();
    else study();
    motion();
    if (move) shift(narrow.matches ? modes : lab);
  }
  function examine(key: Key, part: Part = "basin", move = false) {
    state.key = key;
    state.part = part;
    cutaway.checked = true;
    setMode("study", move);
  }
  function demo(a: Key = "straight", b: Key = "beaker", move = false) {
    state.a = a;
    state.b = b;
    state.ml = 120;
    state.paused = reduced.matches;
    cutaway.checked = true;
    setMode("compare", move);
  }
  function assign(side: "a" | "b", value: string) {
    if (!isKey(value)) return;
    const other = side === "a" ? "b" : "a";
    if (state[other] === value) state[other] = state[side];
    state[side] = value;
    state.key = value;
    state.part = "basin";
    comparePair();
  }

  compare.addEventListener("click", () => setMode("compare"), { signal });
  explore.addEventListener(
    "click",
    () => {
      examine(state.key, state.part);
      if (narrow.matches) shift(modes);
    },
    { signal }
  );
  reset.addEventListener(
    "click",
    () => {
      state.key = "straight";
      state.part = "basin";
      demo();
    },
    { signal }
  );
  exchange.addEventListener(
    "click",
    () => {
      [state.a, state.b] = [state.b, state.a];
      comparePair();
    },
    { signal }
  );
  left.addEventListener("change", () => assign("a", left.value), { signal });
  right.addEventListener("change", () => assign("b", right.value), { signal });
  volume.addEventListener(
    "input",
    () => {
      state.ml = volume.valueAsNumber;
      comparePair();
    },
    { signal }
  );
  cutaway.addEventListener("change", motion, { signal });
  motionButton.addEventListener(
    "click",
    () => {
      state.paused = !state.paused;
      motion();
    },
    { signal }
  );
  reduced.addEventListener?.(
    "change",
    (event) => {
      state.paused = event.matches;
      motion();
    },
    { signal }
  );
  canvas.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const hit = event.target
        .closest("[data-part]")
        ?.getAttribute("data-part") as Part | null;
      const model = event.target
        .closest("[data-model]")
        ?.getAttribute("data-model");
      if (state.mode === "compare") {
        if (!model || !isKey(model)) return;
        examine(model, hit || "basin");
        if (narrow.matches) shift(figure);
      } else if (hit) {
        state.part = hit;
        study(true);
      }
    },
    { signal }
  );
  parts.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest("button");
      const part = button && callouts.get(button);
      if (part) {
        state.part = part;
        study(true);
      }
    },
    { signal }
  );
  const defaultPart = (key: Key): Part =>
    forms[key].disk ? "disk" : forms[key].stages ? "stages" : "basin";
  pickers.forEach((key, button) =>
    button.addEventListener(
      "click",
      () => {
        state.key = key;
        state.part = defaultPart(key);
        study(true);
      },
      { signal }
    )
  );
  for (const { plate, button } of plates)
    plate.addEventListener("click", () => button.click(), { signal });
  inspectors.forEach((key, button) =>
    button.addEventListener(
      "click",
      () => {
        examine(key, key === "bubbler" ? "rim" : defaultPart(key), true);
        figure.focus({ preventScroll: true });
      },
      { signal }
    )
  );
  for (const { button, demo: example } of demos)
    button.addEventListener(
      "click",
      () => {
        if (example === "chambers") demo("disc", "multi", true);
        else demo("straight", "beaker", true);
        figure.focus({ preventScroll: true });
      },
      { signal }
    );

  let order: Key[],
    round: number,
    results: boolean[],
    done: boolean,
    locked: boolean;
  const options = new Map<HTMLButtonElement, Key>();
  function tally(template: string, n: number) {
    return template
      .replace("{n}", String(n))
      .replace("{total}", String(order.length));
  }
  function displayScore() {
    roundLabel.textContent = done ? text.done : tally(text.round, round + 1);
    score.textContent = tally(text.score, results.filter(Boolean).length);
    progress.innerHTML = order
      .map(
        (_, i) =>
          '<i class="' +
          (i < results.length
            ? results[i]
              ? "ok"
              : "miss"
            : i === round
              ? "live"
              : "") +
          '"></i>'
      )
      .join("");
  }
  function showOptions(choices: Key[]) {
    answers.hidden = !choices.length;
    answers.replaceChildren();
    options.clear();
    for (const option of choices) {
      const button = root.ownerDocument.createElement("button");
      button.type = "button";
      button.textContent = text.models[option].name;
      if (!done) button.dataset.answer = option;
      options.set(button, option);
      answers.append(button);
    }
  }
  function showRound(useFocus: boolean) {
    locked = false;
    const key = order[round];
    silhouette.innerHTML =
      '<title id="silhouette-caption">' +
      text.models[key].visual +
      "</title>" +
      shadow(key);
    prompt.innerHTML = '<h3 tabindex="-1">' + text.question + "</h3>";
    next.hidden = true;
    showOptions(
      shuffle([
        key,
        ...shuffle(keys.filter((item) => item !== key)).slice(0, 2)
      ])
    );
    displayScore();
    if (useFocus) prompt.querySelector("h3")?.focus({ preventScroll: true });
  }
  function answer(option: Key) {
    if (locked) return;
    locked = true;
    const key = order[round],
      model = text.models[key];
    const correct = key === option;
    results.push(correct);
    silhouette.innerHTML =
      '<title id="silhouette-caption">' +
      model.name +
      "</title>" +
      shadow(key, false);
    prompt.innerHTML =
      "<h3>" +
      (correct ? text.correct : text.incorrect) +
      " " +
      model.label +
      "</h3><p>" +
      model.outline +
      "</p>";
    answers.hidden = true;
    next.textContent = round === keys.length - 1 ? text.showResult : text.next;
    next.hidden = false;
    displayScore();
    next.focus({ preventScroll: true });
  }
  function finish() {
    done = true;
    displayScore();
    const count = results.filter(Boolean).length;
    const missed = order.filter((_, i) => !results[i]);
    const heading =
      count === keys.length ? text.allCorrect : tally(text.result, count);
    const feedback = missed.length ? text.retry : text.perfect;
    prompt.innerHTML = "<h3>" + heading + "</h3><p>" + feedback + "</p>";
    showOptions(missed);
    next.textContent = text.restart;
    next.focus({ preventScroll: true });
  }
  function startGame(restart = false) {
    order = shuffle(keys);
    round = 0;
    results = [];
    done = false;
    showRound(restart);
  }
  answers.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest("button");
      const key = button && options.get(button);
      if (!key) return;
      if (done) examine(key, "basin", true);
      else answer(key);
    },
    { signal }
  );
  next.addEventListener(
    "click",
    () => {
      if (done) startGame(true);
      else if (round === order.length - 1) finish();
      else {
        round++;
        showRound(true);
      }
      const box = game.getBoundingClientRect();
      if (box.top < viewTop() - 20 || box.bottom > window.innerHeight + 30)
        shift(game);
    },
    { signal }
  );
  function highlight() {
    let current = 0;
    const top = viewTop();
    const cursor = top + (window.innerHeight - top) * 0.32;
    sections.forEach((section, i) => {
      if (section.getBoundingClientRect().top <= cursor) current = i;
    });
    if (root.getBoundingClientRect().bottom < window.innerHeight + 4)
      current = menu.length - 1;
    menu.forEach((item, i) => {
      if (i === current) item.setAttribute("aria-current", "location");
      else item.removeAttribute("aria-current");
    });
  }
  window.addEventListener("scroll", highlight, { passive: true, signal });
  window.addEventListener("resize", highlight, { signal });
  startGame();
  setMode("compare");
  highlight();
  root.classList.add("enhanced");
});
