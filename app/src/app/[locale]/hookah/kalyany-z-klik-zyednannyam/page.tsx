import {
  type HookahLandingPageProps,
  hookahLandingMetadata,
  hookahLandingPage
} from "../_landing/listing";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const SLUG = "kalyany-z-klik-zyednannyam";

export default function HookahLanding(props: HookahLandingPageProps) {
  return hookahLandingPage(SLUG, props);
}

export const generateMetadata = (props: HookahLandingPageProps) =>
  hookahLandingMetadata(SLUG, props);
