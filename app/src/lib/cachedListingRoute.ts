import { unstable_setRequestLocale } from "next-intl/server";
import { isNotFoundError } from "next/dist/client/components/not-found";
import { notFound } from "next/navigation";

import { catalogNotFound, confirmCatalogRender } from "@/lib/catalogRead";
import { getLocale } from "@/utils/helpers";
import { locales } from "@/utils/navigation";

type ListingProps = {
  params: { locale: "uk" | "ru" };
  searchParams?: unknown;
};

// eslint-disable-next-line no-unused-vars
type ListingRender<P, R> = (props: P) => R;

// A missing brand may be published later, so its stored 404 is replaced within minutes.
const renderStatic = async <T>(
  { params }: ListingProps,
  render: () => T | Promise<T>
) => {
  if (!(locales as readonly string[]).includes(params.locale)) notFound();
  unstable_setRequestLocale(getLocale(params));
  let result: T;
  try {
    result = await render();
  } catch (error) {
    if (isNotFoundError(error)) await catalogNotFound();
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
    return { ...props, searchParams: {} } as P;
  }
  const searchParams = cleanSearchParams.get(incoming) ?? {};
  cleanSearchParams.set(incoming, searchParams);
  return { ...props, searchParams } as P;
};

/** A listing page rendered for its clean URL and stored until a catalog publication. */
export const cachedListingPage =
  <P extends ListingProps, R>(page: ListingRender<P, R>) =>
  (props: P) =>
    renderStatic(props, () => page(cleanUrl(props)));

export const cachedListingMetadata =
  <P extends ListingProps, R>(generateMetadata: ListingRender<P, R>) =>
  (props: P) =>
    renderStatic(props, () => generateMetadata(cleanUrl(props)));
