import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { src } from "./load-tsx.mjs";

export const guideLocales = ["uk", "ru"];

export const readGuide = (id, file) =>
  readFileSync(resolve(src, "guides", id, file), "utf8");

export const guideText = (id, locale) => ({
  locale,
  html: readGuide(id, `${locale}.html`),
  ...JSON.parse(readGuide(id, `${locale}.json`))
});

/** A test that runs once for each language, after `use` has taken its text of the guide. */
export const guideTest = (id, use) => (name, run) => {
  for (const locale of guideLocales) {
    test(`${locale}: ${name}`, (t) => {
      use(guideText(id, locale));
      return run(t);
    });
  }
};
