import {
  subtypeBrandMetadata,
  subtypeBrandPage
} from "../../_subtype/brandListing";
import type { SubtypePageProps } from "../../_subtype/listing";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const SUBTYPE = "z-oholodzhuvachem";

export default function SubtypeBrand(props: SubtypePageProps) {
  return subtypeBrandPage(SUBTYPE, props);
}

export const generateMetadata = (props: SubtypePageProps) =>
  subtypeBrandMetadata(SUBTYPE, props);
