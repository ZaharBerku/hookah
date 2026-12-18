import { unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";

import { catalogNotFound, confirmCatalogRender } from "@/lib/catalogRead";
import { isNotFound } from "@/lib/nextStore";
import { getLocale } from "@/utils/helpers";
import { locales } from "@/utils/navigation";

type ListingProps = {
  params: Promise<{ locale: "uk" | "ru" }>;
  searchParams?: Promise<unknown>;
};

// eslint-disable-next-line no-unused-vars
type ListingRender<P, R> = (props: P) => R;

// A missing brand may be published later, so its stored 404 is replaced within minutes.
const renderStatic = async <T>(
  props: ListingProps,
  render: () => T | Promise<T>
) => {
  const params = await props.params;
  if (!(locales as readonly string[]).includes(params.locale)) notFound();
  unstable_setRequestLocale(getLocale(params));
  let result: T;
  try {
    result = await render();
  } catch (error) {
    if (isNotFound(error)) await catalogNotFound();
    throw error;
  }
  await confirmCatalogRender();
  return result;
};

// Page and metadata share one request's read budget, which is keyed by the searchParams object.
const cleanSearchParams = new WeakMap<object, object>();

const cleanUrl = <P extends ListingProps>(props: P) => {
  const incoming = props.searchParams;
  if (typeof incoming !== "object" || incoming === null) {
    return { ...props, searchParams: Promise.resolve({}) } as P;
  }
  const searchParams = cleanSearchParams.get(incoming) ?? {};
  cleanSearchParams.set(incoming, searchParams);
  return { ...props, searchParams: Promise.resolve(searchParams) } as P;
};

export const cachedListingPage =
  <P extends ListingProps, R>(page: ListingRender<P, R>) =>
  (props: P) =>
    renderStatic(props, () => page(cleanUrl(props)));

export const cachedListingMetadata =
  <P extends ListingProps, R>(generateMetadata: ListingRender<P, R>) =>
  (props: P) =>
    renderStatic(props, () => generateMetadata(cleanUrl(props)));
