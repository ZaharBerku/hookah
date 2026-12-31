import type { GuideId } from "./ids";
import type { GuideMount } from "./mount";

export type { GuideMount } from "./mount";

export const GUIDE_RUNTIMES: Record<
  GuideId,
  () => Promise<{ mount: GuideMount }>
> = {
  water: () => import("./water/runtime"),
  purge: () => import("./purge/runtime"),
  heat: () => import("./heat/runtime"),
  assembly: () => import("./assembly/runtime"),
  draw: () => import("./draw/runtime"),
  bong: () => import("./bong/runtime")
};
