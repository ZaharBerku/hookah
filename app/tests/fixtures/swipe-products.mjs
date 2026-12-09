// Regenerates swipe-products.json from a storefront: node tests/fixtures/swipe-products.mjs [origin]
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { appRequire, createLoader, src } from "../support/load-tsx.mjs";

const { print } = appRequire("graphql");
const { GET_PRODUCTS_RANGE_QUERY } = createLoader({})(
  resolve(src, "query/schema.ts")
);

const origin = process.argv[2] ?? "https://hookahstore.com.ua";
const LIMIT = 24;

const compositeIds = async (locale) => {
  const filters = {
    and: [
      {
        category: { name: { eq: "tobacco" } },
        brand: { slug: { eq: "swipe" } }
      }
    ]
  };
  const ids = [];
  for (let start = 0; ; start += LIMIT) {
    const response = await fetch(`${origin}/api/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: print(GET_PRODUCTS_RANGE_QUERY),
        variables: {
          locale,
          filters,
          countFilters: filters,
          start,
          limit: LIMIT
        }
      })
    });
    const { data, errors } = await response.json();
    if (errors) throw new Error(JSON.stringify(errors));
    const rows = data.products.data;
    ids.push(...rows.map(({ attributes }) => attributes.compositeId));
    if (rows.length < LIMIT) return ids.sort();
  }
};

const fixture = {
  uk: await compositeIds("uk"),
  ru: await compositeIds("ru")
};
writeFileSync(
  new URL("./swipe-products.json", import.meta.url),
  `${JSON.stringify(fixture, null, 2)}\n`
);
console.log(`uk ${fixture.uk.length}, ru ${fixture.ru.length}`);
