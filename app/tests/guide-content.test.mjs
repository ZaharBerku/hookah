import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, sep } from "node:path";
import { test } from "node:test";

import { SAME_WORDS } from "./support/guide-same-words.mjs";
import { guideLocales, guideText, readGuide } from "./support/guide-texts.mjs";
import { isLiveRoute } from "./support/live-routes.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const postcss = appRequire("postcss");

const load = createLoader({});
const { GUIDE_IDS, isGuideId } = load(resolve(src, "guides/ids.ts"));
const { parseArticleFaqAnswer } = load(resolve(src, "utils/articleFaqText.ts"));
const messages = Object.fromEntries(
  guideLocales.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);

const GUIDES = {
  water: {
    h1: {
      uk: "Скільки води наливати в кальян?",
      ru: "Сколько воды нужно в кальян?"
    },
    faq: 4,
    siblings: []
  },
  purge: {
    h1: {
      uk: "Як працює продувка кальяну?",
      ru: "Как работает продувка кальяна?"
    },
    faq: 4,
    siblings: []
  },
  heat: {
    h1: {
      uk: "Чому гірчить кальян і як зменшити жар?",
      ru: "Почему горчит кальян и как уменьшить жар?"
    },
    faq: 5,
    siblings: []
  },
  assembly: {
    h1: { uk: "Як зібрати кальян з нуля?", ru: "Как собрать кальян с нуля?" },
    faq: 4,
    siblings: ["water", "heat", "purge"]
  },
  draw: {
    h1: {
      uk: "Чому кальян погано тягнеться?",
      ru: "Почему кальян плохо тянется?"
    },
    faq: 4,
    siblings: ["assembly", "purge", "water", "heat"]
  },
  bong: {
    h1: {
      uk: "Які бувають бонги і в чому різниця?",
      ru: "Какие бывают бонги и в чем разница?"
    },
    faq: 5,
    siblings: []
  }
};

const parseTags = (html) =>
  [
    ...html.matchAll(/<([a-z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>/gi)
  ].map(([, name, attributes]) => ({
    name: name.toLowerCase(),
    attributes: Object.fromEntries(
      [...attributes.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(
        ([, key, value = ""]) => [key.toLowerCase(), value]
      )
    )
  }));

const plainText = (html) =>
  html
    .replace(/<br\s*\/?>/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, "\u00a0")
    .replace(/[ \n]+/g, " ")
    .trim();

const guides = Object.entries(GUIDES).flatMap(([id, expected]) =>
  guideLocales.map((locale) => {
    const text = guideText(id, locale);
    return { id, expected, ...text, tags: parseTags(text.html) };
  })
);

const questionsOf = (html) => {
  const start = html.indexOf('<section id="questions">');
  assert.ok(start >= 0, "no #questions");
  const section = html.slice(start, html.indexOf("</section>", start));
  return [
    ...section.matchAll(
      /<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g
    )
  ].map(([, question, body]) => ({
    question: plainText(question),
    paragraphs: [...body.matchAll(/<p>([\s\S]*?)<\/p>/g)].map(([, p]) => p)
  }));
};

const siteIds = readdirSync(src, { recursive: true })
  .filter((file) => file.endsWith(".tsx") && !file.startsWith(`guides${sep}`))
  .flatMap((file) =>
    [
      ...readFileSync(resolve(src, file), "utf8").matchAll(/\sid="([^"]+)"/g)
    ].map(([, id]) => id)
  );

test("the guide ids are known by exact value only", () => {
  assert.deepEqual([...GUIDE_IDS], Object.keys(GUIDES));
  for (const id of GUIDE_IDS) assert.equal(isGuideId(id), true, id);
  for (const value of ["Water", "", null, undefined, "hasOwnProperty"])
    assert.equal(isGuideId(value), false, String(value));
});

for (const { id, locale, expected, html, tags, faq, strings } of guides) {
  test(`${id} ${locale}: the fragment holds no page chrome, script or outer address`, () => {
    assert.equal(
      tags.length,
      html.match(/<[a-z]/gi).length,
      "a tag this test cannot read"
    );
    const forbidden = new Set(
      "script style link iframe dialog img main".split(" ")
    );
    for (const { name, attributes } of tags) {
      assert.ok(!forbidden.has(name), `<${name}>`);
      for (const key of Object.keys(attributes)) {
        assert.doesNotMatch(key, /^on/, `<${name} ${key}>`);
        assert.notEqual(key, "data-guide", `<${name}>`);
      }
    }
    assert.doesNotMatch(
      html,
      /javascript:|\bdata:|chatgpt\.site|hookahstore\.com\.ua/i
    );
  });

  test(`${id} ${locale}: one h1 with the title of the guide`, () => {
    const headings = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)];
    assert.equal(tags.filter(({ name }) => name === "h1").length, 1);
    assert.equal(plainText(headings[0][1]), expected.h1[locale]);
  });

  test(`${id} ${locale}: ids are unique and free on the site`, () => {
    const ids = tags.flatMap(({ attributes }) => attributes.id ?? []);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(siteIds.length > 0);
    assert.deepEqual(
      ids.filter((value) => siteIds.includes(value)),
      []
    );
  });

  test(`${id} ${locale}: every link has a live target`, () => {
    const ids = new Set(tags.flatMap(({ attributes }) => attributes.id ?? []));
    const siblings = [];
    for (const { name, attributes } of tags) {
      const href = attributes.href ?? attributes["xlink:href"];
      if (href === undefined) continue;
      if (href.startsWith("#")) {
        assert.ok(ids.has(href.slice(1)), `<${name} href="${href}">`);
      } else if (href.startsWith("guide:")) {
        siblings.push(href.slice("guide:".length));
      } else {
        assert.equal(href.split("/")[1], locale, href);
        assert.ok(isLiveRoute(messages[locale], href), href);
      }
      if (name === "use") assert.match(href, /^#/);
    }
    assert.deepEqual(siblings, expected.siblings);
    assert.equal(
      [...html.matchAll(/<a class="related" href="guide:[a-z]+">[^<]+<\/a>/g)]
        .length,
      siblings.length
    );
    for (const sibling of siblings) {
      assert.ok(isGuideId(sibling), sibling);
      assert.notEqual(sibling, id);
    }
  });

  test(`${id} ${locale}: the FAQ data repeats the questions on the page`, () => {
    const visible = questionsOf(html);
    assert.equal(faq.length, expected.faq);
    assert.deepEqual(
      faq.map(({ question }) => question),
      visible.map(({ question }) => question)
    );
    faq.forEach(({ answer }, index) => {
      assert.ok(answer.trim());
      const parts = parseArticleFaqAnswer(answer, locale).map((paragraph) =>
        paragraph
          .map(function render(part) {
            if (part.kind === "strong")
              return `<strong>${part.parts.map(render).join("")}</strong>`;
            return part.kind === "link"
              ? `<a href="${part.href}">${part.text}</a>`
              : part.text;
          })
          .join("")
      );
      assert.deepEqual(
        parts,
        visible[index].paragraphs.map((text) =>
          text
            .trim()
            .replace(/&nbsp;/g, "\u00a0")
            .replace(/[ \n]+/g, " ")
        )
      );
    });
    assert.ok(
      strings && typeof strings === "object" && !Array.isArray(strings)
    );
  });
}

for (const id of GUIDE_IDS) {
  test(`${id}: every style rule stays inside the guide`, () => {
    const css = readGuide(id, "styles.css");
    assert.doesNotMatch(
      css,
      /@font-face|@page|@import|position:\s*fixed|\p{Script=Cyrillic}/iu
    );
    assert.doesNotMatch(css, /\.jump(?![\w-])|\.mast/);

    const root = postcss.parse(css);
    const isKeyframes = (node) =>
      node.type === "atrule" && /keyframes$/.test(node.name);
    const keyframes = new Set();
    root.walkAtRules(/keyframes$/, ({ params }) => {
      assert.ok(params.startsWith(`guide-${id}-`), params);
      keyframes.add(params);
    });
    root.walkRules((rule) => {
      if (isKeyframes(rule.parent)) return;
      for (const selector of rule.selectors)
        assert.match(
          selector,
          new RegExp(`^\\[data-guide="${id}"\\](?![\\w-])`),
          selector
        );
    });

    const used = new Set();
    root.walkDecls(/^animation(-name)?$/, ({ prop, value }) => {
      if (value.replace(/\s*!important$/, "") === "none") return;
      for (const animation of postcss.list.comma(value)) {
        const names = postcss.list
          .space(animation)
          .filter((word) =>
            prop === "animation-name" ? true : keyframes.has(word)
          );
        assert.equal(names.length, 1, `${prop}: ${animation}`);
        assert.ok(keyframes.has(names[0]), names[0]);
        used.add(names[0]);
      }
    });
    assert.deepEqual([...used].sort(), [...keyframes].sort());
  });
}

const TEXT_ATTRIBUTES =
  /(\s(?:aria-label|aria-valuetext|title|alt|placeholder|data-label))="([^"]*)"/g;
const placeholders = (text) => (text.match(/\{\w+\}/g) ?? []).sort().join();
const withoutWords = (text) =>
  text.replace(/&nbsp;/g, " ").trim() ? `text ${placeholders(text)}` : "";

/** The fragment without its words: tags, attributes and the places of the texts. */
const skeleton = (html, locale) =>
  html.split(/(<[^>]*>)/).map((part) => {
    if (part.startsWith("<"))
      return part
        .replace(
          TEXT_ATTRIBUTES,
          (_, name, value) => `${name}="${withoutWords(value)}"`
        )
        .replace(new RegExp(`(\\shref)="/${locale}(?=[/"])`), '$1="/');
    return withoutWords(part) || part;
  });

/** The data without its words: keys, lengths, types, blank strings, and the values that are names for the script. */
const shape = (value, locale) => {
  if (Array.isArray(value)) return value.map((item) => shape(item, locale));
  if (value && typeof value === "object")
    return Object.entries(value).map(([key, item]) => [
      key,
      key === "part" && typeof item === "string" ? item : shape(item, locale)
    ]);
  if (typeof value !== "string") return value;
  const links = [...value.matchAll(/\]\(([^)]*)\)/g)].map(([, href]) =>
    href.replace(new RegExp(`^/${locale}(?=/|$)`), "")
  );
  return `${withoutWords(value)} ${links}`;
};

const stringsOf = (value) =>
  typeof value === "string"
    ? [value]
    : Object.values(value ?? {}).flatMap(stringsOf);
const textsOf = ({ html, data }) => [
  ...html
    .split(/(<[^>]*>)/)
    .flatMap((part) =>
      part.startsWith("<")
        ? [...part.matchAll(/="([^"]*)"/g)].map(([, value]) => value)
        : part
    ),
  ...stringsOf(data)
];

const wordsOf = (text) =>
  text.replace(/(?:&nbsp;|\{\w+\}|[\d,\s])+/g, " ").trim();

/** Cyrillic texts that both languages have in the same place and that are not known as common to both. */
const untranslated = (ru, uk) => {
  const original = textsOf(uk).map(wordsOf);
  return textsOf(ru)
    .map(wordsOf)
    .filter(
      (words, index) =>
        words === original[index] &&
        /\p{Script=Cyrillic}/u.test(words) &&
        !SAME_WORDS.has(words)
    );
};

const textAndData = (id, locale) => {
  const { html, faq, strings } = guideText(id, locale);
  return { html, data: { faq, strings } };
};

for (const id of GUIDE_IDS) {
  test(`${id}: the languages differ in words only`, () => {
    const uk = textAndData(id, "uk");
    const ru = textAndData(id, "ru");
    assert.deepEqual(skeleton(ru.html, "ru"), skeleton(uk.html, "uk"));
    assert.deepEqual(shape(ru.data, "ru"), shape(uk.data, "uk"));
    for (const file of ["ru.html", "ru.json"])
      assert.doesNotMatch(readGuide(id, file), /[іїєґ]/iu, file);
  });

  test(`${id}: a text that is the same in both languages is valid in both`, () => {
    assert.deepEqual(
      untranslated(textAndData(id, "ru"), textAndData(id, "uk")),
      []
    );
  });
}

test("the comparison of languages sees one changed tag, attribute, address, key or name and a lost text", () => {
  const html =
    '<p class="a" title="Word"><a href="/uk/coal">Word {n}</a></p><br>';
  const data = { steps: [{ part: "hose", title: "Word {n}", note: "Word" }] };
  const same =
    '<p class="a" title="Other"><a href="/ru/coal">Or {n}</a></p><br>';
  assert.deepEqual(skeleton(same, "ru"), skeleton(html, "uk"));
  for (const changed of [
    same.replace("<br>", ""),
    same.replace("<br>", "<hr>"),
    same.replace('class="a"', 'class="b"'),
    same.replace(' class="a"', ""),
    same.replace("title=", "alt="),
    same.replace('title="Other"', 'title=""'),
    same.replace('title="Other"', 'title=" "'),
    same.replace("/ru/coal", "/uk/coal"),
    same.replace("/ru/coal", "/ru/bong"),
    same.replace("{n}", "{m}"),
    same.replace("Or {n}", "")
  ])
    assert.notDeepEqual(skeleton(changed, "ru"), skeleton(html, "uk"), changed);

  const step = { part: "hose", title: "Other {n}", note: "Other" };
  assert.deepEqual(shape({ steps: [step] }, "ru"), shape(data, "uk"));
  for (const changed of [
    { steps: [] },
    { steps: [step, step] },
    { steps: [{ ...step, part: "tray" }] },
    { steps: [{ part: "hose", title: "Other {n}" }] },
    { steps: [{ ...step, title: "Other" }] },
    { steps: [{ ...step, note: "" }] },
    { steps: [{ ...step, note: " " }] },
    { step: [step] }
  ])
    assert.notDeepEqual(
      shape(changed, "ru"),
      shape(data, "uk"),
      JSON.stringify(changed)
    );
});

test("the check of untranslated texts reads text nodes, attributes and data", () => {
  const guide = (words) => ({
    html: `<p title="${words}">Чаша</p><p>${words}</p><p>1,5&nbsp;см</p>`,
    data: { steps: [words, "{n} мл"] }
  });
  const uk = guide("Що робити");
  assert.deepEqual(untranslated(guide("Что делать"), uk), []);
  assert.deepEqual(untranslated(uk, uk), Array(3).fill("Що робити"));
});
