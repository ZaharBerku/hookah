import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { freshBuildDir } from "./support/build.mjs";
import { appRequire, src } from "./support/load-tsx.mjs";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const listFile = resolve(src, "app/global-styles.inline-css");
const MARKERS = [".rc-slider-rail", "--tw-ring-offset-shadow"];

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const compile = () =>
  new Promise((done, fail) => {
    const loader = appRequire("./scripts/inline-css-loader.cjs");
    loader.call(
      {
        async: () => (error, code) => (error ? fail(error) : done(code)),
        context: dirname(listFile),
        resourcePath: listFile,
        addDependency() {},
        addContextDependency() {}
      },
      readFileSync(listFile, "utf8")
    );
  });

let inlineCss;
test.before(async () => {
  const cwd = process.cwd();
  process.chdir(appRoot);
  try {
    const compiled = { exports: {} };
    new Function("module", await compile())(compiled);
    inlineCss = compiled.exports;
  } finally {
    process.chdir(cwd);
  }
});

test("the inline sheet holds Tailwind, the site rules, the fonts and rc-slider", () => {
  for (const marker of [
    ...MARKERS,
    "@font-face",
    "html[data-adult] #age-gate",
    ".text-black{"
  ]) {
    assert.ok(inlineCss.includes(marker), marker);
  }
  const withoutLicenses = inlineCss.replace(/\/\*![^]*?\*\//g, "");
  assert.doesNotMatch(withoutLicenses, /\/\*|@tailwind/);
});

test("every font the inline sheet points at is served from public/", () => {
  const urls = [...inlineCss.matchAll(/url\(([^)]+)\)/g)].map(([, url]) => url);
  assert.ok(urls.length >= 8);
  for (const url of urls) {
    assert.match(url, /^\/fonts\//);
    assert.ok(existsSync(join(appRoot, "public", url)), url);
  }
});

test("stylesheets are imported only through the inline sheet", () => {
  const imports = walk(src)
    .filter((file) => /\.(tsx?|css)$/.test(file))
    .flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/import\s+"([^"]+\.css)"/g)].map(
        ([, path]) => `${relative(src, file)} -> ${path}`
      )
    );
  assert.deepEqual(imports, [
    "lib/lightbox.ts -> photoswipe/dist/photoswipe.css"
  ]);
});

test("a word in guide or game code adds no rule to the sheet of every page", async () => {
  const tree = mkdtempSync(join(tmpdir(), "content-"));
  const cwd = process.cwd();
  try {
    for (const [file, word] of [
      ["src/guides/any/runtime.ts", "underline"],
      ["src/guides/mount.ts", "uppercase"],
      ["src/games/assembly/Game.tsx", "lowercase"],
      ["src/utils/any.ts", "italic"]
    ]) {
      mkdirSync(dirname(join(tree, file)), { recursive: true });
      writeFileSync(join(tree, file), `export const ${word} = 1;\n`);
    }
    // The paths the config scans are relative to the working directory.
    process.chdir(tree);
    const tailwind = appRequire("tailwindcss")({
      config: join(appRoot, "tailwind.config.ts")
    });
    const { css } = await appRequire("postcss")([tailwind]).process(
      "@tailwind utilities;",
      { from: join(tree, "sheet.css") }
    );
    assert.match(css, /\.italic\s*\{/);
    assert.doesNotMatch(css, /\.underline\s*\{/);
    assert.doesNotMatch(css, /\.lowercase\s*\{/);
    assert.doesNotMatch(css, /\.uppercase\s*\{/);
  } finally {
    process.chdir(cwd);
    rmSync(tree, { recursive: true, force: true });
  }
});

test("pages carry one inline style in <head> and no stylesheet link", (t) => {
  const buildDir = freshBuildDir(t);
  if (!buildDir) return;
  // Next renders its default global error page without the app's root layout.
  const pages = walk(join(buildDir, "server/app")).filter(
    (file) => file.endsWith(".html") && !file.endsWith("/_global-error.html")
  );
  assert.ok(pages.length >= 4, `only ${pages.length} prerendered pages`);
  for (const file of pages) {
    const page = relative(buildDir, file);
    const html = readFileSync(file, "utf8");
    const head = html.slice(0, html.indexOf("</head>"));
    assert.equal(head.match(/<style id="global-css">/g)?.length, 1, page);
    assert.equal(html.match(/id="global-css"/g)?.length, 1, page);
    assert.doesNotMatch(html, /<link[^>]+rel="stylesheet"/, page);
    assert.doesNotMatch(html, /as="font"/, page);
  }
});

test("the stylesheet text stays out of the client chunks", (t) => {
  const buildDir = freshBuildDir(t);
  if (!buildDir) return;
  for (const file of walk(join(buildDir, "static"))) {
    if (!/\.(js|css)$/.test(file)) continue;
    const code = readFileSync(file, "utf8");
    for (const marker of MARKERS) {
      assert.ok(
        !code.includes(marker),
        `${marker} in ${relative(buildDir, file)}`
      );
    }
  }
});
