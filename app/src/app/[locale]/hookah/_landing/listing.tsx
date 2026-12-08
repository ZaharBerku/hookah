import {
  type CatalogLandingPageProps,
  catalogLandingMetadata,
  catalogLandingPage
} from "@/lib/catalogLanding";

export type HookahLandingPageProps = CatalogLandingPageProps;

export const hookahLandingPage = (
  slug: string,
  props: HookahLandingPageProps
) => catalogLandingPage("hookah", slug, props);

export const hookahLandingMetadata = (
  slug: string,
  props: HookahLandingPageProps
) => catalogLandingMetadata("hookah", slug, props);
