export const POD_TYPES = ["pod-systemy", "kartrydzhi"] as const;

export type PodType = (typeof POD_TYPES)[number];
