export const ordersPaused = () =>
  ["1", "true"].includes(process.env.ORDERS_PAUSED?.trim().toLowerCase() ?? "");
