module.exports = ({ env }) => ({
  pricingLayout: env("ORDER_REPORT_PRICING_LAYOUT", ""),
  sheetId: env("ORDER_REPORT_SHEET_ID", ""),
  clientEmail: env("ORDER_REPORT_CLIENT_EMAIL", ""),
  privateKey: env("ORDER_REPORT_PRIVATE_KEY", ""),
  timeoutMs: env.int("ORDER_REPORT_TIMEOUT_MS", 10 * 1000),
  reconcileHour: env.int("ORDER_REPORT_RECONCILE_HOUR", 4),
  reconcileDays: env.int("ORDER_REPORT_RECONCILE_DAYS", 7),
  packingFee: env.int("ORDER_REPORT_PACKING_FEE", 20),
});
