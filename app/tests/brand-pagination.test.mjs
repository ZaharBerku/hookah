import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

for (const sort of ["recommended", "cheap"]) {
  test(`brand load more keeps the route subtype, filters and ${sort} sort`, async (t) => {
    t.after(() => delete globalThis.window);
    const search = new URLSearchParams({ sort, "price.gt": "10" });
    globalThis.window = { location: { search: `?${search}` }, scrollY: 0 };
    const urlFilters = { price: { gt: [10] } };
    const calls = [];
    const ProductSection = () => null;
    const WrapperProductWithFilter = () => null;
    const load = createLoader({
      react: {
        ...appRequire("react"),
        useState: (initial) => [
          typeof initial === "function" ? initial() : initial,
          () => {}
        ],
        useEffect: () => {},
        useLayoutEffect: () => {},
        useRef: (current) => ({ current }),
        useCallback: (fn) => fn
      },
      "@/componets/atoms": { Typography: () => null },
      "@/componets/molecules": { BrandSkeleton: () => null },
      "@/componets/organisms": {
        Cards: () => null,
        ProductSection,
        WrapperProductWithFilter
      },
      "react-hot-toast": { error: () => {} },
      "next-intl": { useLocale: () => "uk" },
      "next/navigation": { useSearchParams: () => search },
      "@/hooks": {
        useGetAllSearchParams: () => urlFilters,
        useProductListCache: () => ({
          updateCache: () => {},
          invalidateCache: () => {},
          getCacheKey: () => ""
        })
      },
      "@/hooks/useListPage": { useListPage: () => 1 },
      "@/hooks/usePageHref": { usePageHref: () => () => "" },
      "@/hooks/useRunQuery": {
        useRunQuery: () => async (_query, variables) => {
          calls.push(variables);
          return {
            products: {
              data: [],
              meta: {
                pagination: {
                  page: variables.page,
                  pageSize: 48,
                  pageCount: 2,
                  total: 96
                }
              }
            },
            counted: { meta: { pagination: { total: 0 } } }
          };
        }
      },
      "@/utils/helpers": { getLocale: ({ locale }) => locale }
    });
    const { buildListFilters, listKey } = load(
      resolve(src, "utils/catalog/filters.ts")
    );
    const { BrandPage } = load(resolve(src, "componets/pages/BrandPage.tsx"));
    const filters = buildListFilters({
      category: "coal",
      type: "kokosove",
      brandSlug: "yahya",
      urlFilters
    });
    const props = {
      label: "YAHYA",
      slugBrand: "yahya",
      category: "coal",
      type: "kokosove",
      loading: false,
      initialList: {
        key: listKey("uk", filters, sort),
        products: [],
        pagination: { page: 1, pageSize: 48, pageCount: 2, total: 96 }
      }
    };
    const tree = BrandPage(props);
    const wrapper = tree.props.children.find(
      (child) => child?.type === WrapperProductWithFilter
    );
    assert.equal(wrapper.props.filterMissing, undefined);
    const flagged = BrandPage({
      ...props,
      filterMissing: true
    }).props.children.find((child) => child?.type === WrapperProductWithFilter);
    assert.equal(flagged.props.filterMissing, true);
    await wrapper.props.children.props.fetchPaginationProduct();
    await wrapper.props.fetchFilterProduct(urlFilters);
    const [pagination, reload] = calls;
    assert.equal(
      pagination.page ?? pagination.start,
      sort === "recommended" ? 2 : 48
    );
    assert.equal(pagination.pageSize ?? pagination.limit, 48);
    assert.equal(reload.page ?? reload.start, sort === "recommended" ? 1 : 0);
    assert.deepEqual(pagination.filters, reload.filters);
    assert.deepEqual(pagination.sort, reload.sort);
    assert.deepEqual(
      sort === "recommended" ? pagination.filters : pagination.filters.and[0],
      {
        category: { name: { eq: "coal" } },
        type: { slugType: { eq: "kokosove" } },
        brand: { slug: { eq: "yahya" } },
        price: { gt: [10] }
      }
    );
  });
}
