import {
  type SubtypePageProps,
  subtypeListingMetadata,
  subtypeListingPage
} from "../_subtype/listing";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const SUBTYPE = "pid-ushchilnyuvach";

export default function SubtypeListing(props: SubtypePageProps) {
  return subtypeListingPage(SUBTYPE, props);
}

export const generateMetadata = (props: SubtypePageProps) =>
  subtypeListingMetadata(SUBTYPE, props);
