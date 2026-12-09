import Page, {
  generateMetadata as pageMetadata
} from "@/app/[locale]/accessory/[type]/pid-ushchilnyuvach/[brand]/page";
import {
  cachedListingMetadata,
  cachedListingPage
} from "@/lib/cachedListingRoute";

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

export default cachedListingPage(Page);
export const generateMetadata = cachedListingMetadata(pageMetadata);
