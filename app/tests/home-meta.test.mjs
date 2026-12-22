import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { advise } from "./support/advisories.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const FACT_CHECK = [/купи/i];

const { createTranslator } = appRequire("next-intl");

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const stub = new Proxy({}, { get: () => () => null });
const layout = createLoader({
  "@/componets/molecules/BottomNav": stub,
  "@/componets/molecules/Modals": stub,
  "@/componets/molecules/SearchSheet": stub,
  "@/componets/organisms/AgeGate": stub,
  "@/componets/organisms/AnalyticSetup": stub,
  "@/componets/templates/RootFooter": stub,
  "@/componets/templates/RootHeader": stub,
  "@/componets/templates/RootMain": stub,
  "@nextui-org/system": stub,
  "@vercel/speed-insights/next": stub,
  "next-intl": stub,
  "next-intl/server": {
    getTranslations: async ({ locale, namespace }) =>
      createTranslator({ locale, messages: messages[locale], namespace }),
    getMessages: async () => ({}),
    unstable_setRequestLocale: () => {}
  },
  "nextjs-toploader": stub,
  "react-hot-toast": stub,
  "@/lib/client": stub,
  "@/lib/categoryLogos": { categoryLogos: async () => ({}) },
  "@/lib/clientMessages": stub,
  "@/lib/listView": { LIST_VIEW_SCRIPT: "" }
})(resolve(src, "app/[locale]/layout.tsx"));

const pngSize = (file) => {
  const data = readFileSync(file);
  assert.equal(data.subarray(1, 4).toString("latin1"), "PNG");
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
};

test("the share image is a 1200x630 PNG served from the site itself", () => {
  const { SITE_OPEN_GRAPH_IMAGES, SITE_OPEN_GRAPH_IMAGE_URL } = createLoader(
    {}
  )(resolve(src, "utils/seo/openGraph.ts"));
  assert.equal(SITE_OPEN_GRAPH_IMAGES.length, 1);
  const [image] = SITE_OPEN_GRAPH_IMAGES;
  assert.equal(image.url, SITE_OPEN_GRAPH_IMAGE_URL);
  assert.match(image.url, /^https:\/\/hookahstore\.com\.ua\/[^/]+\.png$/);
  assert.ok(!("media" in image));
  const file = new URL(
    `../public/${image.url.split("/").at(-1)}`,
    import.meta.url
  );
  assert.deepEqual(pngSize(file), { width: 1200, height: 630 });
  assert.deepEqual(
    { width: image.width, height: image.height },
    { width: 1200, height: 630 }
  );
});

for (const locale of ["uk", "ru"]) {
  test(`${locale} home metadata names the site and uses one share image`, async () => {
    const metadata = await layout.generateMetadata({ params: { locale } });
    const m = messages[locale];
    assert.equal(metadata.title, m.Metadata.title);
    assert.equal(metadata.openGraph.siteName, "Hookah Store");
    assert.equal(metadata.openGraph.images.length, 1);
    assert.equal(metadata.openGraph.images[0].width, 1200);
    assert.equal(metadata.openGraph.images[0].height, 630);
  });

  test(`${locale} home title, headings and hookah page stay distinct`, () => {
    const m = messages[locale];
    const { title, description } = m.Metadata;
    assert.ok(title.length <= 65, `${title.length} chars`);
    assert.ok(description.length <= 165, `${description.length} chars`);
    assert.match(title, / — /);
    assert.match(title, /\| Hookah Store$/);
    assert.ok(title.startsWith(m.Home.heading.replace(/ Hookah Store$/, "")));
    assert.notEqual(title, m.Hookah.Metadata.title);
    for (const pattern of FACT_CHECK)
      if (pattern.test(title))
        advise("fact-check", `${locale} Metadata.title`, title);
    const h2 = m.Home.Main.title.toLowerCase();
    assert.notEqual(h2, m.Home.heading.toLowerCase());
    assert.ok(!h2.includes("hookah store"));
  });
}

test("Russian home copy has no Ukrainian letters", () => {
  const { Metadata, Home } = messages.ru;
  const text = JSON.stringify([Metadata, Home]).replace(/\]\([^)]*\)/g, "](");
  assert.doesNotMatch(text, /[іїєґІЇЄҐ]/);
});

const sourceFiles = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });

const openGraphBlocks = (text) => {
  const blocks = [];
  for (const match of text.matchAll(/openGraph:\s*\{/g)) {
    let depth = 0;
    for (let i = match.index + match[0].length - 1; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) {
        blocks.push(text.slice(match.index, i + 1));
        break;
      }
    }
  }
  return blocks;
};

test("every page names the site, not the page, in og:site_name", () => {
  let count = 0;
  for (const file of sourceFiles(src)) {
    for (const block of openGraphBlocks(readFileSync(file, "utf8"))) {
      const values = [...block.matchAll(/\bsiteName\b\s*(:\s*([^,\n}]+))?/g)];
      assert.ok(values.length > 0, `${file}: openGraph without siteName`);
      for (const [, , value] of values) {
        assert.equal(value?.trim(), "SITE_NAME", `${file}: siteName ${value}`);
        count++;
      }
    }
  }
  assert.ok(count > 20, `${count} openGraph blocks`);
});

test("no openGraph block points at the old logo files or uses media queries", () => {
  for (const file of sourceFiles(src)) {
    for (const block of openGraphBlocks(readFileSync(file, "utf8"))) {
      assert.doesNotMatch(
        block,
        /logo_b8a1bc1da6|logo_with_full_name|\bmedia\s*:/,
        file
      );
    }
  }
});
