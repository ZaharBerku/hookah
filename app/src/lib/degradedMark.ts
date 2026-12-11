const DEGRADED = Symbol.for("hookah.degraded");

export const markDegraded = <T extends object>(
  value: T,
  degraded = true
): T => {
  if (degraded) Object.defineProperty(value, DEGRADED, { value: true });
  return value;
};

export const isDegraded = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  (value as Record<symbol, unknown>)[DEGRADED] === true;
