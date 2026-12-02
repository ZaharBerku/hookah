import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");
const { print, visit } = appRequire("graphql");

const { resolveTobaccoWeight, buildWeightOptions, loadTobaccoWeights } =
  createLoader({})(resolve(src, "utils/catalog/tobaccoWeight.ts"));

const weight = (size) => ({ data: { attributes: { size } } });
const tobacco = (...sizes) => ({
  data: {
    attributes: { weights: { data: sizes.map((size) => weight(size).data) } }
  }
});

const variant = ({
  compositeId,
  size,
  tobaccoSizes = [],
  numberOf = 5,
  brand = "swipe",
  category = "tobacco"
}) => ({
  compositeId,
  numberOf,
  category: { data: { attributes: { name: category } } },
  brand: brand ? { data: { attributes: { slug: brand } } } : { data: null },
  product: [
    {
      weight: size === undefined ? { data: null } : weight(size),
      tobacco: tobacco(...tobaccoSizes)
    }
  ]
});

test("a product's own weight is used", () => {
  assert.equal(
    resolveTobaccoWeight([{ weight: weight(50), tobacco: tobacco(100) }]),
    50
  );
  assert.equal(
    resolveTobaccoWeight([{ weight: weight(250), tobacco: tobacco(50, 100) }]),
    250
  );
});

test("without its own weight a product falls back to a single tobacco weight", () => {
  assert.equal(
    resolveTobaccoWeight([{ weight: { data: null }, tobacco: tobacco(100) }]),
    100
  );
  assert.equal(
    resolveTobaccoWeight([{ weight: null, tobacco: tobacco(100) }]),
    100
  );
  assert.equal(resolveTobaccoWeight([{ tobacco: tobacco("40") }]), 40);
});

test("a tobacco entry with several weights or none gives no weight", () => {
  assert.equal(
    resolveTobaccoWeight([
      { weight: { data: null }, tobacco: tobacco(50, 100) }
    ]),
    undefined
  );
  assert.equal(
    resolveTobaccoWeight([{ weight: { data: null }, tobacco: tobacco() }]),
    undefined
  );
  assert.equal(
    resolveTobaccoWeight([{ weight: null, tobacco: { data: null } }]),
    undefined
  );
  assert.equal(
    resolveTobaccoWeight([{ weight: null, tobacco: null }]),
    undefined
  );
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
      resolveTobaccoWeight([{ weight: weight(size), tobacco: tobacco() }]),
      undefined,
      String(size)
    );
  }
  assert.equal(resolveTobaccoWeight([{}, { weight: weight(100) }]), 100);
});

test("options are sorted by weight and link to each product", () => {
  const options = buildWeightOptions(
    [
      variant({ compositeId: "swipe-250", size: 250 }),
      variant({ compositeId: "swipe-50", size: 50 }),
      variant({ compositeId: "swipe-100", tobaccoSizes: [100] })
    ],
    "swipe-100"
  );
  assert.deepEqual(options, [
    {
      compositeId: "swipe-50",
      size: 50,
      href: "/tobacco/swipe/swipe-50",
      inStock: true,
      isCurrent: false
    },
    {
      compositeId: "swipe-100",
      size: 100,
      href: "/tobacco/swipe/swipe-100",
      inStock: true,
      isCurrent: true
    },
    {
      compositeId: "swipe-250",
      size: 250,
      href: "/tobacco/swipe/swipe-250",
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

test("products without a weight or a page are left out", () => {
  const options = buildWeightOptions(
    [
      variant({ compositeId: "a", size: 50 }),
      variant({ compositeId: "b", size: 100 }),
      variant({ compositeId: "c", tobaccoSizes: [50, 100] }),
      variant({ compositeId: "d", size: 250, brand: null }),
      variant({ compositeId: "", size: 200 }),
      null,
      undefined
    ],
    "a"
  );
  assert.deepEqual(
    options.map(({ compositeId }) => compositeId),
    ["a", "b"]
  );
});

test("the switcher is hidden for fewer than two weights", () => {
  assert.deepEqual(
    buildWeightOptions([variant({ compositeId: "a", size: 50 })], "a"),
    []
  );
  assert.deepEqual(
    buildWeightOptions(
      [variant({ compositeId: "a", size: 50 }), variant({ compositeId: "b" })],
      "a"
    ),
    []
  );
  assert.deepEqual(buildWeightOptions([], "a"), []);
  assert.deepEqual(buildWeightOptions(null, "a"), []);
});

test("the switcher is hidden when the current product has no weight", () => {
  assert.deepEqual(
    buildWeightOptions(
      [
        variant({ compositeId: "a", size: 50 }),
        variant({ compositeId: "b", size: 100 }),
        variant({ compositeId: "c" })
      ],
      "c"
    ),
    []
  );
});

test("one option per weight: the current product, then one in stock, wins", () => {
  const rows = [
    variant({ compositeId: "old-50", size: 50, numberOf: 0 }),
    variant({ compositeId: "new-50", size: 50 }),
    variant({ compositeId: "other-50", size: 50 }),
    variant({ compositeId: "b-100", size: 100 })
  ];
  const ids = (current) =>
    buildWeightOptions(rows, current).map(({ compositeId }) => compositeId);
  assert.deepEqual(ids("b-100"), ["new-50", "b-100"]);
  assert.deepEqual(ids("old-50"), ["old-50", "b-100"]);
  assert.deepEqual(ids("other-50"), ["other-50", "b-100"]);
});

const silenceErrors = () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args);
  return { logged, restore: () => (console.error = original) };
};

const GROUP = {
  products: {
    data: [
      { attributes: variant({ compositeId: "a", size: 100 }) },
      { attributes: variant({ compositeId: "b", size: 50 }) }
    ]
  }
};

test("variants are fetched only for a product with a group key", async () => {
  const calls = [];
  const fetchVariants = async (productOdId) => {
    calls.push(productOdId);
    return GROUP;
  };
  for (const productOdId of [null, undefined, "7", 1.5]) {
    assert.deepEqual(
      await loadTobaccoWeights({
        productOdId,
        compositeId: "a",
        fetchVariants
      }),
      { options: [] }
    );
  }
  assert.deepEqual(
    await loadTobaccoWeights({
      productOdId: 7,
      compositeId: undefined,
      fetchVariants
    }),
    { options: [] }
  );
  assert.deepEqual(calls, []);

  const { weight, options } = await loadTobaccoWeights({
    productOdId: 7,
    compositeId: "a",
    fetchVariants
  });
  assert.deepEqual(calls, [7]);
  assert.equal(weight, 100);
  assert.deepEqual(
    options.map(({ size, isCurrent }) => [size, isCurrent]),
    [
      [50, false],
      [100, true]
    ]
  );
});

test("the current product's weight comes from the group even without a switcher", async () => {
  const single = await loadTobaccoWeights({
    productOdId: 7,
    compositeId: "a",
    fetchVariants: async () => ({
      products: {
        data: [
          { attributes: variant({ compositeId: "a", tobaccoSizes: [250] }) }
        ]
      }
    })
  });
  assert.deepEqual(single, { weight: 250, options: [] });

  const missing = await loadTobaccoWeights({
    productOdId: 7,
    compositeId: "z",
    fetchVariants: async () => GROUP
  });
  assert.deepEqual(missing, { weight: undefined, options: [] });
});

test("a failed variant request gives no weight and no switcher", async () => {
  const errors = silenceErrors();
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
          productOdId: 7,
          compositeId: "a",
          fetchVariants
        }),
        { options: [] }
      );
    }
    assert.equal(errors.logged.length, 2);
  } finally {
    errors.restore();
  }
  assert.deepEqual(
    await loadTobaccoWeights({
      productOdId: 7,
      compositeId: "a",
      fetchVariants: async () => ({ products: { data: null } })
    }),
    { weight: undefined, options: [] }
  );
});

test("a stalled variant request times out like a failure", async () => {
  const errors = silenceErrors();
  try {
    const started = Date.now();
    const result = await loadTobaccoWeights({
      productOdId: 7,
      compositeId: "a",
      fetchVariants: () => new Promise(() => {}),
      timeoutMs: 20
    });
    assert.deepEqual(result, { options: [] });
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
  const Link = ({ children, ...props }) =>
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
    href: "/tobacco/swipe/b",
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
  test(`${locale}: every weight is a link and the current one is marked`, () => {
    const html = renderWeights(locale, OPTIONS);
    assert.match(html, new RegExp(`>${label}</span>`));
    assert.match(html, /<ul aria-labelledby="[^"]+"/);
    assert.deepEqual(links(html), [
      {
        href: "/tobacco/swipe/a",
        current: undefined,
        text: `50 г, ${outOfStock}`
      },
      { href: "/tobacco/swipe/b", current: "page", text: "100 г" },
      { href: "/tobacco/swipe/c", current: undefined, text: "250 г" }
    ]);
  });
}

test("no weight block is rendered for fewer than two options", () => {
  assert.equal(renderWeights("uk", []), "");
  assert.equal(renderWeights("uk", OPTIONS.slice(1, 2)), "");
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

test("only the optional variant query asks for the new weight field", () => {
  const {
    GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY,
    GET_TOBACCO_WEIGHT_VARIANTS_QUERY
  } = createLoader({})(resolve(src, "query/tobacco.ts"));
  const product = print(GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY);
  assert.doesNotMatch(product, /\bweight\s*\{/);
  assert.match(product, /\bproductOdId\b/);

  const tobaccoFields = fieldsUnder(
    GET_TOBACCO_WEIGHT_VARIANTS_QUERY,
    "ComponentProductsTobacco"
  );
  assert.match(tobaccoFields, /weight \{ data \{ attributes \{ size \} \} \}/);
  assert.match(
    tobaccoFields,
    /weights: weights_connection \{ data \{ attributes \{ size \} \} \}/
  );
  const variants = print(GET_TOBACCO_WEIGHT_VARIANTS_QUERY).replace(
    /\s+/g,
    " "
  );
  assert.match(variants, /productOdId: \{eq: \$productOdId\}/);
  assert.match(variants, /category: \{name: \{eq: "tobacco"\}\}/);
  assert.match(variants, /pagination: \{limit: 50\}/);
});
