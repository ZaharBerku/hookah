import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, sep } from "node:path";
import { test } from "node:test";

import { isLiveRoute } from "./support/live-routes.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const postcss = appRequire("postcss");

const load = createLoader({});
const { GUIDE_IDS, isGuideId } = load(resolve(src, "guides/ids.ts"));
const { parseArticleFaqAnswer } = load(resolve(src, "utils/articleFaqText.ts"));
const messages = JSON.parse(
  readFileSync(new URL("../messages/uk.json", import.meta.url), "utf8")
);

const GUIDES = {
  water: { h1: "Скільки води наливати в кальян?", faq: 4, siblings: [] },
  purge: { h1: "Як працює продувка кальяну?", faq: 4, siblings: [] },
  heat: { h1: "Чому гірчить кальян і як зменшити жар?", faq: 5, siblings: [] },
  assembly: {
    h1: "Як зібрати кальян з нуля?",
    faq: 4,
    siblings: ["water", "heat", "purge"]
  },
  draw: {
    h1: "Чому кальян погано тягнеться?",
    faq: 4,
    siblings: ["assembly", "purge", "water", "heat"]
  },
  bong: { h1: "Які бувають бонги і в чому різниця?", faq: 5, siblings: [] }
};

const read = (id, file) =>
  readFileSync(resolve(src, "guides", id, file), "utf8");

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

const guides = Object.entries(GUIDES).map(([id, expected]) => {
  const html = read(id, "uk.html");
  return { id, expected, html, tags: parseTags(html) };
});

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

for (const { id, expected, html, tags } of guides) {
  test(`${id}: the fragment holds no page chrome, script or outer address`, () => {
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

  test(`${id}: one h1 with the title of the guide`, () => {
    const headings = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)];
    assert.equal(tags.filter(({ name }) => name === "h1").length, 1);
    assert.equal(plainText(headings[0][1]), expected.h1);
  });

  test(`${id}: ids are unique and free on the site`, () => {
    const ids = tags.flatMap(({ attributes }) => attributes.id ?? []);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(siteIds.length > 0);
    assert.deepEqual(
      ids.filter((value) => siteIds.includes(value)),
      []
    );
  });

  test(`${id}: every link has a live target`, () => {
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
        assert.match(href, /^\/uk(\/|$)/);
        assert.ok(isLiveRoute(messages, href), href);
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

  test(`${id}: every style rule stays inside the guide`, () => {
    const css = read(id, "styles.css");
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

  test(`${id}: the FAQ data repeats the questions on the page`, () => {
    const { faq, strings } = JSON.parse(read(id, "uk.json"));
    const visible = questionsOf(html);
    assert.equal(faq.length, expected.faq);
    assert.deepEqual(
      faq.map(({ question }) => question),
      visible.map(({ question }) => question)
    );
    faq.forEach(({ answer }, index) => {
      assert.ok(answer.trim());
      const parts = parseArticleFaqAnswer(answer, "uk").map((paragraph) =>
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
