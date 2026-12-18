import { renderStore } from "@/lib/nextStore";

export const DEGRADED_RENDER_SECONDS = 60;

export function markDegradedRender(seconds = DEGRADED_RENDER_SECONDS) {
  try {
    const store = renderStore();
    if (!store) return;
    const current = store.revalidate;
    if (
      current === undefined ||
      current === false ||
      (typeof current === "number" && current > seconds)
    )
      store.revalidate = seconds;
  } catch {
    return;
  }
}
