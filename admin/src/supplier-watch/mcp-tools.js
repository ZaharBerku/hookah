"use strict";

const { SUPPLIER_ITEM_UID, SUPPLIER_PRICE_RULE_UID, SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID } = require("./content-types");
const { DealerSampleRefusal, sampleDealerListing } = require("./dealer-sample");
const { LinkRefusal, linkProductToSupplierItem, unlinkProductFromSupplierItem } = require("./link");
const { OwnStockRefusal, setOwnStock } = require("./own-stock");
const { PRODUCT_UID, UPDATE, canUpdateProductDocument } = require("./permissions");
const { KINDS, PriceRuleRefusal, ROUNDINGS, TARGETS } = require("./price-rules");
const { floorPrice, minMarginOf } = require("./margin");
const { listPriceRules, priceRuleStatus, setPriceRule } = require("./price-rule-store");
const { formatMcpRunReport } = require("./mcp-report");
const { runAndReport } = require("./run");
const { registerMcpTool } = require("../storefront/mcp-tool");

const RUN_TOOL = "supplier_watch_run";
const LINK_TOOL = "supplier_watch_link";
const UNLINK_TOOL = "supplier_watch_unlink";
const OWN_STOCK_TOOL = "supplier_watch_own_stock";
const PRICE_RULE_TOOL = "supplier_watch_price_rule";
const PRICE_RULES_TOOL = "supplier_watch_price_rules";
const DEALER_SAMPLE_TOOL = "supplier_watch_dealer_sample";
const READ = "plugin::content-manager.explorer.read";

const MCP_LIST_CAP = 50;

// `truncated` maps the path of each cut list to the number of entries left out.
const capLists = (result, cap = MCP_LIST_CAP) => {
  const truncated = {};
  const walk = (value, path) => {
    if (Array.isArray(value)) {
      if (value.length > cap) truncated[path] = value.length - cap;
      return value.slice(0, cap).map((entry, index) => walk(entry, `${path}.${index}`));
    }
    if (value && typeof value === "object" && !(value instanceof Date)) {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, walk(entry, path ? `${path}.${key}` : key)]));
    }
    return value;
  };
  const capped = walk(result, "");
  return { ...capped, listCap: cap, truncated };
};

const COST_KEYS = new Set(["cost", "costPrice", "costChangedAt", "marginPercent", "floorPrice"]);
const isCostEntry = (value) => value?.field === "purchasePrice";

// purchasePrice is private, so a token that may not read it gets the run result without costs.
const withoutCosts = (value) => {
  if (Array.isArray(value)) return value.filter((entry) => !isCostEntry(entry)).map(withoutCosts);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !COST_KEYS.has(key)).map(([key, entry]) => [key, withoutCosts(entry)]));
  }
  return value;
};

const allows = (context, subject) =>
  typeof context?.userAbility?.can === "function" && context.userAbility.can(UPDATE, subject) === true;

const failure = (message) => ({
  content: [{ type: "text", text: message }],
  structuredContent: { ok: false, message },
  isError: true,
});

const buildRunTool = (z, deps = {}) => ({
  name: RUN_TOOL,
  title: "Run supplier watch",
  description:
    "Crawls one supplier now: records its listed items (new, changed, gone) and, when the supplier's mode is apply, writes the price and stock changes of every product linked to it, deciding with the fresh data of all the suppliers each product is linked to, and refreshes the storefront once; a product with a price rule (supplier_watch_price_rule) gets the rule's price instead of the supplier price, and products marked as our own stock (supplier_watch_own_stock) are never changed and only counted. The deciding supplier's cost (dealer price) becomes the product's purchase price, except for brands listed in keepCostBrands of the supplier watch settings, whose purchase price is left as it is, and with minMarginPercent set in the supplier watch settings (write_supplier-watch-settings, 0 turns it off) a price below that margin over the cost, after our product discount, is raised to the lowest price that meets it (rounded up to 10 UAH, to 5 UAH under 100). The floor applies to supplier, markup and fixed prices. Sends the Telegram report and returns the run result (costs, purchase prices and margins only to a token that may read product purchase prices); every list in it holds at most 50 entries and \"truncated\" counts what was left out. mode \"report\" only reports; a run can never be raised from report to apply. watchDocumentIds limits the run to some watches (gone items are not counted then). A manual run never moves the supplier's night schedule. May take minutes on a large supplier. Needs the update permission on suppliers, and on products unless mode is \"report\".",
  auth: { policies: [{ action: UPDATE, subject: SUPPLIER_UID }] },
  resolveInputSchema: () =>
    z.object({
      supplier: z.string().min(1).describe("documentId of the supplier."),
      mode: z.enum(["report", "apply"]).optional().describe("\"report\" to only report; leave out to use the supplier's mode."),
      watchDocumentIds: z.array(z.string().min(1)).min(1).optional().describe("documentIds of the watches to run; all enabled watches when left out."),
    }),
  resolveOutputSchema: () =>
    z.looseObject({
      status: z.string(),
      mode: z.string().optional(),
      telegram: z.looseObject({ sent: z.boolean() }).optional(),
      ok: z.boolean().optional(),
      message: z.string().optional(),
    }),
  createHandler: (strapi, context) => async ({ args }) => {
    if (args.mode !== "report" && !allows(context, PRODUCT_UID)) {
      return failure('Nothing was run: applying changes needs the update permission on products. Pass mode "report" to only report.');
    }
    try {
      const { result, telegram } = await runAndReport({
        strapi,
        supplier: args.supplier,
        mode: args.mode ?? null,
        watchDocumentIds: args.watchDocumentIds ?? null,
        deps,
      });
      const shown = canReadCost(context) ? result : withoutCosts(result);
      return {
        content: [{ type: "text", text: formatMcpRunReport(shown).join("\n") }],
        structuredContent: capLists({ ...shown, telegram }),
        ...(result.status === "failed" ? { isError: true } : {}),
      };
    } catch (error) {
      return failure(`The supplier watch run failed: ${error?.message ?? error}`);
    }
  },
});

const linksSchema = (z) =>
  z.array(
    z.object({
      supplierItem: z.string().nullable(),
      itemName: z.string().nullable(),
      supplier: z.object({ documentId: z.string(), name: z.string().nullable() }).nullable(),
      supplierOption: z.string().nullable(),
    })
  );

const itemSchema = (z) =>
  z.object({ documentId: z.string(), name: z.string().nullable(), state: z.string().nullable(), supplier: z.string().nullable() });

// The link and own stock tools need the update permission on supplier items and on the product in every locale.
const guardedHandler = (strapi, context, verb, run) => async ({ args }) => {
  if (!allows(context, SUPPLIER_ITEM_UID)) {
    return failure(`Nothing was ${verb}: this needs the update permission on supplier items.`);
  }
  try {
    if (!(await canUpdateProductDocument(strapi, context?.userAbility, args.product))) {
      return failure(`Nothing was ${verb}: this token cannot update product ${args.product} in every locale.`);
    }
    return await run(args);
  } catch (error) {
    const refused = error instanceof LinkRefusal || error instanceof OwnStockRefusal;
    const message = refused ? error.message : `Nothing was ${verb}: ${error?.message ?? error}`;
    return failure(message);
  }
};

const linksText = (links) =>
  links.length === 0
    ? "It has no supplier links now."
    : `Its links now: ${links.map((link) => `${link.supplier?.name ?? "?"} ${link.supplierItem}${link.supplierOption ? ` (${link.supplierOption})` : ""}`).join("; ")}.`;

const buildLinkTool = (z) => ({
  name: LINK_TOOL,
  title: "Link product to supplier item",
  description:
    "Adds a link from a product (every locale, draft and published, nothing is published) to one supplier item, or updates the colour of that link, so the supplier watch keeps its price and stock in sync. A product may be linked to items of several suppliers; links to other items are kept. Only suppliers that are enabled and in apply mode decide, and an item ignored by a person never does: stock is 10 while any of their linked items with fresh data is in stock and 0 only when every one has fresh data and none is; the price is the RRP of the in-stock item of the supplier with the lowest priority number, or, while none is in stock, of the best-ranked item that is not gone, passed through the product's price rule if it has one (supplier_watch_price_rule). supplierOption names the supplier's colour of this variant (as that supplier writes it); leave it out for products without colours and for suppliers that list every colour as a separate item (refused there). A colour the item does not list right now is still linked, with a warning naming the colours it lists. A supplier item in state new becomes linked. To remove a link use supplier_watch_unlink. Needs the update permission on supplier items and on this product in every locale it has.",
  auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
  resolveInputSchema: () =>
    z.object({
      product: z.string().min(1).describe("documentId of the product."),
      supplierItem: z.string().min(1).describe("documentId of the supplier item."),
      supplierOption: z.string().nullable().optional().describe("The supplier's colour name of this variant."),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      message: z.string().optional(),
      product: z.string().optional(),
      rows: z.number().int().optional(),
      created: z.boolean().optional(),
      supplierItem: itemSchema(z).optional(),
      supplierOption: z.string().nullable().optional(),
      previousOption: z.string().nullable().optional(),
      links: linksSchema(z).optional(),
      warning: z
        .object({ code: z.string(), message: z.string(), knownOptions: z.array(z.string()) })
        .nullable()
        .optional(),
    }),
  createHandler: (strapi, context) =>
    guardedHandler(strapi, context, "linked", async (args) => {
      const result = await linkProductToSupplierItem(strapi, args);
      const verb = result.created ? "Linked" : "Updated the link of";
      const text = `${verb} ${result.rows} rows of product ${result.product} to supplier item ${result.supplierItem.documentId} (${result.supplierItem.state}). ${linksText(result.links)}`;
      const warning = result.warning ? ` Warning: ${result.warning.message}` : "";
      return { content: [{ type: "text", text: `${text}${warning}` }], structuredContent: result };
    }),
});

const buildUnlinkTool = (z) => ({
  name: UNLINK_TOOL,
  title: "Unlink product from supplier item",
  description:
    "Removes the link from a product to one supplier item; its links to other supplier items stay. A product without any link is no longer touched by the supplier watch. Removing a link that does not exist changes nothing and returns removed false. Needs the update permission on supplier items and on this product in every locale it has.",
  auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
  resolveInputSchema: () =>
    z.object({
      product: z.string().min(1).describe("documentId of the product."),
      supplierItem: z.string().min(1).describe("documentId of the supplier item to unlink."),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      message: z.string().optional(),
      product: z.string().optional(),
      removed: z.boolean().optional(),
      supplierItem: itemSchema(z).optional(),
      links: linksSchema(z).optional(),
    }),
  createHandler: (strapi, context) =>
    guardedHandler(strapi, context, "unlinked", async (args) => {
      const result = await unlinkProductFromSupplierItem(strapi, args);
      const text = result.removed
        ? `Unlinked product ${result.product} from supplier item ${result.supplierItem.documentId}.`
        : `Product ${result.product} was not linked to supplier item ${result.supplierItem.documentId}.`;
      return { content: [{ type: "text", text: `${text} ${linksText(result.links)}` }], structuredContent: result };
    }),
});

const ownStockText = (result) => {
  const name = result.productName ? ` (${result.productName})` : "";
  const links = result.links.length === 0 ? "" : ` Its ${result.links.length} supplier links stay${result.ownStock ? " and are ignored" : ""}.`;
  if (result.ownStock) {
    const status = result.changed ? "is now marked" : "was already marked";
    return `Product ${result.product}${name} ${status} as our own stock: the supplier watch no longer changes its price or stock, and a supplier item linked only to own stock is never offered as new.${links}`;
  }
  const status = result.changed ? "is back under supplier control from the next run" : "was not marked as our own stock";
  return `Product ${result.product}${name} ${status}.${links}`;
};

const buildOwnStockTool = (z) => ({
  name: OWN_STOCK_TOOL,
  title: "Mark product as own stock",
  description:
    "Marks a product (every locale, draft and published, nothing is published) as our own stock, which we check and update ourselves: no supplier watch run changes its price or stock, whatever its supplier links say (they stay and are ignored), it does not count toward a supplier's safety valve, and the report only counts it. ownStock false returns it to supplier control; the next run decides its price and stock again, nothing is written now. note is an optional reason kept with the mark. Read the marks with list_supplier-own-stock. Needs the update permission on supplier items and on this product in every locale it has.",
  auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
  resolveInputSchema: () =>
    z.object({
      product: z.string().min(1).describe("documentId of the product."),
      ownStock: z.boolean().describe("true to mark the product as our own stock, false to return it to supplier control."),
      note: z.string().nullable().optional().describe("Why the product is our own stock; null clears it."),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      message: z.string().optional(),
      product: z.string().optional(),
      productName: z.string().nullable().optional(),
      ownStock: z.boolean().optional(),
      changed: z.boolean().optional(),
      rows: z.number().int().optional(),
      note: z.string().nullable().optional(),
      links: linksSchema(z).optional(),
    }),
  createHandler: (strapi, context) =>
    guardedHandler(strapi, context, "changed", async (args) => {
      const result = await setOwnStock(strapi, args);
      return { content: [{ type: "text", text: ownStockText(result) }], structuredContent: result };
    }),
});

const ruleSchema = (z) =>
  z.object({
    documentId: z.string(),
    target: z.string(),
    targetDocumentId: z.string(),
    targetName: z.string().nullable(),
    kind: z.string(),
    markupPercent: z.number().nullable(),
    markupAmount: z.number().nullable(),
    fixedPrice: z.number().nullable(),
    rounding: z.string().nullable(),
    note: z.string().nullable(),
    valuesChangedAt: z.string().nullable(),
  });

const ROUNDING_WORDS = { none: "kept to kopecks", whole: "rounded to whole hryvnias", up5: "rounded up to 5 UAH", up10: "rounded up to 10 UAH" };

const describeRule = (rule) => {
  if (rule.kind === "fixed") return `fixed price ${rule.fixedPrice} UAH`;
  const parts = [];
  if (rule.markupPercent !== null) parts.push(`${rule.markupPercent}%`);
  if (rule.markupAmount !== null) parts.push(`${rule.markupAmount} UAH`);
  return `supplier price + ${parts.join(" + ")}, ${ROUNDING_WORDS[rule.rounding] ?? rule.rounding}`;
};

const priceRuleText = (result) => {
  const what = `${result.target} ${result.documentId}${result.targetName ? ` (${result.targetName})` : ""}`;
  const own = result.rule
    ? `${what} ${result.changed ? "now has" : "already had"} the price rule: ${describeRule(result.rule)}.`
    : `${what} ${result.changed ? "no longer has" : "had no"} price rule.`;
  const inherited = result.target === "product" && !result.rule
    ? result.inherited
      ? ` It inherits the ${result.inherited.target} rule of ${result.inherited.targetName ?? result.inherited.targetDocumentId}: ${describeRule(result.inherited)}.`
      : " Without a rule the watch sets the supplier price."
    : "";
  return `${own}${inherited} Nothing is written now; the next run of a linked supplier applies it, stock keeps following the supplier.`;
};

// A product rule needs what supplier_watch_own_stock needs; a brand or type rule reprices many products,
// so it needs the update permission on products instead of on one product.
const buildPriceRuleTool = (z) => ({
  name: PRICE_RULE_TOOL,
  title: "Set or clear a price rule",
  description:
    "Sets our own price for a product, a brand or a type while the supplier watch keeps syncing stock from the supplier, or clears it (rule null). kind \"markup\": supplier price × (1 + markupPercent/100) + markupAmount (either or both, percent above -100 and at most 1000, amount in UAH may be negative), then rounded: \"whole\" (default, to whole hryvnias), \"up5\" or \"up10\" (up to the next multiple), \"none\" (kopecks). kind \"fixed\": fixedPrice in UAH, the watch uses it as the target and applies the minimum margin floor when needed. The winning rule of a product: own stock (supplier_watch_own_stock, freezes price and stock) beats the product's rule, which beats its brand's, which beats its type's; with none the watch sets the supplier price as before. One rule per target; setting it again replaces its values. Nothing is written now: the next run of a linked supplier applies it, and a direct fixed price change is exempt from the safety valve. A minimum margin adjustment follows the same valve rules for every target. note is kept when left out and cleared with null. Read rules with supplier_watch_price_rules. Needs the update permission on supplier items, and on the product in every locale (product rule) or on products (brand or type rule).",
  auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
  resolveInputSchema: () =>
    z.object({
      target: z.enum(TARGETS).optional().describe('"product" (default), "brand" or "type".'),
      documentId: z.string().min(1).describe("documentId of the product, brand or type."),
      rule: z
        .object({
          kind: z.enum(KINDS),
          markupPercent: z.number().nullable().optional(),
          markupAmount: z.number().nullable().optional(),
          fixedPrice: z.number().nullable().optional(),
          rounding: z.enum(ROUNDINGS).nullable().optional(),
        })
        .nullable()
        .describe("The rule, or null to clear it."),
      note: z.string().nullable().optional().describe("Why we set this price; null clears it."),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      message: z.string().optional(),
      target: z.string().optional(),
      documentId: z.string().optional(),
      targetName: z.string().nullable().optional(),
      rule: ruleSchema(z).nullable().optional(),
      note: z.string().nullable().optional(),
      inherited: ruleSchema(z).nullable().optional(),
      effective: ruleSchema(z).nullable().optional(),
      changed: z.boolean().optional(),
    }),
  createHandler: (strapi, context) => async ({ args }) => {
    const target = args.target ?? "product";
    if (!allows(context, SUPPLIER_ITEM_UID)) return failure("Nothing was changed: this needs the update permission on supplier items.");
    try {
      if (target === "product" && !(await canUpdateProductDocument(strapi, context?.userAbility, args.documentId))) {
        return failure(`Nothing was changed: this token cannot update product ${args.documentId} in every locale.`);
      }
      const result = await setPriceRule(strapi, { target, documentId: args.documentId, rule: args.rule, note: args.note });
      return { content: [{ type: "text", text: priceRuleText(result) }], structuredContent: result };
    } catch (error) {
      if (error instanceof PriceRuleRefusal) return failure(error.message);
      return failure(`Nothing was changed: ${error?.message ?? error}`);
    }
  },
});

const PRICE_RULES_CAP = 200;

const canReadCost = (context) =>
  typeof context?.userAbility?.can === "function" && context.userAbility.can(READ, PRODUCT_UID, "purchasePrice") === true;

const hasOnlyKey = (value, key) => value && typeof value === "object" &&
  Object.keys(value).length === 1 && Object.hasOwn(value, key);

const canReadUnconditionally = async (strapi, context, subject, field) => {
  const ability = context?.userAbility;
  if (ability?.can?.(READ, subject, ...(field ? [field] : [])) !== true) return false;
  const [rule] = ability.rulesFor?.(READ, subject, field) ?? [];
  if (!rule || rule.inverted) return false;
  const { conditions } = rule;
  if (!conditions) return true;
  if (!hasOnlyKey(conditions, "$and") || !Array.isArray(conditions.$and) || conditions.$and.length !== 1) return false;
  const [clause] = conditions.$and;
  if (!hasOnlyKey(clause, "locale") || !hasOnlyKey(clause.locale, "$in") || !Array.isArray(clause.locale.$in)) return false;

  const locales = await strapi.plugin("i18n").service("locales").find();
  return locales.length > 0 && locales.every(({ code }) => clause.locale.$in.includes(code));
};

const buildDealerSampleTool = (z, deps) => ({
  name: DEALER_SAMPLE_TOOL,
  title: "Sample Kalyanchik dealer listing",
  description:
    "Read-only diagnostic that opens a fresh Kalyanchik dealer session and samples one listing page. Returns sanitized card and price markup and the current parser result. When no known cards match, returns an outline and price fragments from product containers. Requires unconditional read access to suppliers and product purchase prices.",
  auth: { policies: [{ action: READ, subject: SUPPLIER_UID }] },
  resolveInputSchema: () =>
    z.object({
      supplier: z.string().min(1).describe("documentId of the kalyanchik-opt supplier."),
      listingUrl: z.string().min(1).optional().describe("HTTPS listing URL of an enabled watch for this supplier. Defaults to the first enabled watch."),
      maxCards: z.number().int().min(1).max(5).default(3),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      message: z.string().optional(),
      loginVerified: z.boolean().optional(),
      finalUrl: z.string().nullable().optional(),
      pathMismatch: z.boolean().optional(),
      status: z.number().int().nullable().optional(),
      costsCount: z.number().int().optional(),
      pricedCount: z.number().int().optional(),
      incomplete: z.boolean().optional(),
      cards: z.array(z.object({ html: z.string(), priceBlocks: z.array(z.string()) })).optional(),
      catalogHtml: z.string().nullable().optional(),
      priceBlocks: z.array(z.string()).optional(),
      priceHints: z.object({ scripts: z.number().int(), dataAttributes: z.number().int() }).optional(),
      parseError: z.string().nullable().optional(),
      redirectError: z.string().nullable().optional(),
    }),
  createHandler: (strapi, context) => async ({ args }) => {
    try {
      if (!(await canReadUnconditionally(strapi, context, PRODUCT_UID, "purchasePrice"))) {
        return failure("Sampling dealer markup requires unconditional read access to product purchase prices.");
      }
      if (!(await canReadUnconditionally(strapi, context, SUPPLIER_UID))) {
        return failure("Sampling dealer markup requires unconditional read access to suppliers.");
      }
      const result = { ok: true, ...await sampleDealerListing(strapi, args, deps) };
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      return failure(error instanceof DealerSampleRefusal ? error.message : "The dealer sample could not be read.");
    }
  },
});

// null while the floor is off. The cost here is the product's purchase price, which every apply run sets
// from the deciding supplier's cost.
const minMarginStatus = async (strapi, documentId) => {
  const minMarginPercent = minMarginOf(await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({ select: ["minMarginPercent"] }));
  if (minMarginPercent === null) return null;
  const rows = await strapi.db.query(PRODUCT_UID).findMany({ select: ["price", "discount", "purchasePrice"], where: { documentId } });
  const costs = rows.map((row) => Number(row.purchasePrice)).filter((cost) => cost > 0);
  const cost = costs.length === 0 ? null : Math.max(...costs);
  const discount = Math.max(0, ...rows.map((row) => Number(row.discount) || 0));
  const price = rows.length === 0 ? null : Number(rows[0].price);
  return { minMarginPercent, cost, discount, price, floorPrice: floorPrice({ cost, discount, minMargin: minMarginPercent }) };
};

const minMarginText = (floor) => {
  if (floor.cost === null) return `The minimum margin floor (${floor.minMarginPercent}%) is on, but the product has no purchase price yet, so it does not apply.`;
  const discount = floor.discount ? `, our discount ${floor.discount}%` : "";
  const adjustment = floor.floorPrice === null
    ? "No supported price meets the margin."
    : `It raises supplier, markup and fixed prices that miss the margin to ${floor.floorPrice} UAH.`;
  return `The watch targets at least a ${floor.minMarginPercent}% margin (cost ${floor.cost} UAH${discount}). ${adjustment} Its price now: ${floor.price ?? "?"} UAH.`;
};

const buildPriceRulesTool = (z) => ({
  name: PRICE_RULES_TOOL,
  title: "List price rules",
  description:
    "Lists the price rules the supplier watch applies (see supplier_watch_price_rule), by target and name, at most 200 (\"truncated\" counts the rest): all of them, those of one target kind, or those of the given documentIds. With product, also returns that product's own rule, the brand or type rule it inherits and the rule that wins (own stock, which beats every rule, is read with list_supplier-own-stock). Tokens that may read purchase prices see the minimum margin (minMarginPercent in the supplier watch settings) and the rounded price the watch uses when supplier, markup and fixed prices miss it. Changes nothing.",
  auth: { policies: [{ action: READ, subject: SUPPLIER_PRICE_RULE_UID }] },
  resolveInputSchema: () =>
    z.object({
      target: z.enum(TARGETS).optional().describe("Only rules of this target kind."),
      documentIds: z.array(z.string().min(1)).min(1).optional().describe("Only the rules of these products, brands or types."),
      product: z.string().min(1).optional().describe("documentId of a product whose winning rule to resolve."),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      message: z.string().optional(),
      rules: z.array(ruleSchema(z)).optional(),
      truncated: z.number().int().optional(),
      product: z
        .object({
          documentId: z.string(),
          targetName: z.string().nullable(),
          rule: ruleSchema(z).nullable(),
          inherited: ruleSchema(z).nullable(),
          effective: ruleSchema(z).nullable(),
          minMargin: z
            .object({ minMarginPercent: z.number(), cost: z.number().nullable(), discount: z.number(), price: z.number().nullable(), floorPrice: z.number().nullable() })
            .nullable()
            .optional(),
        })
        .optional(),
    }),
  createHandler: (strapi, context) => async ({ args }) => {
    try {
      const rules = await listPriceRules(strapi, { target: args.target, documentIds: args.documentIds });
      const result = { ok: true, rules: rules.slice(0, PRICE_RULES_CAP), truncated: Math.max(rules.length - PRICE_RULES_CAP, 0) };
      const lines = [`${rules.length} price rules${args.target ? ` of ${args.target}s` : ""}.`];
      for (const rule of result.rules) lines.push(`${rule.target} ${rule.targetDocumentId} (${rule.targetName ?? "?"}): ${describeRule(rule)}`);
      if (args.product) {
        const status = await priceRuleStatus(strapi, { target: "product", documentId: args.product });
        result.product = { documentId: status.documentId, targetName: status.targetName, rule: status.rule, inherited: status.inherited, effective: status.effective };
        const effective = status.effective ? `${status.effective.target} rule, ${describeRule(status.effective)}` : "no rule, the supplier price";
        lines.push(`Product ${args.product}${status.targetName ? ` (${status.targetName})` : ""} is priced by: ${effective}.`);
        if (canReadCost(context)) {
          const floor = await minMarginStatus(strapi, args.product);
          result.product.minMargin = floor;
          if (floor) lines.push(minMarginText(floor));
        }
      }
      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: result };
    } catch (error) {
      if (error instanceof PriceRuleRefusal) return failure(error.message);
      return failure(`The price rules were not read: ${error?.message ?? error}`);
    }
  },
});

const isItemCostField = (field) => field === "costPrice" || field === "costChangedAt";

const hasItemCostFilter = (filter) =>
  filter && typeof filter === "object" &&
  Object.entries(filter).some(([field, value]) => isItemCostField(field) || hasItemCostFilter(value));

const hasItemCostSort = (sort) => [sort].flat().some((entry) =>
  typeof entry === "string"
    ? entry.split(",").some((clause) => isItemCostField(clause.split(":")[0].trim()))
    : hasItemCostFilter(entry)
);

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !(value instanceof Date);

// Finds and removes one internal field by its name in camel or snake case, as a key, a sort clause or a path.
const internalField = (name) => {
  const spelling = name.replace(/(?<=[a-z])(?=[A-Z])/g, "_?");
  const atStart = new RegExp(`^${spelling}(?![a-z0-9])`, "i");
  const anywhere = new RegExp(spelling, "i");
  const names = (field) => atStart.test(String(field).trim());
  const inKeys = (value) => {
    if (Array.isArray(value)) return value.some(inKeys);
    return isPlainObject(value) && Object.entries(value).some(([key, entry]) => names(key) || inKeys(entry));
  };
  const inSort = (sort) => [sort].flat(Infinity).some((entry) =>
    typeof entry === "string" ? entry.split(",").some((clause) => names(clause.split(":")[0])) : inKeys(entry)
  );
  const without = (value) => {
    if (Array.isArray(value)) return value.map(without);
    if (!isPlainObject(value)) return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !names(key)).map(([key, entry]) => [key, without(entry)]));
  };
  return { inKeys, inSort, without, inText: (value) => anywhere.test(JSON.stringify(value ?? null)) };
};

const ITEM_TOOLS = ["list_supplier-item", "get_supplier-item", "create_supplier-item", "update_supplier-item", "delete_supplier-item"];
const SUPPLIER_TOOLS = ["list_supplier", "get_supplier", "create_supplier", "update_supplier", "delete_supplier"];
const INTERNAL_FIELDS = new Map([
  ...ITEM_TOOLS.map((tool) => [tool, { field: internalField("dealerEvidence"), subject: "Supplier items", result: "supplier item", costs: true }]),
  ...SUPPLIER_TOOLS.map((tool) => [tool, { field: internalField("dealerFullRunId"), subject: "Suppliers", result: "supplier", costs: false }]),
]);

// The dealer evidence of an item and the full-run ID of a supplier are internal for every role, the costs of an
// item only for tokens without cost access.
const restrictSupplierItemMcpCosts = (strapi) => {
  const mcp = strapi.ai?.mcp;
  if (!mcp?.isEnabled()) return;
  const register = mcp.registerTool.bind(mcp);
  mcp.registerTool = (tool) => {
    const internal = INTERNAL_FIELDS.get(tool.name);
    if (!internal) return register(tool);
    const { field, subject, result: shownAs } = internal;
    return register({
      ...tool,
      createHandler(instance, context) {
        const handle = tool.createHandler(instance, context);
        const costs = !internal.costs || canReadCost(context);
        return async (request) => {
          const { filters, sort, data } = request.args ?? {};
          if (field.inKeys(filters) || field.inSort(sort) || field.inKeys(data)) {
            return failure(`${subject} cannot be filtered, sorted or written by internal fields.`);
          }
          if (!costs && (hasItemCostFilter(filters) || hasItemCostSort(sort))) {
            return failure("Filtering or sorting by supplier item costs requires read access to product purchase prices.");
          }
          const result = await handle(request);
          const inText = field.inText(result?.content);
          if (!result?.structuredContent) return inText ? failure(`The ${shownAs} result could not be shown.`) : result;
          if (costs && !inText && !field.inKeys(result.structuredContent)) return result;
          const shown = field.without(result.structuredContent);
          const body = costs ? shown : withoutCosts(shown);
          return { ...result, structuredContent: body, content: [{ type: "text", text: JSON.stringify(body) }] };
        };
      },
    });
  };
};

const registerSupplierWatchMcpTools = (strapi, { zod, deps } = {}) => [
  registerMcpTool(strapi, RUN_TOOL, (z) => buildRunTool(z, deps), zod),
  registerMcpTool(strapi, LINK_TOOL, buildLinkTool, zod),
  registerMcpTool(strapi, UNLINK_TOOL, buildUnlinkTool, zod),
  registerMcpTool(strapi, OWN_STOCK_TOOL, buildOwnStockTool, zod),
  registerMcpTool(strapi, PRICE_RULE_TOOL, buildPriceRuleTool, zod),
  registerMcpTool(strapi, PRICE_RULES_TOOL, buildPriceRulesTool, zod),
  registerMcpTool(strapi, DEALER_SAMPLE_TOOL, (z) => buildDealerSampleTool(z, deps?.dealerSample), zod),
];

module.exports = {
  LINK_TOOL,
  MCP_LIST_CAP,
  OWN_STOCK_TOOL,
  PRICE_RULES_TOOL,
  PRICE_RULE_TOOL,
  RUN_TOOL,
  UNLINK_TOOL,
  buildLinkTool,
  buildOwnStockTool,
  buildPriceRuleTool,
  buildPriceRulesTool,
  buildRunTool,
  buildUnlinkTool,
  capLists,
  registerSupplierWatchMcpTools,
  restrictSupplierItemMcpCosts,
  withoutCosts,
};
