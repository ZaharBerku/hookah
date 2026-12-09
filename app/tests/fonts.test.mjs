import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { src } from "./support/load-tsx.mjs";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const fontsCss = readFileSync(resolve(src, "app/fonts.css"), "utf8");

const faces = [...fontsCss.matchAll(/@font-face\s*{([^}]*)}/g)].map(
  ([, body]) =>
    Object.fromEntries(
      [...body.matchAll(/([\w-]+)\s*:\s*([^;]+);?/g)].map(([, key, value]) => [
        key,
        value.replace(/\s+/g, " ").trim()
      ])
    )
);
const family = (name) =>
  faces.filter((face) => face["font-family"].replace(/"/g, "") === name);
const fileOf = (face) => face.src.match(/url\(\/fonts\/([^)]+)\)/)?.[1];

const codePoints = (range) =>
  range.split(",").flatMap((part) => {
    const [from, to = from] = part.trim().replace("U+", "").split("-");
    const start = parseInt(from, 16);
    return Array.from(
      { length: parseInt(to, 16) - start + 1 },
      (_, i) => start + i
    );
  });

test("Inter covers cyrillic and latin, each subset in its own file", () => {
  const inter = family("Inter");
  assert.equal(inter.length, 8);
  const ranges = inter.map((face) => face["unicode-range"]);
  assert.ok(ranges.some((range) => range.includes("U+0400-045F")));
  assert.equal(new Set(inter.map(fileOf)).size, 8);
});

test("accented latin letters load only on pages that use them", () => {
  const inter = family("Inter");
  const core = inter.find((face) =>
    face["unicode-range"].startsWith("U+0000-00BF")
  );
  const accented = inter.find((face) =>
    face["unicode-range"].startsWith("U+00C0")
  );
  const covered = new Set(
    [core, accented].flatMap((face) => codePoints(face["unicode-range"]))
  );
  for (let code = 0; code <= 0xff; code += 1) assert.ok(covered.has(code));
  assert.ok(
    codePoints(core["unicode-range"]).includes(0xd8),
    "Ø (diameter) stays in the core file"
  );
  assert.ok(!codePoints(core["unicode-range"]).includes(0xe9));
});

test("the fonts every page loads stay small", () => {
  const files = [
    family("Inter Hryvnia")[0],
    ...family("Inter").filter((face) =>
      /U\+0000-|U\+0400-045F/.test(face["unicode-range"])
    )
  ].map(fileOf);
  assert.equal(files.length, 3);
  const total = files.reduce(
    (sum, file) => sum + statSync(resolve(publicDir, "fonts", file)).size,
    0
  );
  assert.ok(total <= 56 * 1024, `${total} bytes`);
});

test("every face swaps in and covers the weights the site uses", () => {
  for (const face of [...family("Inter"), ...family("Inter Hryvnia")]) {
    assert.equal(face["font-display"], "swap");
    assert.equal(face["font-weight"], "300 700");
  }
});

test("no style asks for a weight the font files do not carry", () => {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = resolve(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(tsx?|css|scss)$/.test(name)) files.push(path);
    }
  };
  walk(src);
  files.push(fileURLToPath(new URL("../tailwind.config.ts", import.meta.url)));
  const outside =
    /\bfont-(thin|extralight|extrabold|black)\b|font-\[(100|200|800|900)\]|font-weight:\s*(100|200|800|900)\b|fontWeight:\s*["']?(100|200|800|900)\b/;
  const offenders = files.filter(
    (file) =>
      !file.endsWith("fonts.css") && outside.test(readFileSync(file, "utf8"))
  );
  assert.deepEqual(offenders, []);
});

test("the hryvnia sign has its own font file that covers nothing else", () => {
  const [hryvnia] = family("Inter Hryvnia");
  assert.equal(hryvnia["unicode-range"], "U+20B4");
  const size = statSync(resolve(publicDir, "fonts", fileOf(hryvnia))).size;
  assert.ok(size <= 4 * 1024);
});

const INTER_ASCENT = 96.875;
const INTER_DESCENT = 24.14;

test("each fallback family scales a system font per weight and keeps Inter's line box", () => {
  const families = {
    "Inter Fallback": /local\("Arial"\)/,
    "Inter Fallback Linux": /local\("Liberation Sans"\)/,
    "Inter Fallback Roboto": /local\("Roboto"\)/
  };
  for (const [name, regular] of Object.entries(families)) {
    const faces = family(name);
    assert.deepEqual(
      faces.map((face) => face["font-weight"]),
      ["300 500", "600 700"],
      name
    );
    assert.match(faces[0].src, regular, name);
    assert.match(faces[1].src, /Bold/, name);
    for (const face of faces) {
      const size = parseFloat(face["size-adjust"]);
      assert.ok(size > 100 && size < 112, `${name} ${size}`);
      const ascent = parseFloat(face["ascent-override"]) * size;
      const descent = parseFloat(face["descent-override"]) * size;
      assert.ok(Math.abs(ascent / 100 - INTER_ASCENT) < 0.1, `${name} ascent`);
      assert.ok(
        Math.abs(descent / 100 - INTER_DESCENT) < 0.1,
        `${name} descent`
      );
      assert.equal(face["line-gap-override"], "0%");
    }
  }
  assert.match(
    fontsCss,
    /--font-inter:\s*Inter,\s*"Inter Fallback",\s*"Inter Fallback Linux",\s*"Inter Fallback Roboto"/
  );
  assert.match(fontsCss, /--font-hryvnia:\s*"Inter Hryvnia"/);
});

test("font files exist and their names change with their content", () => {
  const referenced = faces.map(fileOf).filter(Boolean);
  const onDisk = readdirSync(resolve(publicDir, "fonts"));
  assert.deepEqual([...referenced].sort(), [...onDisk].sort());
  for (const file of referenced) {
    const [, hash] = file.match(/\.([0-9a-f]{8})\.woff2$/) ?? [];
    const content = readFileSync(resolve(publicDir, "fonts", file));
    assert.equal(
      createHash("sha256").update(content).digest("hex").slice(0, 8),
      hash,
      `${file}: rename it after changing the file`
    );
  }
});

test("fonts are cached for good and not loaded through next/font", () => {
  const config = readFileSync(
    new URL("../next.config.mjs", import.meta.url),
    "utf8"
  );
  assert.match(
    config,
    /source: "\/fonts\/:file\*",[\s\S]*?max-age=31536000, immutable/
  );
  const layout = readFileSync(resolve(src, "app/[locale]/layout.tsx"), "utf8");
  assert.doesNotMatch(layout, /next\/font/);
});
