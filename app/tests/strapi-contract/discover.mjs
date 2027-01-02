import { parse } from "graphql";
import { resolve } from "node:path";

import { load, src } from "../helpers/load-ts.mjs";

const { buildListFilters } = load(resolve(src, "utils/catalog/filters.ts"));
const { bongTotalsVariables } = load(resolve(src, "query/bong.ts"));
const { landingTotalsVariables } = load(resolve(src, "query/landingTotals.ts"));
const { PRODUCTS_ORDER_LIMIT } = load(resolve(src, "query/schema.ts"));
const { listSplit, splitFilters, PAGE_SIZE } = load(
  resolve(src, "utils/catalog/productPage.ts")
);

const LOCALES = ["uk", "ru"];
const SITEMAP_PAGE_SIZE = 250;
// Below the GraphQL page cap of both backends (maxLimit 250 on Strapi 5).
export const DISCOVERY_PAGE_SIZE = 100;
const PAGE_META = "meta { pagination { total pageSize } }";

const PRODUCTS = parse(`
  query DiscoverProducts($locale: I18NLocaleCode!, $page: Int!, $pageSize: Int!) {
    products: products_connection(
      locale: $locale
      sort: ["createdAt:asc", "compositeId:asc"]
      pagination: { page: $page, pageSize: $pageSize }
    ) {
      data {
        attributes {
          compositeId
          odId
          productOdId
          likes
          name
          numberOf
          price
          discount
          category { data { attributes { name } } }
          type { data { attributes { slugType } } }
          brand { data { attributes { slug } } }
          gallery: gallery_connection { data { id } }
          additionalInfo {
            ... on ComponentAdditionalColor {
              colors: colors_connection { data { id } }
            }
          }
        }
      }
      ${PAGE_META}
    }
  }
`);

const BRANDS = parse(`
  query DiscoverBrands($page: Int!, $pageSize: Int!) {
    brands: brands_connection(
      sort: ["createdAt:asc", "slug:asc"]
      pagination: { page: $page, pageSize: $pageSize }
    ) {
      data {
        attributes {
          slug
          categories: categories_connection { data { attributes { name } } }
          types: types_connection { data { attributes { slugType } } }
        }
      }
      ${PAGE_META}
    }
  }
`);

const TYPES = parse(`
  query DiscoverTypes($page: Int!, $pageSize: Int!) {
    types: types_connection(
      sort: ["createdAt:asc", "slugType:asc"]
      pagination: { page: $page, pageSize: $pageSize }
    ) {
      data {
        attributes {
          slugType
          categories: categories_connection { data { attributes { name } } }
        }
      }
      ${PAGE_META}
    }
  }
`);

const FILTERS = parse(`
  query DiscoverFilters($locale: I18NLocaleCode!, $page: Int!, $pageSize: Int!) {
    filters: filters_connection(
      locale: $locale
      sort: ["createdAt:asc", "page:asc"]
      pagination: { page: $page, pageSize: $pageSize }
    ) {
      data { attributes { page } }
      ${PAGE_META}
    }
  }
`);

const PROMOCODES = parse(`
  query DiscoverPromocodes {
    promocodes: promocodes_connection(
      sort: "createdAt:desc"
      pagination: { limit: 1 }
    ) {
      data { attributes { name } }
    }
  }
`);

const ORDERS = parse(`
  query DiscoverOrders {
    orders: orders_connection(
      filters: { idempotencyKey: { notNull: true } }
      sort: "createdAt:desc"
      pagination: { limit: 1 }
    ) {
      data { attributes { idempotencyKey } }
    }
  }
`);

const rows = (connection) => connection?.data ?? [];

export const fetchAllRows = async (run, document, root, variables = {}) => {
  const all = [];
  for (let page = 1; ; page += 1) {
    const connection = (
      await run(document, { ...variables, page, pageSize: DISCOVERY_PAGE_SIZE })
    )?.[root];
    const batch = rows(connection);
    const { total, pageSize } = connection?.meta?.pagination ?? {};
    all.push(...batch);
    const short = batch.length < DISCOVERY_PAGE_SIZE && all.length < total;
    if (pageSize !== DISCOVERY_PAGE_SIZE || short || !Number.isInteger(total)) {
      throw new Error(
        `discovery: ${root} page ${page} returned ${batch.length} rows (pageSize ${pageSize}, total ${total}) for pageSize ${DISCOVERY_PAGE_SIZE}; the server caps pagination below it (GraphQL maxLimit), lower DISCOVERY_PAGE_SIZE`
      );
    }
    if (all.length >= total || !batch.length) {
      if (all.length !== total) {
        throw new Error(
          `discovery: ${root} returned ${all.length} rows of ${total}`
        );
      }
      return { rows: all, total };
    }
  }
};

const names = (connection) =>
  rows(connection).map((row) => row.attributes.name ?? row.attributes.slugType);
const unique = (items) => [...new Set(items)];
const json = (value) => JSON.parse(JSON.stringify(value));

const toProduct = ({ attributes: a }) => ({
  compositeId: a.compositeId,
  odId: a.odId,
  productOdId: a.productOdId,
  likes: a.likes,
  name: a.name ?? "",
  numberOf: a.numberOf ?? 0,
  discount: a.discount ?? 0,
  category: a.category?.data?.attributes.name,
  type: a.type?.data?.attributes.slugType,
  brand: a.brand?.data?.attributes.slug,
  gallery: rows(a.gallery).length,
  colors: (a.additionalInfo ?? []).reduce(
    (sum, info) => sum + rows(info?.colors).length,
    0
  )
});

const maxBy = (items, score) =>
  items.reduce((best, item) => (score(item) > score(best) ? item : best));

// A few products per category that cover the optional parts of the page.
const pickProducts = (products) => {
  if (!products.length) return [];
  const picks = [
    maxBy(products, (p) => p.colors),
    maxBy(products, (p) => p.gallery),
    products.find((p) => p.type && p.brand) ?? products[0],
    products[Math.floor(products.length / 2)]
  ];
  return unique(picks);
};

const topProductOdIds = (products, count) => {
  const groups = new Map();
  for (const p of products) {
    if (p.productOdId == null) continue;
    groups.set(p.productOdId, (groups.get(p.productOdId) ?? 0) + 1);
  }
  return [...groups]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, count)
    .map(([id]) => id);
};

const searchTerm = (products) => {
  const counts = new Map();
  for (const p of products) {
    const word = p.name.toLowerCase().split(/\s+/)[0];
    if (word && word.length >= 3) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  if (!counts.size) return undefined;
  return [...counts].sort(
    (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)
  )[0][0];
};

export const discoverVariables = async (run) => {
  const catalog = {};
  const totals = {};
  for (const locale of LOCALES) {
    const products = await fetchAllRows(run, PRODUCTS, "products", { locale });
    catalog[locale] = products.rows.map(toProduct);
    totals[locale] = products.total;
  }
  const brands = (await fetchAllRows(run, BRANDS, "brands")).rows.map((b) => ({
    slug: b.attributes.slug,
    categories: names(b.attributes.categories),
    types: names(b.attributes.types)
  }));
  const types = (await fetchAllRows(run, TYPES, "types")).rows.map((t) => ({
    slug: t.attributes.slugType,
    categories: names(t.attributes.categories)
  }));
  const filterPages = {};
  for (const locale of LOCALES) {
    filterPages[locale] = unique(
      (await fetchAllRows(run, FILTERS, "filters", { locale })).rows.map(
        (f) => f.attributes.page
      )
    );
  }
  const promocode = rows((await run(PROMOCODES, {})).promocodes)[0]?.attributes
    .name;
  const orderKey = rows((await run(ORDERS, {})).orders)[0]?.attributes
    .idempotencyKey;

  const byCategory = (locale, category) =>
    catalog[locale].filter((p) => p.category === category);
  const categories = unique(catalog.uk.map((p) => p.category)).filter(Boolean);
  const inStock = (p) => p.numberOf > 0;

  const productCases = (...cats) =>
    LOCALES.flatMap((locale) =>
      cats.flatMap((category) =>
        pickProducts(byCategory(locale, category)).map((p) => ({
          locale,
          compositeId: p.compositeId
        }))
      )
    );

  const productOdIdCases = (category) =>
    LOCALES.flatMap((locale) =>
      topProductOdIds(byCategory(locale, category), 2).map((productOdId) => ({
        locale,
        productOdId
      }))
    );

  const compositeIdSets = (size) =>
    LOCALES.map((locale) => ({
      locale,
      compositeIds: categories
        .flatMap((category) => pickProducts(byCategory(locale, category)))
        .map((p) => p.compositeId)
        .slice(0, size)
        .reverse()
    })).filter((c) => c.compositeIds.length);

  const listCases = (defaultFilter, matches) =>
    LOCALES.flatMap((locale) => {
      const count = catalog[locale].filter(matches).length;
      const pages = Math.min(2, Math.ceil(count / PAGE_SIZE));
      return Array.from({ length: pages }, (_, index) => ({
        locale,
        filters: json(buildListFilters({ defaultFilter })),
        page: index + 1
      }));
    });

  const brandPairs = unique(
    brands.flatMap((b) =>
      b.types.flatMap((type) =>
        b.categories.map((category) => JSON.stringify([type, category]))
      )
    )
  ).map((pair) => JSON.parse(pair));

  const terms = LOCALES.map((locale) => [
    locale,
    searchTerm(catalog[locale])
  ]).filter(([, name]) => name);

  const splitCategories = categories.filter((c) => listSplit(c));
  const plainCategories = categories.filter((c) => !listSplit(c));

  const rangeCases = splitCategories.flatMap((category) => {
    const { head, tail } = splitFilters(
      buildListFilters({ category }),
      listSplit(category)
    );
    return LOCALES.flatMap((locale) => [
      json({
        locale,
        filters: head,
        countFilters: tail,
        start: 0,
        limit: PAGE_SIZE
      }),
      json({
        locale,
        filters: tail,
        countFilters: head,
        start: 0,
        limit: PAGE_SIZE
      })
    ]);
  });

  const orderCases = splitCategories.flatMap((category) => {
    const { head, tail } = splitFilters(
      buildListFilters({ category }),
      listSplit(category)
    );
    return LOCALES.map((locale) =>
      json({
        locale,
        filters: head,
        countFilters: tail,
        start: 0,
        limit: PRODUCTS_ORDER_LIMIT
      })
    );
  });

  const categoryListCases = plainCategories.flatMap((category) => {
    const sample = byCategory("uk", category).find((p) => p.brand);
    return LOCALES.flatMap((locale) =>
      [
        { category },
        sample && { category, brandSlug: sample.brand },
        sample?.type && { category, type: sample.type }
      ]
        .filter(Boolean)
        .map((route) => ({
          locale,
          filters: json(buildListFilters(route)),
          page: 1
        }))
    );
  });

  const minPriceCases = [...categories, undefined].map((category) => {
    const split = listSplit(category);
    const filters = {
      ...(category ? { category: { name: { eq: category } } } : {}),
      numberOf: { gt: 0 },
      price: { gte: 1 },
      ...(split ? { not: split } : {})
    };
    return {
      page: 1,
      discountedFilters: { ...filters, discount: { gte: 1 } },
      undiscountedFilters: {
        ...filters,
        or: [{ discount: { null: true } }, { discount: { lt: 1 } }]
      }
    };
  });

  const sitemapPages = (total) =>
    Array.from(
      { length: Math.max(1, Math.ceil(total / SITEMAP_PAGE_SIZE)) },
      (_, index) => ({ page: index + 1 })
    );

  const liked = catalog.uk.find((p) => p.odId != null);
  const orderable = catalog.uk.find(inStock);

  return {
    GET_ACCESSORY_PRODUCT_BY_COMPOSITE_ID_QUERY: productCases("accessory"),
    GET_HOOKAH_PRODUCT_BY_COMPOSITE_ID_QUERY: productCases("hookah"),
    GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY: productCases("tobacco", "coal"),
    GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY: productOdIdCases("accessory"),
    GET_HOOKAHS_BY_PRODUCT_OD_ID_QUERY: productOdIdCases("hookah"),
    GET_BONG_BY_PRODUCT_OD_ID_QUERY: productOdIdCases("bong"),
    GET_POD_BY_PRODUCT_OD_ID_QUERY: productOdIdCases("pod"),
    GET_POD_PRODUCT_BY_COMPOSITE_ID_QUERY: productCases("pod"),
    BONG_TOTALS_QUERY: LOCALES.map((locale) =>
      json(bongTotalsVariables(locale))
    ),
    LANDING_TOTALS_QUERY: LOCALES.map((locale) =>
      json(landingTotalsVariables(locale, { group: "base" }))
    ),
    POD_LANDING_TOTALS_QUERY: LOCALES.map((locale) =>
      json(landingTotalsVariables(locale, { group: "pod" }))
    ),
    GET_BRAND_BY_SLUG_QUERY: [
      ...categories.flatMap((category) => {
        const brand = brands.find((b) => b.categories.includes(category));
        return brand ? [{ slug: brand.slug }] : [];
      }),
      ...brandPairs.slice(0, 4).map(([slugType]) => ({
        slug: brands.find((b) => b.types.includes(slugType)).slug,
        slugType
      }))
    ],
    GET_ALL_BRANDS_QUERY: unique(brands.flatMap((b) => b.categories)).map(
      (category) => ({ category })
    ),
    GET_BRANDS_BY_TYPE_SLUG_QUERY: brandPairs.map(([slugType, category]) => ({
      slugType,
      category
    })),
    GET_TYPES_BY_CATEGORY_QUERY: unique(
      types.flatMap((t) => t.categories)
    ).flatMap((category) => LOCALES.map((locale) => ({ category, locale }))),
    GET_POPULATED_TYPES_BY_CATEGORY_QUERY: unique(
      types.flatMap((t) => t.categories)
    ).flatMap((category) => LOCALES.map((locale) => ({ category, locale }))),
    GET_TYPES_BY_SLUG_QUERY: types.map((t) => ({ slug: t.slug })),
    GET_FILTER_QUERY: LOCALES.flatMap((locale) =>
      filterPages[locale].map((page) => ({ locale, page }))
    ),
    GET_ORDER_PRODUCTS_QUERY: compositeIdSets(8),
    GET_PRODUCTS_BY_COMPOSITE_ID_QUERY: compositeIdSets(12),
    GET_ORDER_BY_KEY_QUERY: orderKey ? [{ key: orderKey }] : [],
    GET_UNNOTIFIED_ORDERS_QUERY: [{ limit: 12 }],
    CHECK_PROMOCODE: promocode ? [{ name: promocode }] : [],
    GET_TOP_PRODUCTS_QUERY: listCases({ numberOf: { gt: 0 } }, inStock),
    GET_NEW_PRODUCTS_QUERY: listCases({ numberOf: { gt: 0 } }, inStock),
    GET_DISCOUNT_PRODUCTS_QUERY: listCases(
      { discount: { gt: 1 }, numberOf: { gt: 0 } },
      (p) => inStock(p) && p.discount > 1
    ),
    GET_ALL_PRODUCTS_QUERY: LOCALES.map((locale) => ({
      locale,
      limit: 15,
      discountLimit: 1
    })),
    GET_ALL_PRODUCTS_BY_NAME_QUERY: terms.map(([locale, name]) => ({
      locale,
      name,
      page: 1
    })),
    SEARCH_PRODUCTS_QUERY: terms.map(([locale, name]) => ({
      locale,
      name,
      limit: 10
    })),
    GET_PRODUCTS_QUERY: categoryListCases,
    GET_PRODUCTS_RANGE_QUERY: rangeCases,
    GET_PRODUCTS_ORDER_QUERY: orderCases,
    GET_CATEGORY_MIN_PRICE_QUERY: minPriceCases,
    GET_CATEGORY_DISCOUNTED_PRICES_QUERY: minPriceCases.map(
      ({ discountedFilters, page }) => ({ discountedFilters, page })
    ),
    GET_SITEMAP_PRODUCTS_QUERY: sitemapPages(totals.uk),
    GET_SITEMAP_TRANSLATIONS_QUERY: sitemapPages(totals.ru),
    CHANGE_LIKES_MUTATION: liked
      ? [
          { odId: liked.odId, delta: 1 },
          { odId: liked.odId, delta: -1 }
        ]
      : [],
    CREATE_ORDER_MUTATION: orderable
      ? [
          {
            data: {
              name: "Contract",
              lastName: "Check",
              phoneNumber: "+380 00 000 00 09",
              address: "Kyiv",
              department: "NP 9",
              order: [{ compositeId: orderable.compositeId, quantity: 1 }],
              promocode: null,
              idempotencyKey: `contract-${Date.now()}`,
              requestHash: "contract",
              publishedAt: new Date().toISOString()
            }
          }
        ]
      : []
  };
};
