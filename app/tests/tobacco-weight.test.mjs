import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");
const { print, visit } = appRequire("graphql");

const {
  resolveTobaccoWeight,
  resolveTobaccoId,
  buildWeightOptions,
  loadTobaccoWeights
} = createLoader({})(resolve(src, "utils/catalog/tobaccoWeight.ts"));

const weight = (size) => ({ data: { attributes: { size } } });
const tobacco = (documentId) => ({ data: documentId ? { documentId } : null });

const variant = ({
  compositeId,
  size,
  tobaccoId = "mango",
  numberOf = 5,
  brand = "brand",
  category = "tobacco"
}) => ({
  compositeId,
  numberOf,
  category: { data: { attributes: { name: category } } },
  brand: brand ? { data: { attributes: { slug: brand } } } : { data: null },
  product: [
    {
      weight: size === undefined ? { data: null } : weight(size),
      tobacco: tobacco(tobaccoId)
    }
  ]
});

const ids = (options) => options.map(({ compositeId }) => compositeId);

test("a product's weight is only its own weight relation", () => {
  assert.equal(resolveTobaccoWeight([{ weight: weight(50) }]), 50);
  assert.equal(resolveTobaccoWeight([{ weight: weight("250") }]), 250);
  for (const component of [
    { weight: { data: null }, tobacco: tobacco("mango") },
    { weight: null, tobacco: tobacco("mango") },
    { tobacco: tobacco("mango") },
    {
      weight: null,
      tobacco: {
        data: {
          documentId: "mango",
          attributes: { weights: { data: [weight(50).data] } }
        }
      }
    }
  ]) {
    assert.equal(
      resolveTobaccoWeight([component]),
      undefined,
      JSON.stringify(component)
    );
  }
});

test("missing products, other components and invalid sizes give no weight", () => {
  for (const product of [null, undefined, [], [{}], [{ hookah: {} }]]) {
    assert.equal(
      resolveTobaccoWeight(product),
      undefined,
      JSON.stringify(product)
    );
  }
  for (const size of [0, -50, null, "", "abc", NaN]) {
    assert.equal(
      resolveTobaccoWeight([{ weight: weight(size) }]),
      undefined,
      String(size)
    );
  }
  assert.equal(resolveTobaccoWeight([{}, { weight: weight(100) }]), 100);
});

test("the tobacco entry is identified by its documentId", () => {
  assert.equal(resolveTobaccoId([{ tobacco: tobacco("mango") }]), "mango");
  for (const product of [
    null,
    [],
    [{}],
    [{ tobacco: null }],
    [{ tobacco: { data: null } }],
    [{ tobacco: { data: { documentId: "" } } }],
    [{ weight: weight(50) }]
  ]) {
    assert.equal(resolveTobaccoId(product), undefined, JSON.stringify(product));
  }
});

test("options are sorted by weight and link to each product", () => {
  const options = buildWeightOptions(
    [
      variant({ compositeId: "swipe-250", size: 250 }),
      variant({ compositeId: "swipe-50", size: 50 }),
      variant({ compositeId: "swipe-100", size: 100 })
    ],
    "swipe-100"
  );
  assert.deepEqual(options, [
    {
      compositeId: "swipe-50",
      size: 50,
      href: "/tobacco/brand/swipe-50",
      inStock: true,
      isCurrent: false
    },
    {
      compositeId: "swipe-100",
      size: 100,
      href: undefined,
      inStock: true,
      isCurrent: true
    },
    {
      compositeId: "swipe-250",
      size: 250,
      href: "/tobacco/brand/swipe-250",
      inStock: true,
      isCurrent: false
    }
  ]);
});

test("a product without stock is marked but kept", () => {
  for (const numberOf of [0, -3, null, "0", undefined]) {
    const soldOut = { ...variant({ compositeId: "a", size: 50 }), numberOf };
    const options = buildWeightOptions(
      [soldOut, variant({ compositeId: "b", size: 100 })],
      "b"
    );
    assert.equal(options.length, 2, String(numberOf));
    assert.equal(options[0].inStock, false, String(numberOf));
    assert.equal(options[1].inStock, true);
  }
});

test("a published pack contributes its size even without a destination", () => {
  const options = buildWeightOptions(
    [
      variant({ compositeId: "a", size: 50 }),
      variant({ compositeId: "b", size: 100 }),
      variant({ compositeId: "c" }),
      variant({ compositeId: "d", size: 250, brand: null }),
      variant({ compositeId: "", size: 200 }),
      null,
      undefined
    ],
    "a"
  );
  assert.deepEqual(ids(options), ["a", "b", undefined]);
  assert.equal(options[2].size, 200);
  assert.equal(options[2].href, undefined);
  assert.equal(options[2].inStock, undefined);
});

test("all flavours share the brand sizes but only stock of the current flavour can be selected", () => {
  const rows = [
    variant({ compositeId: "mango-50", size: 50 }),
    variant({ compositeId: "lime-250", size: 250, tobaccoId: "lime" }),
    variant({ compositeId: "other-brand", size: 40, brand: "other" }),
    variant({ compositeId: "coal", size: 200, category: "coal" })
  ];
  const options = buildWeightOptions(rows, "mango-50");
  assert.deepEqual(
    options.map(({ size, inStock }) => [size, inStock]),
    [
      [50, true],
      [250, false]
    ]
  );
  assert.equal(options[1].href, undefined);
  assert.deepEqual(
    buildWeightOptions(rows, "lime-250").map(({ size, inStock }) => [
      size,
      inStock
    ]),
    [
      [50, false],
      [250, true]
    ]
  );
});

test("Swipe exposes all three pack sizes when a flavour has only one product", () => {
  const options = buildWeightOptions(
    [
      variant({ compositeId: "pumpkin", brand: "swipe", size: 100 }),
      variant({ compositeId: "extra", brand: "swipe", size: 40 })
    ],
    "pumpkin"
  );
  assert.deepEqual(
    options.map(({ size, inStock, isCurrent }) => [size, inStock, isCurrent]),
    [
      [50, false, false],
      [100, true, true],
      [250, false, false]
    ]
  );
  assert.equal(options[0].href, undefined);
  assert.equal(options[2].href, undefined);
});

test("another flavour in stock never replaces a sold-out weight of this one", () => {
  const rows = [
    variant({ compositeId: "mango-50", size: 50, numberOf: 0 }),
    variant({ compositeId: "lime-50", size: 50, tobaccoId: "lime" }),
    variant({ compositeId: "mango-100", size: 100 })
  ];
  const options = buildWeightOptions(rows, "mango-100");
  assert.deepEqual(
    options.map(({ compositeId, inStock }) => [compositeId, inStock]),
    [
      ["mango-50", false],
      ["mango-100", true]
    ]
  );
});

test("one known size is preserved and an unknown product has no options", () => {
  assert.deepEqual(
    ids(buildWeightOptions([variant({ compositeId: "a", size: 50 })], "a")),
    ["a"]
  );
  assert.deepEqual(
    ids(
      buildWeightOptions(
        [
          variant({ compositeId: "a", size: 50 }),
          variant({ compositeId: "b" })
        ],
        "a"
      )
    ),
    ["a"]
  );
  assert.deepEqual(buildWeightOptions([], "a"), []);
  assert.deepEqual(buildWeightOptions(null, "a"), []);
  assert.deepEqual(
    buildWeightOptions(
      [
        variant({ compositeId: "a", size: 50 }),
        variant({ compositeId: "b", size: 100 })
      ],
      undefined
    ),
    []
  );
});

test("a flavour with an unknown current weight still links to its known pack", () => {
  const rows = [
    variant({ compositeId: "a", size: 100 }),
    variant({ compositeId: "b" })
  ];
  const options = buildWeightOptions(rows, "b");
  assert.deepEqual(ids(options), ["a"]);
  assert.equal(options[0].isCurrent, false);
  assert.deepEqual(links(renderWeights("uk", options)), [
    { href: "/tobacco/brand/a", current: undefined, text: "100 г" }
  ]);
});

test("a pack without a flavour identity shows its own size and cannot link to another flavour", () => {
  const options = buildWeightOptions(
    [
      variant({ compositeId: "current", size: 50, tobaccoId: null }),
      variant({ compositeId: "other", size: 100, tobaccoId: "grape" })
    ],
    "current"
  );
  assert.deepEqual(
    options.map(({ size, inStock, isCurrent }) => [size, inStock, isCurrent]),
    [
      [50, true, true],
      [100, undefined, false]
    ]
  );
  assert.equal(options[1].href, undefined);
  const html = renderWeights("uk", options);
  assert.match(html, /наявність не підтверджено/);
  assert.doesNotMatch(html, /немає в наявності/);
});

test("stocked duplicates can be opened from a sold-out pack of the same size", () => {
  const rows = [
    variant({ compositeId: "old-50", size: 50, numberOf: 0 }),
    variant({ compositeId: "new-50", size: 50 }),
    variant({ compositeId: "other-50", size: 50 }),
    variant({ compositeId: "b-100", size: 100 })
  ];
  const picked = (current) => ids(buildWeightOptions(rows, current));
  assert.deepEqual(picked("b-100"), ["new-50", "b-100"]);
  assert.deepEqual(picked("old-50"), ["new-50", "b-100"]);
  const duplicate = buildWeightOptions(rows.slice(0, 2), "old-50");
  assert.equal(duplicate[0].isCurrent, true);
  assert.deepEqual(links(renderWeights("uk", duplicate)), [
    { href: "/tobacco/brand/new-50", current: "true", text: "50 г" }
  ]);
  assert.deepEqual(picked("other-50"), ["other-50", "b-100"]);
});

const silenceErrors = () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args);
  return { logged, restore: () => (console.error = original) };
};

const BRAND_ROWS = [
  { attributes: variant({ compositeId: "a", size: 100 }) },
  { attributes: variant({ compositeId: "b", size: 50 }) },
  { attributes: variant({ compositeId: "x", size: 25, tobaccoId: "lime" }) }
];

test("a product can use brand sizes without a legacy group key", async () => {
  const calls = [];
  const fetchVariants = async (brand) => {
    calls.push(brand);
    return BRAND_ROWS;
  };
  for (const [brand, compositeId] of [
    [undefined, "a"],
    ["brand", undefined]
  ]) {
    assert.deepEqual(
      await loadTobaccoWeights({ brand, compositeId, fetchVariants }),
      { options: [], siblings: [] }
    );
  }
  const { weight, options, siblings } = await loadTobaccoWeights({
    brand: "brand",
    compositeId: "a",
    fetchVariants
  });
  assert.deepEqual(calls, ["brand"]);
  assert.equal(weight, 100);
  assert.ok(siblings.includes("a"));
  for (const id of siblings) {
    const row = BRAND_ROWS.find(
      ({ attributes }) => attributes.compositeId === id
    );
    assert.ok(row, id);
  }
  assert.deepEqual(
    options.map(({ size, inStock, isCurrent }) => [size, inStock, isCurrent]),
    [
      [25, false, false],
      [50, true, false],
      [100, true, true]
    ]
  );
});

test("an unknown product or SKU weight never borrows another flavour's weight", async () => {
  for (const [compositeId, rows] of [
    ["missing", BRAND_ROWS],
    ["a", [{ attributes: variant({ compositeId: "a" }) }]]
  ]) {
    const result = await loadTobaccoWeights({
      brand: "brand",
      compositeId,
      fetchVariants: async () => rows
    });
    assert.equal(result.weight, undefined);
    assert.deepEqual(result.options, []);
  }
});

test("a failed variant request gives no weight and no switcher", async () => {
  const errors = silenceErrors();
  let unavailable = 0;
  assert.deepEqual(
    await loadTobaccoWeights({
      brand: "brand",
      compositeId: "a",
      fetchVariants: async () => {
        throw new Error("offline");
      },
      onUnavailable: () => {
        unavailable += 1;
      }
    }),
    { options: [], siblings: [] }
  );
  assert.equal(unavailable, 1);
  errors.logged.length = 0;
  try {
    for (const fetchVariants of [
      async () => {
        throw new Error('Cannot query field "weight"');
      },
      () => {
        throw new Error("thrown before a promise exists");
      }
    ]) {
      assert.deepEqual(
        await loadTobaccoWeights({
          brand: "brand",
          compositeId: "a",
          fetchVariants
        }),
        { options: [], siblings: [] }
      );
    }
    assert.equal(errors.logged.length, 2);
  } finally {
    errors.restore();
  }
  assert.deepEqual(
    await loadTobaccoWeights({
      brand: "brand",
      compositeId: "a",
      fetchVariants: async () => []
    }),
    { weight: undefined, options: [], siblings: [] }
  );
});

test("a stalled variant request times out like a failure", async () => {
  const errors = silenceErrors();
  try {
    const started = Date.now();
    const result = await loadTobaccoWeights({
      brand: "brand",
      compositeId: "a",
      fetchVariants: () => new Promise(() => {}),
      timeoutMs: 20
    });
    assert.deepEqual(result, { options: [], siblings: [] });
    assert.ok(Date.now() - started < 1000);
    assert.match(String(errors.logged[0]?.[1]?.message), /timed out/);
  } finally {
    errors.restore();
  }
});

test("the variant request waits about four seconds at most by default", () => {
  const { WEIGHT_VARIANTS_TIMEOUT_MS } = createLoader({})(
    resolve(src, "utils/catalog/tobaccoWeight.ts")
  );
  assert.equal(WEIGHT_VARIANTS_TIMEOUT_MS, 4000);
});

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);

const renderWeights = (locale, options) => {
  const Link = ({ children, prefetch, ...props }) =>
    React.createElement("a", props, children);
  const { Weights } = createLoader({
    "@/utils/navigation": { Link },
    "next-intl": {
      useTranslations: (namespace) =>
        createTranslator({ locale, messages: messages[locale], namespace })
    }
  })(resolve(src, "componets/molecules/Weights/index.tsx"));
  return renderToStaticMarkup(React.createElement(Weights, { options }));
};

const OPTIONS = [
  {
    compositeId: "a",
    size: 50,
    href: "/tobacco/swipe/a",
    inStock: false,
    isCurrent: false
  },
  {
    compositeId: "b",
    size: 100,
    inStock: true,
    isCurrent: true
  },
  {
    compositeId: "c",
    size: 250,
    href: "/tobacco/swipe/c",
    inStock: true,
    isCurrent: false
  }
];

const links = (html) =>
  [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(
    ([, attributes, inner]) => ({
      href: attributes.match(/href="([^"]*)"/)?.[1],
      current: attributes.match(/aria-current="([^"]*)"/)?.[1],
      text: inner.replace(/<[^>]+>/g, "")
    })
  );

for (const [locale, label, outOfStock] of [
  ["uk", "Вага", "немає в наявності"],
  ["ru", "Вес", "нет в наличии"]
]) {
  test(`${locale}: stocked weights are links and unavailable ones explain their state`, () => {
    const html = renderWeights(locale, OPTIONS);
    assert.match(html, new RegExp(`>${label}</span>`));
    assert.match(html, /<ul aria-labelledby="[^"]+"/);
    assert.match(html, /aria-disabled="true"/);
    assert.ok(html.includes(outOfStock));
    assert.deepEqual(links(html), [
      { href: "/tobacco/swipe/c", current: undefined, text: "250 г" }
    ]);
    assert.match(html, /aria-current="true"[^>]*>100 г</);
  });
}

test("one known size is displayed without a switcher", () => {
  assert.equal(renderWeights("uk", []), "");
  const single = renderWeights("uk", OPTIONS.slice(1, 2));
  assert.match(single, /100 г/);
  assert.deepEqual(links(single), []);
});

const fieldsUnder = (document, typeCondition) => {
  const found = [];
  visit(document, {
    InlineFragment(node) {
      if (node.typeCondition?.name.value === typeCondition)
        found.push(print(node));
    },
    FragmentDefinition(node) {
      if (node.typeCondition.name.value === typeCondition)
        found.push(print(node));
    }
  });
  return found.join("\n").replace(/\s+/g, " ");
};

test("a tobacco card shows the SKU's grams beside its price even with a long name", () => {
  const load = createLoader({
    "@/utils/helpers": {
      isInStock: () => true,
      calculeteAmountWithDiscount: (price) => price
    },
    "@/utils/navigation": {
      Link: ({ href, children }) => React.createElement("a", { href }, children)
    },
    "./CardHeader": { CardHeader: () => null },
    "./CardFooter": { CardFooter: () => null },
    "@/componets/atoms/Typography": {
      Typography: ({ text }) => React.createElement("h3", null, text)
    },
    "next-intl": {
      useTranslations: (namespace) =>
        createTranslator({ locale: "uk", messages: messages.uk, namespace })
    }
  });
  const Card = load(resolve(src, "componets/organisms/Card/index.tsx")).default;
  const render = (args) =>
    renderToStaticMarkup(
      React.createElement(Card, {
        card: {
          id: "1",
          attributes: {
            name: "Swipe Pumpkin Pie",
            price: 190,
            ...variant({ compositeId: "pie", ...args })
          }
        }
      })
    );
  assert.match(render({ size: 100 }), /₴190[\s\S]*>100 г</);
  assert.doesNotMatch(render({}), /\d+ г</);
  assert.doesNotMatch(render({ category: "coal", size: 100 }), /\d+ г</);
});

test("every query that renders product cards includes the pack's own weight", () => {
  const load = createLoader({});
  const schema = load(resolve(src, "query/schema.ts"));
  for (const query of [
    schema.GET_PRODUCTS_QUERY,
    schema.GET_PRODUCTS_RANGE_QUERY,
    schema.GET_TOP_PRODUCTS_QUERY,
    schema.GET_NEW_PRODUCTS_QUERY,
    schema.GET_DISCOUNT_PRODUCTS_QUERY,
    schema.GET_ALL_PRODUCTS_QUERY,
    schema.GET_ALL_PRODUCTS_BY_NAME_QUERY,
    schema.SEARCH_PRODUCTS_QUERY
  ]) {
    assert.match(
      fieldsUnder(query, "ComponentProductsTobacco"),
      /weight \{ data \{ attributes \{ size \} \} \}/
    );
  }
});

test("catalogue cache entries written before cards contained grams are ignored", () => {
  const { getProductListCache, saveProductListCache } = createLoader({})(
    resolve(src, "utils/helpers/productListCache.ts")
  );
  const store = new Map();
  const storage = {
    getItem: (key) => store.get(key),
    setItem: (key, value) => store.set(key, value)
  };
  const key = "uk/tobacco/swipe";
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage"
  );
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: storage
  });
  try {
    store.set(
      "productListCache::" + key,
      JSON.stringify({ timestamp: Date.now(), products: [{}], pagination: {} })
    );
    assert.equal(getProductListCache(key), null);
    const fresh = {
      products: [variant({ compositeId: "a", size: 50 })],
      pagination: {}
    };
    saveProductListCache(key, fresh);
    assert.deepEqual(getProductListCache(key), fresh);
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else delete globalThis.sessionStorage;
  }
});

test("only the optional variant query asks for the new weight field", () => {
  const {
    GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY,
    GET_TOBACCO_BRAND_VARIANTS_QUERY
  } = createLoader({})(resolve(src, "query/tobacco.ts"));
  const product = print(GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY);
  assert.doesNotMatch(product, /\bweight\s*\{/);

  const tobaccoFields = fieldsUnder(
    GET_TOBACCO_BRAND_VARIANTS_QUERY,
    "ComponentProductsTobacco"
  );
  assert.match(tobaccoFields, /weight \{ data \{ attributes \{ size \} \} \}/);
  assert.match(tobaccoFields, /tobacco \{ data \{ documentId \} \}/);
  assert.doesNotMatch(tobaccoFields, /weights/);
  const variants = print(GET_TOBACCO_BRAND_VARIANTS_QUERY).replace(/\s+/g, " ");
  assert.match(variants, /brand: \{slug: \{eq: \$brand\}\}/);
  assert.match(variants, /category: \{name: \{eq: "tobacco"\}\}/);
  assert.match(variants, /pagination: \{page: \$page, pageSize: 250\}/);
});
