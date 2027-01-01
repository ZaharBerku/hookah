import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";

import { FakeElement, installPage } from "./support/fake-dom.mjs";
import { guideLocales } from "./support/guide-texts.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { GUIDE_IDS } = load(resolve(src, "guides/ids.ts"));
const { GUIDE_META, guideMeta } = load(resolve(src, "guides/meta.ts"));
const { GUIDE_LOCALES, hasGuideContent } = load(
  resolve(src, "guides/locales.ts")
);
const { guideContent } = load(resolve(src, "guides/content.ts"));
const { GUIDE_RUNTIMES } = load(resolve(src, "guides/runtimes.ts"));
const { SEE_ALSO_LINKS } = load(resolve(src, "utils/seo/articleSeeAlso.ts"));

const read = (...path) => readFileSync(resolve(src, ...path), "utf8");
const sources = readdirSync(src, { recursive: true })
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => ({ file, code: read(file) }));

const META = {
  water: { topic: "hookah", seeAlso: ["hookah", "flasks"] },
  purge: { topic: "hookah", seeAlso: ["hookah", "brushes"] },
  heat: { topic: "coal", seeAlso: ["hookah", "kalouds", "coal"] },
  assembly: { topic: "hookah", seeAlso: ["hookah", "flasks", "hoses"] },
  draw: { topic: "hookah", seeAlso: ["hookah", "hoses", "brushes"] },
  bong: { topic: "bong", seeAlso: ["bongs", "bongJoints", "bong"] }
};
const FAQ_LENGTH = {
  water: 4,
  purge: 4,
  heat: 5,
  assembly: 4,
  draw: 4,
  bong: 5
};

test("a guide resolves to its fragment, styles, FAQ and see-also keys", () => {
  const water = guideContent("water", "uk");
  assert.equal(water.id, "water");
  assert.ok(water.html.includes('id="article-title"'));
  assert.ok(water.css.includes('[data-guide="water"]'));
  assert.equal(water.faq.length, 4);
  assert.deepEqual(water.seeAlso, ["hookah", "flasks"]);
  assert.deepEqual(Object.keys(water).sort(), [
    "css",
    "faq",
    "html",
    "id",
    "seeAlso",
    "strings"
  ]);

  for (const id of GUIDE_IDS)
    for (const locale of guideLocales) {
      const content = guideContent(id, locale);
      assert.equal(content.id, id);
      assert.equal(content.html, read("guides", id, `${locale}.html`));
      assert.equal(content.faq.length, FAQ_LENGTH[id], id);
      assert.deepEqual(
        { faq: content.faq, strings: content.strings },
        JSON.parse(read("guides", id, `${locale}.json`))
      );
      assert.equal(content.css, guideContent(id, "uk").css);
      assert.deepEqual(content.seeAlso, META[id].seeAlso);
    }
});

test("the styles of a guide are the shared layer followed by its own sheet", () => {
  const shell = read("guides/shell.css");
  for (const id of GUIDE_IDS) {
    assert.deepEqual(
      read("guides", id, "styles.inline-css").trim().split(/\s+/),
      ["../shell.css", "./styles.css"],
      id
    );
    const { css } = guideContent(id, "uk");
    assert.ok(css.startsWith(shell), id);
    assert.ok(css.endsWith(read("guides", id, "styles.css")), id);
    for (const other of GUIDE_IDS) {
      assert.equal(css.includes(`[data-guide="${other}"]`), other === id, id);
    }
  }
});

const topLevel = (list) => {
  const parts = [""];
  let depth = 0;
  for (const char of list) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim());
};

test("the shared layer stays inside a guide and never resets a drawing", () => {
  const shell = read("guides/shell.css");
  assert.doesNotMatch(shell, /\p{Script=Cyrillic}/u);
  const rules = [
    ...shell.replace(/@media[^{]*\{/g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)
  ].map(([, selectors, body]) => ({ selectors: topLevel(selectors), body }));
  assert.ok(rules.length >= 8);
  for (const { selectors, body } of rules) {
    for (const selector of selectors) {
      assert.match(selector, /^\[data-guide\]/, selector);
      if (!/(^|[\s;])all\s*:/.test(body)) continue;
      assert.ok(
        selector === "[data-guide]" ||
          selector.includes(":not(svg, svg *)") ||
          /::(before|after)$/.test(selector),
        selector
      );
    }
  }
  for (const id of GUIDE_IDS) {
    assert.doesNotMatch(guideContent(id, "uk").css, /<\/style/i, id);
  }
});

test("the contents of a guide scroll in their own box in a window lower than the list", () => {
  const [, menu] = read("guides/shell.css").match(
    /\[data-guide\] nav\.toc \{([^}]*)\}/
  );
  const value = (property) =>
    menu.match(new RegExp(`\\n  ${property}: ([^;]+);`))?.[1];
  assert.equal(value("overflow-y"), "auto");
  assert.equal(value("box-sizing"), "border-box");
  assert.equal(value("max-height"), "calc(100vh - var(--guide-top) - 44px)");
  // The room for a focus outline: the box grows by it, sticks higher by it and scrolls a link clear of it.
  const [, room] = value("padding").match(/^(\d+px)$/);
  assert.equal(value("margin"), `-${room}`);
  assert.equal(value("scroll-padding"), room);
  assert.equal(
    value("--guide-top"),
    `calc(var(--site-header-height, 80px) - ${room})`
  );
});

test("a sticky block of a guide stays below the site header", () => {
  assert.ok(
    read("guides/shell.css").includes(
      "[data-guide] nav.toc {\n  top: calc(var(--guide-top) + 44px);"
    )
  );
  for (const id of GUIDE_IDS) {
    const sheet = read("guides", id, "styles.css");
    const rules = [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
      ([, selectors, body]) => ({ selectors: topLevel(selectors), body })
    );
    const sticky = new Set(
      rules
        .filter(({ body }) => /position:sticky/.test(body))
        .flatMap(({ selectors }) => selectors)
    );
    assert.ok(sticky.has(`[data-guide="${id}"] .toc`), id);
    for (const { selectors, body } of rules) {
      const top = body.match(/(?:^|;)top:(\d+)px/)?.[1];
      for (const selector of selectors) {
        if (!top || !sticky.has(selector)) continue;
        if (selector === `[data-guide="${id}"] .toc`) assert.equal(top, "44");
        else {
          const lifted = `${selector}{top:calc(var(--guide-top) + ${top}px)}`;
          assert.ok(sheet.includes(lifted), lifted);
        }
      }
    }
  }
});

test("an unknown guide or a language without texts resolves to nothing", () => {
  for (const guide of [
    null,
    undefined,
    "",
    "unknown",
    "constructor",
    "Water"
  ]) {
    for (const locale of guideLocales)
      assert.equal(guideContent(guide, locale), null, String(guide));
    assert.equal(guideMeta(guide), undefined, String(guide));
  }
  assert.equal(guideContent("water", "en"), null);
  assert.deepEqual(guideMeta("water"), GUIDE_META.water);
});

test("the light list of guide locales agrees with the registry of texts", () => {
  assert.deepEqual(Object.keys(GUIDE_LOCALES), [...GUIDE_IDS]);
  for (const locale of [...guideLocales, "en"]) {
    for (const id of [...GUIDE_IDS, "unknown", "constructor", "", null]) {
      assert.equal(
        hasGuideContent(id, locale),
        guideContent(id, locale) !== null,
        `${id} ${locale}`
      );
    }
    assert.equal(hasGuideContent(undefined, locale), false);
  }
  assert.doesNotMatch(
    read("guides/locales.ts"),
    /from "[^"]*(\/content|\.html|\.json|css)"/
  );
});

test("every guide has a topic and see-also keys that exist", () => {
  assert.deepEqual(GUIDE_META, META);
  assert.deepEqual(Object.keys(GUIDE_META), [...GUIDE_IDS]);
  for (const [id, { seeAlso }] of Object.entries(GUIDE_META)) {
    assert.ok(seeAlso.length >= 2 && seeAlso.length <= 5, id);
    assert.equal(new Set(seeAlso).size, seeAlso.length, id);
    for (const key of seeAlso) assert.ok(SEE_ALSO_LINKS.includes(key), key);
  }
  assert.doesNotMatch(read("guides/meta.ts"), /content|\.html|\.json|\.css/);
});

test("the guide content is imported by server modules only", () => {
  const isClient = ({ file, code }) =>
    /^\s*["']use client["']/.test(code) || file.includes("stores/");
  const imports = (code, path) =>
    new RegExp(`from\\s+["'][^"']*${path}["']`).test(code);
  const importers = sources.filter(
    ({ file, code }) =>
      !file.startsWith("guides") && imports(code, "guides/content")
  );
  assert.deepEqual(importers.map(({ file }) => file).sort(), [
    "app/[locale]/blog/[slug]/page.tsx",
    "componets/organisms/GuideArticle/index.tsx",
    "componets/pages/ArticlePage.tsx"
  ]);
  assert.deepEqual(importers.filter(isClient), []);
  const rawImport =
    /import\s+(?!type\s)[^;]*?from\s+["'](?:[^"']*guides|\.)\/[a-z]+\/(?:(?:uk|ru)\.(?:html|json)|styles\.inline-css)["']/;
  const raw = sources.filter(
    ({ file, code }) =>
      rawImport.test(code) &&
      (file.startsWith("guides") ||
        /guides\/[a-z]+\/(uk|ru|styles)\./.test(code))
  );
  assert.deepEqual(
    raw.map(({ file }) => file),
    ["guides/content.ts"]
  );
  for (const { file, code } of sources.filter(isClient)) {
    assert.ok(!imports(code, "/content"), file);
  }
});

test("each guide has a runtime made by the shared helper that mounts whole or not at all", async () => {
  assert.deepEqual(Object.keys(GUIDE_RUNTIMES), [...GUIDE_IDS]);
  assert.match(
    read("guides/runtimes.ts"),
    /^export type \{ GuideMount \} from "\.\/mount";$/m
  );
  for (const id of GUIDE_IDS) {
    const { mount } = await GUIDE_RUNTIMES[id]();
    assert.equal(mount, load(resolve(src, "guides", id, "runtime.ts")).mount);
    assert.match(
      read("guides", id, "runtime.ts"),
      /^export const mount = defineMount\(/m,
      id
    );

    const view = installPage();
    let cleanup;
    try {
      cleanup = mount(new FakeElement(), {});
    } catch (error) {
      assert.match(error.message, /^The guide has no /, id);
    }
    cleanup?.();
    cleanup?.();
    assert.equal(view.count(), 0, id);
  }
});

const REACHES_OUTSIDE = [
  "document.querySelector",
  "document.getElementById",
  "document.body",
  "documentElement",
  "eval(",
  "new Function",
  "atob(",
  "fetch(",
  "XMLHttpRequest",
  "localStorage",
  "sessionStorage",
  "document.cookie",
  "<script"
];
// A document under any of its names gives a runtime only what makes nodes or listens:
// anything else, an alias of the document included, reads the page around the guide.
const FROM_A_DOCUMENT = [
  "createElement",
  "createElementNS",
  "fonts",
  "addEventListener",
  "hidden"
];
const READS_A_PAGE = new RegExp(
  String.raw`(?<![\w$])(?:(?:document|ownerDocument|contentDocument)(?![\w$])(?!\s*\.\s*(?:${FROM_A_DOCUMENT.join("|")})(?![\w$]))|getRootNode(?![\w$]))`
);
const outsideReachIn = (code) =>
  REACHES_OUTSIDE.find((word) => code.includes(word)) ??
  code.match(READS_A_PAGE)?.[0];

test("the guard against a runtime that reads the page takes a document under any name", () => {
  const rejected = [
    'document.querySelector("main")',
    'document.getElementById("cart")',
    "document.body.append(node)",
    "document.documentElement.lang",
    'root.ownerDocument.querySelector("[data-store-header]")',
    'root.ownerDocument.querySelectorAll("a")',
    'root.ownerDocument.getElementById("cart")',
    "root.ownerDocument.body",
    "root.ownerDocument?.body",
    "root.ownerDocument!.body",
    'root.ownerDocument\n    .querySelector("main")',
    'document["body"]',
    "document.title",
    "document.forms",
    "const { body } = document",
    "const page = root.ownerDocument",
    "const { ownerDocument } = root",
    "frame.contentDocument.body",
    "root.getRootNode()",
    "// document.body is not exempt in a comment"
  ];
  const accepted = [
    'root.ownerDocument.createElement("button")',
    'root.ownerDocument.createElementNS(SVG_NAMESPACE, "use")',
    'root.ownerDocument\n    .createElement("li")',
    "document.createElement(tag)",
    "document.fonts.ready.then(measure)",
    'document.addEventListener("visibilitychange", pause, { signal })',
    "if (document.hidden && sequence !== null) pause()",
    'root.querySelector("#model")',
    'root.querySelectorAll(".toc a")',
    "const documents = [first, second]",
    "const body = part === 1 ? model.basin : definition",
    "report.textContent = tip ? tip.body : body"
  ];
  for (const code of rejected) assert.ok(outsideReachIn(code), code);
  for (const code of accepted)
    assert.equal(outsideReachIn(code), undefined, code);
});

test("runtime code holds no page text and reaches nothing outside its guide", () => {
  const files = [
    "guides/runtimes.ts",
    "guides/mount.ts",
    ...GUIDE_IDS.map((id) => join("guides", id, "runtime.ts"))
  ];
  for (const file of files) {
    const code = read(file);
    assert.doesNotMatch(code, /\p{Script=Cyrillic}/u, file);
    assert.equal(outsideReachIn(code), undefined, file);
  }
  assert.deepEqual(
    sources
      .map(({ file }) => file)
      .filter((file) => /^guides\/[^/]+\/runtime\.ts$/.test(file))
      .sort(),
    GUIDE_IDS.map((id) =>
      relative(src, resolve(src, "guides", id, "runtime.ts"))
    ).sort()
  );
});

// Whole names: a word that only contains one of them is another word. The bare
// "scroll" is also an event and a verb, so it counts as a member, a key, a call or a name taken from an object.
const MOVES_A_PAGE = [
  "scrollIntoView",
  "scrollIntoViewIfNeeded",
  "scrollTo",
  "scrollBy",
  "scrollByLines",
  "scrollByPages",
  "scrollTop",
  "scrollLeft",
  "scrollingElement"
];
const PAGE_SCROLL = new RegExp(
  [
    String.raw`(?<![\w$])(?:${MOVES_A_PAGE.join("|")})(?![\w$])`,
    String.raw`\.\s*scroll(?![\w$])`,
    String.raw`\[\s*["'\`]scroll["'\`]\s*\]`,
    String.raw`(?<![\w$"'\`])scroll\s*(?:\?\.|!)?\s*\(`,
    String.raw`[{,]\s*scroll\s*(?::\s*[\w$]+\s*)?[,}]`
  ].join("|")
);
const pageScrollIn = (code) => code.match(PAGE_SCROLL)?.[0];

test("the scroll guard takes a name for a scroll only as a whole word", () => {
  const rejected = [
    "root.scrollIntoView({ block: 'start' })",
    "node.scrollIntoViewIfNeeded()",
    "x.scrollTo(0, 0)",
    "scrollTo({ top: 0 })",
    'window["scrollTo"](0, 0)',
    "window['scrollBy'](0, 10)",
    "window[`scrollTo`](0, 0)",
    "view?.scrollBy?.(0, 1)",
    "const { scrollTo } = window",
    "const move = window.scrollTo",
    "window.scrollByLines(1)",
    "window.scrollByPages(1)",
    "document.scrollingElement",
    "document.documentElement.scrollTop = 0",
    "document.body.scrollLeft += 10",
    "window.scroll(0, 0)",
    "scroll({ top: 0 })",
    'window["scroll"](0, 0)',
    "window.scroll?.(0, 0)",
    "// scrollTo is not exempt in a comment",
    "const move = window.scroll",
    "(window.scroll)(0, 20)",
    "window.scroll!(0, 20)",
    "scroll!(0, 20)",
    "view?.scroll",
    "window\n    .scroll(0, 20)",
    'const move = window["scroll"]',
    "const { scroll } = window",
    "const { scrollX, scroll: move } = window"
  ];
  const accepted = [
    "const scrollToStart = () => moveToStart()",
    "scrollToStart()",
    "const scrollByHand = scrollIntoViewport + autoscrollTo",
    "const _scrollTo = $scrollBy",
    "scrollingElements.scrollTopMost",
    "let options: scrollToOptions",
    'window.addEventListener("scroll", highlight, { passive: true, signal })',
    "window.removeEventListener('scroll', highlight)",
    "target.focus({ preventScroll: true })",
    "const top = window.scrollY + window.scrollX",
    "if (scrolled) bringIntoView(target, { behavior: 'smooth' })",
    "// the browser would scroll the page instead",
    'if (event.type === "scroll") highlight()',
    'for (const type of ["scroll", "resize"]) listen(type)',
    'panel.style.overflowY = "scroll"',
    "const scrolls = window.scrollY > 0"
  ];
  for (const code of rejected) assert.ok(pageScrollIn(code), code);
  for (const code of accepted)
    assert.equal(pageScrollIn(code), undefined, code);
});

test("a runtime never scrolls the page itself", () => {
  for (const id of GUIDE_IDS) {
    const file = join("guides", id, "runtime.ts");
    assert.equal(pageScrollIn(read(file)), undefined, file);
  }
});
