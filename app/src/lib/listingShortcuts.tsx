import { totalsQuery } from "@/query/totals";
import { getMessages, getTranslations } from "next-intl/server";

import { brandInContext } from "@/lib/brandTexts";
import {
  catalogReadResult,
  listPageTags,
  markCatalogDegraded
} from "@/lib/catalogRead";
import { type ListSearchParams, listingReadBudget } from "@/lib/productList";
import { fetchCatalogData } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { landingKey, landingsOf } from "@/utils/catalog/bong";
import {
  CATALOG_LANDINGS,
  catalogLandingOf,
  getCatalogLandingMessages,
  landingCountFilters,
  landingPath
} from "@/utils/catalog/catalogLandings";
import type { FilterBrand } from "@/utils/catalog/filterBrands";
import {
  type InitialProductList,
  type ListFilters,
  buildListFilters
} from "@/utils/catalog/filters";
import {
  getLandingMessages,
  getListingSubtypeMessages,
  getListingTypeMessages
} from "@/utils/catalog/listingType";
import { listPageSize } from "@/utils/catalog/productPage";
import {
  brandsListedUnderSubtypeOnly,
  isSubtypeOf,
  subtypeSlugs,
  subtypesCoverType
} from "@/utils/catalog/subtypes";
import { isUnbranded } from "@/utils/catalog/unbranded";
import Link from "@/utils/navigation/link";
import { Category } from "@/utils/types/enum";

interface Listing {
  locale: "uk" | "ru";
  category: Category.HOOKAH | Category.ACCESSORY | Category.BONG;
  type?: string;
  subtype?: string;
  currentBrand?: string;
  brands?: FilterBrand[];
  types?: { attributes: { slugType: string } }[];
  initialList: InitialProductList | null;
  searchParams: ListSearchParams;
}

interface Target {
  path: string;
  name: string;
  filters: ListFilters;
  includeFirstPage?: boolean;
  brand?: string;
  parentIndex?: number;
}

// The CMS limits a document to 120 aliases and 4,400 tokens. Read larger groups serially in the same fill.
const BATCH_SIZE = 100;

async function readTotals(
  locale: string,
  targets: Target[],
  signal: AbortSignal
) {
  const totals: number[] = [];
  for (let offset = 0; offset < targets.length; offset += BATCH_SIZE) {
    const batch = targets.slice(offset, offset + BATCH_SIZE);
    const aliases = batch.map((_, i) => `n${i}`);
    const data = await fetchCatalogData(
      totalsQuery("ListingNavigationTotals", aliases),
      {
        locale,
        ...Object.fromEntries(aliases.map((key, i) => [key, batch[i].filters]))
      },
      signal
    );
    for (let i = 0; i < batch.length; i++) {
      const value = data?.[aliases[i]]?.meta?.pagination?.total;
      if (!Number.isSafeInteger(value) || value < 0)
        throw new Error("Incomplete listing totals");
      const parent = batch[i].parentIndex;
      if (parent !== undefined && value > totals[parent])
        throw new Error("Landing total exceeds its type total");
      totals.push(value);
    }
  }
  return totals;
}

const navigationTranslations = (locale: Listing["locale"]) =>
  getTranslations({ locale });

function targetsFor(
  listing: Listing,
  messages: unknown,
  t: Awaited<ReturnType<typeof navigationTranslations>>
) {
  const { category, type, subtype, currentBrand, types, brands } = listing;
  const targets: Target[] = [];
  if (types) {
    const section = category === Category.BONG ? "Bong" : "Accessory";
    const seen = new Set<string>();
    for (const { attributes } of types) {
      const { slugType } = attributes;
      if (
        seen.has(slugType) ||
        !getListingTypeMessages(messages, section, slugType)
      )
        continue;
      seen.add(slugType);
      const parentIndex = targets.length;
      targets.push({
        name: t(`Breadcrumb.${slugType}`),
        path: `${category}/${slugType}`,
        filters: buildListFilters({ category, type: slugType })
      });
      if (category !== Category.BONG) continue;
      for (const landing of landingsOf(slugType)) {
        const entry = getLandingMessages(messages, slugType, landing.slug);
        if (typeof entry?.title !== "string" || !entry.title.trim()) continue;
        targets.push({
          name: entry.title,
          path: `${category}/${landingKey(landing)}`,
          filters: buildListFilters({
            category,
            type: slugType,
            landing: landing.filter
          }),
          parentIndex
        });
      }
    }
    return targets;
  }
  if (type && !subtype) {
    for (const slug of subtypeSlugs(type)) {
      const entry = getListingSubtypeMessages(
        messages,
        "Accessory",
        type,
        slug
      );
      if (typeof entry?.name !== "string") continue;
      targets.push({
        path: `${category}/${type}/${slug}`,
        name: entry.name,
        filters: buildListFilters({ category, type, subtype: slug })
      });
    }
    if (brandsListedUnderSubtypeOnly(type)) return targets;
  }

  const targetSubtype = currentBrand ? undefined : subtype;
  for (const { slug, name } of brands ?? []) {
    if (typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(slug) || !name)
      continue;
    const unbranded = isUnbranded(slug);
    if (!type && (unbranded || catalogLandingOf("hookah", slug))) continue;
    if (type && !targetSubtype && isSubtypeOf(type, slug)) continue;
    const filters = buildListFilters({
      category,
      type,
      subtype: targetSubtype,
      brandSlug: slug
    });
    // The general brand route also checks the brand's linked types. Subtype routes use published products.
    if (type && !targetSubtype)
      filters.brand = { slug: { eq: slug }, types: { slugType: { eq: type } } };
    let label = unbranded ? t("Unbranded.inline") : name;
    if (currentBrand) {
      label = t("ListingShortcuts.all", {
        type: t(`Breadcrumb.${type}`).toLocaleLowerCase(listing.locale),
        name: label
      });
    } else if (unbranded) {
      const context = targetSubtype
        ? t(`Accessory.Types.${type}.Subtypes.${targetSubtype}.title`)
        : t(`Breadcrumb.${type}`);
      label = brandInContext(context, label, t("BrandFallback.brandBefore"));
    }
    targets.push({
      path: [category, type, targetSubtype, slug].filter(Boolean).join("/"),
      name: label,
      filters,
      brand: slug,
      includeFirstPage:
        !!currentBrand ||
        unbranded ||
        (!!type && !targetSubtype && subtypesCoverType(type))
    });
  }
  if (category === Category.HOOKAH) {
    for (const landing of CATALOG_LANDINGS) {
      if (landing.section !== "hookah" || landing.city || landing.selection)
        continue;
      const entry = getCatalogLandingMessages(
        messages,
        landing.section,
        landing.slug
      );
      if (typeof entry?.name === "string")
        targets.push({
          path: landingPath(landing),
          name: entry.name,
          filters: landingCountFilters(landing)
        });
    }
  }
  return targets;
}

export async function listingShortcuts(listing: Listing) {
  const { locale, category, type, currentBrand, initialList, searchParams } =
    listing;
  const total = initialList?.pagination?.total;
  if (
    !total ||
    !Number.isSafeInteger(total) ||
    total < 0 ||
    Object.keys(searchParams ?? {}).length
  )
    return null;
  if (
    currentBrand &&
    type &&
    !subtypesCoverType(type) &&
    !isUnbranded(currentBrand)
  )
    return null;
  const size = listPageSize(category);
  if (!type && total <= size) return null;
  const [messages, t] = await Promise.all([
    getMessages({ locale }),
    navigationTranslations(locale)
  ]);
  const targets = targetsFor(listing, messages, t).filter(
    (target) => target.includeFirstPage || total > size
  );
  if (!targets.length) return null;
  const filters = targets.map((target) => target.filters);
  const timeout = Math.min(3000, listingReadBudget(searchParams).timeoutMs);
  if (timeout <= 0) {
    markCatalogDegraded();
    return null;
  }
  let totals: number[];
  try {
    const result = await withTimeout(
      catalogReadResult({
        key: ["listing-navigation", locale, JSON.stringify(filters)],
        pageTags: listPageTags({ category, type, brandSlug: currentBrand }),
        load: (source) => readTotals(locale, targets, source)
      }),
      timeout,
      "Listing navigation timed out"
    );
    if (!result.current || !result.confirmed) {
      markCatalogDegraded();
      return null;
    }
    totals = result.value;
  } catch {
    markCatalogDegraded();
    return null;
  }

  const materialBrand =
    currentBrand && type && brandsListedUnderSubtypeOnly(type);
  const links = new Map<string, string>();
  targets.forEach(({ path, name, includeFirstPage, brand }, index) => {
    if (currentBrand && currentBrand !== brand) return;
    const count = totals[index];
    if (!count) return;
    if (currentBrand ? count < total : count > total) {
      markCatalogDegraded();
      return;
    }
    const pages = Math.ceil(count / size);
    // A single material can own the whole brand. Its general URL then has the material canonical.
    if (materialBrand && (count === total || pages !== 2)) return;
    const href = `/${locale}/${path}`;
    if (includeFirstPage) links.set(href, name);
    // Longer series already have a next and a previous page linking to page two.
    if (pages === 2 && (!currentBrand || materialBrand)) {
      links.set(
        `${href}?page=2`,
        `${name} ${t("Pagination.pageSuffix", { page: 2 })}`
      );
    }
  });
  if (!links.size) return null;
  return (
    <nav
      aria-label={t("ListingShortcuts.title")}
      className="mt-8 mx-auto w-full max-w-4xl"
    >
      <ul className="flex flex-wrap gap-2">
        {Array.from(links, ([href, name]) => (
          <li key={href}>
            <Link
              href={href}
              prefetch={false}
              className="inline-flex min-h-9 items-center rounded-full bg-light px-3 text-sm text-black md:hover:bg-black md:hover:text-white"
            >
              {name}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
