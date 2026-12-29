import { catalogLandingRoute } from "@/lib/catalogLanding";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const route = catalogLandingRoute("pod", "chernivtsi");

export default route.Page;
export const generateMetadata = route.generateMetadata;
