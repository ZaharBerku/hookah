import {
  type LandingPageProps,
  landingListingMetadata,
  landingListingPage
} from "../_landing/listing";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const SLUG = "z-perkolyatorom";

export default function LandingListing(props: LandingPageProps) {
  return landingListingPage(SLUG, props);
}

export const generateMetadata = (props: LandingPageProps) =>
  landingListingMetadata(SLUG, props);
