import { catalogLandingRoute } from "@/lib/catalogLanding";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const route = catalogLandingRoute("swipe", "zhytomyr");

export default route.Page;
export const generateMetadata = route.generateMetadata;
