# 🚀 Getting started with Strapi

Strapi comes with a full featured [Command Line Interface](https://docs.strapi.io/dev-docs/cli) (CLI) which lets you scaffold and manage your project in seconds.

### `develop`

Start your Strapi application with autoReload enabled. [Learn more](https://docs.strapi.io/dev-docs/cli#strapi-develop)

```
npm run develop
# or
yarn develop
```

### `start`

Start your Strapi application with autoReload disabled. [Learn more](https://docs.strapi.io/dev-docs/cli#strapi-start)

```
npm run start
# or
yarn start
```

### `build`

Build your admin panel. [Learn more](https://docs.strapi.io/dev-docs/cli#strapi-build)

```
npm run build
# or
yarn build
```

## ⚙️ Deployment

For customer accounts and guest orders, follow the [operator guide](CUSTOMER_ACCOUNT.md).
It covers server settings, staged enrollment, staff permissions, packing and recovery.

Strapi gives you many possible deployment options for your project including [Strapi Cloud](https://cloud.strapi.io). Browse the [deployment section of the documentation](https://docs.strapi.io/dev-docs/deployment) to find the best solution for your use case.

## 📚 Learn more

- [Resource center](https://strapi.io/resource-center) - Strapi resource center.
- [Strapi documentation](https://docs.strapi.io) - Official Strapi documentation.
- [Strapi tutorials](https://strapi.io/tutorials) - List of tutorials made by the core team and the community.
- [Strapi blog](https://strapi.io/blog) - Official Strapi blog containing articles made by the Strapi team and the community.
- [Changelog](https://strapi.io/changelog) - Find out about the Strapi product updates, new features and general improvements.

Feel free to check out the [Strapi GitHub repository](https://github.com/strapi/strapi). Your feedback and contributions are welcome!

## ✨ Community

- [Discord](https://discord.strapi.io) - Come chat with the Strapi community including the core team.
- [Forum](https://forum.strapi.io/) - Place to discuss, ask questions and find answers, show your Strapi project and get feedback or just talk with other Community members.
- [Awesome Strapi](https://github.com/strapi/awesome-strapi) - A curated list of awesome things related to Strapi.

---

<sub>🤫 Psst! [Strapi is hiring](https://strapi.io/careers).</sub>

## Supplier watch

Strapi keeps the catalog in line with supplier sites (Kalyanchik and Storm Hookah). For every supplier it walks the
listing pages of its watches, records each supplier product as a `supplier-item`, and for products linked to
items writes the price (RRP) and stock (in stock at any linked supplier → 10 when ours is 0, out of stock or
gone at every linked supplier → 0; colour variants follow each supplier's colours in stock). One product may
be linked to items of several suppliers. New supplier products wait as items in state `new` for the catalog
agent; nothing is published automatically. A product without any link is never touched, and neither is
a product marked as our own stock (see below). Code lives in `src/supplier-watch/`.

### Content types

All six are private (no content API, no GraphQL), unlocalised, without draft and publish; edit them in the
admin or through MCP (`list_supplier`, `update_supplier-item`, `list_supplier-link`, ...).

- `supplier`: site, `adapter`, `enabled` (off by default), `mode` (`report` by default or `apply`),
  `intervalDays` (7), `runHour` (3, the Kyiv hour 0–23 its scheduled runs start in), `requestDelayMs`
  (1000), `maxChangeShare` (0.3), `minChangeFloor` (5), `priority` (100; the lower number wins the price of
  a product linked to several suppliers, ties go to the older supplier), the last run of any kind: `lastRunAt`,
  `lastRunStatus` (`running`, `ok`, `partial`, `failed`, `blocked`, `skipped`), `lastRunSummary`, the last
  full run in the supplier's own mode, manual or scheduled: `lastFullRunAt`, `lastFullRunStatus`, and the
  last full run the scheduler started, which the schedule follows: `lastScheduledRunAt`,
  `lastScheduledRunStatus`. Only the watch writes run history. A duplicate starts without it.
  To make a supplier due on its next night, reload the form and clear `lastScheduledRunAt`. The role
  must be able to read both `lastRunAt` and `lastRunStatus`. A stale or restricted form leaves the
  schedule intact. The Content Manager API also accepts an update with just `lastScheduledRunAt`
  set to null. MCP rejects null.
- `supplier-watch`: one listing URL (a category or a brand inside it) with brand filters, `requireInStock`,
  `trackNew`, and the category, type and subtype new products belong to. `lastListedCount` is the size of
  the listing on the last successful run; `shrinkCount` and `shrinkStreak` track a listing that shrank
  (see below).
- `supplier-item`: one supplier product. `state` is `new`, `linked`, `drafted`, `ignored` or `gone`
  (gone after two complete runs without it). `ignoredBy` says who ignored it: `rule` (the crawl, from the
  watch and settings rules, re-checked every run) or `person` (kept until a person changes it). Setting
  `state: ignored` in the admin or through MCP makes it `person`; to keep a rule-ignored item ignored
  after its rule changes, set `ignoredBy` to `person`. A linked item ignored by a person stays ignored (a
  rule's ignore gives way to the link), and its links no longer decide our products' price and stock (see
  the apply rules below). The crawl reads `state`, `ignoredBy` and `stateBeforeGone` of an item again right
  before it writes the item, so a person's change made during a run is kept. `lastSeenAt` is the last run that listed the item,
  `lastPageAt` the last run that read its product page.
- `supplier-watch-settings` (single type): `telegramChatId`, `telegramThreadId`, `bannedBrands`,
  `bannedCategoryUrls`, `inStockOnlyBrands`. `telegramThreadId` (optional) sends the report to that forum topic
  of the chat instead of General. `reviewsThreadId` (optional) is the forum topic new buyer reviews are posted
  to by the same bot. Set it with `/reviews` or leave it empty for General. The hidden
  `telegramUpdateOffset` stays for rollback. The poller now keeps its position in `bot_cursors`.
- `supplier-link`: one link of our product to one supplier item: `product` (the product's `documentId`, so
  one link covers both locales, draft and published), `supplierItem` and `supplierOption` (that supplier's
  colour name of the variant). A product has at most one link per supplier item (the private `linkKey`
  carries a unique index) and any number of links to items of other suppliers. Link and unlink with the
  MCP tools `supplier_watch_link` and `supplier_watch_unlink`: both need the update permission on supplier
  items and on the product in every locale it has, never publish the product or change any field of it
  but the legacy link copy (see below), and leave its other links alone. `supplier_watch_link` adds a link or changes its colour, moves an item in state `new`
  to `linked`, and still links a colour the item does not list right now (it may be sold out) but returns a
  warning with the colours the item lists. A linked supplier item cannot be deleted; the links of a deleted
  product go with its last row. Creating, editing or deleting a link any other way (the admin, MCP
  `create_supplier-link`/`update_supplier-link`) also needs the update permission on its product in every
  locale; code outside a request is not limited. A supplier whose adapter has no colour options
  (`hasOptions: false`, each colour is a separate item, as at Storm Hookah) takes no `supplierOption`: the
  link is refused, and a colour stored on such a link anyway is ignored.
- `supplier-own-stock`: one product we keep in our own warehouse and check ourselves: `product` (its
  `documentId`, so the mark covers both locales, draft and published; unique), `productName` (filled from
  the product, Ukrainian and published first, and recomputed from the remaining rows whenever the product
  is saved, published, unpublished, its draft discarded or a locale deleted; read-only and
  the title in the admin list) and an optional `note`. See «Our own stock» below for what it does.
- `supplier-price-rule`: our own price for one product, brand or type: `target` (`product`, `brand` or
  `type`), `targetDocumentId` (unique together with `target`), `targetName` (filled from the target,
  Ukrainian and published first, and kept up to date when it is renamed; read-only, the title in the admin
  list), `kind` (`markup` or `fixed`), `markupPercent`, `markupAmount`, `fixedPrice` (all kept to two
  decimals; the amount and the fixed price at most 1 000 000), `rounding` (`whole` by default, `up5`,
  `up10`, `none`), an optional `note` and `valuesChangedAt` (read-only, set when `kind`, a value or
  `rounding` changes or the rule moves to another target; a rename or a note edit leaves it). See «Price
  rules» below.
- `product.supplierItem` and `product.supplierOption` are the links of the previous release: private,
  read-only in the admin and ignored by the watch. Every link change copies the product's best-ranked link
  (lowest supplier `priority`, then the older supplier, then the older item) into them on every row, and
  empties them when the product has no link left, so a rollback finds one sane link per product. Drop them
  in the release after the one that adds `supplier-link`, once no rollback past it is planned.

### Our own stock

Products we added ourselves and keep in our own warehouse are marked as our own stock: we check and
update their price and stock by hand, so no supplier decides them.

- Mark or unmark a product on its edit screen in the admin (side panel «Постачальники», checkbox «Наш
  склад, контролюємо самі»), through MCP `supplier_watch_own_stock({ product, ownStock, note? })`, or by
  creating or deleting its `supplier-own-stock` entry (admin, MCP `create_supplier-own-stock`). Every way
  needs the update permission on the product in every locale it has; the MCP tool and the side panel also
  need the update permission on supplier items, like `supplier_watch_link`. `note` is kept when left
  out and cleared with `null`. All marks are listed under «Own stock product» in the admin and with MCP
  `list_supplier-own-stock`; the mark goes with the product's last row.
- No run changes the price or stock of a marked product, whatever its links say. Its links stay (so
  unmarking needs no relinking) but are ignored: the product is not in any work list, does not count
  toward the safety valve's linked products, and is never named under the product changes or MCP
  warnings. Marking or unmarking locks the product's rows (in the order the order code locks them) until the
  mark is committed, and a run writes a product only under the same locks after checking the mark again,
  so a product marked while a run is planning or writing is left alone.
- A supplier item linked only to products of our own stock is `linked` like any linked item, so it is
  never offered as `new`. Crawl errors still list failed pages for these items. An unlinked supplier item
  of a model we keep as our own stock stays `new` until the catalog agent links it to the marked product.
- The run result has `apply.ownStockProducts` and `lastRunSummary` has `ownStockProducts`. The MCP report
  and `/status` show the count.
- Unmarking writes nothing at once; the next run of a linked supplier decides the product's price and
  stock again, within the safety valve.

### Price rules

A price rule sets our own price on a supplier-linked product while its stock keeps following the supplier.

- `markup`: the supplier price × (1 + `markupPercent`/100) + `markupAmount` (either or both; the percent is
  above -100 and at most 1000, the amount in UAH may be negative), then rounded: `whole` (half up, the
  default), `up5`/`up10` (up to the next multiple of 5 or 10 UAH) or `none` (kopecks). The supplier price is
  the one the watch would set without a rule (best-ranked in-stock supplier, held while a better-ranked link
  is stale, `price-missing` when it has none). A rule that leaves no positive price, or one too large for
  the price column, keeps the price and warns `price-rule-invalid`.
- `fixed`: `fixedPrice` in UAH sets the target independently of the supplier price. The next run applies
  that target or the minimum margin floor if the target is too low.
- The winning rule of a product: our own stock (freezes price and stock, see above) beats the product's
  rule, which beats its brand's rule, which beats its type's rule. Brand and type come from the product's
  best row (Ukrainian and published first). A product without any rule gets the supplier price as before.
- Set or clear a product rule on its edit screen (side panel «Ціна»), through MCP
  `supplier_watch_price_rule({ target?, documentId, rule, note? })` (`rule: null` clears it), or in the
  admin list «Supplier price rule» (also for brands and types, bulk delete works there). Every way needs, for
  a product rule, the update permission on the product in every locale it has, and for a brand or type rule
  the update permission on products; the MCP tool and the side panel also need the update permission on
  supplier items, like `supplier_watch_own_stock`. MCP `supplier_watch_price_rules` lists the rules and, for
  a product, the rule that wins. A rule goes with its target's last row.
- Setting, changing or clearing a rule writes nothing at once; the next run of a linked supplier applies
  it. Writing a product rule locks the product's rows, and a run writes a product only after checking under
  those locks that its winning rule (its target and values) is the one it planned with; if it changed, the
  product is re-read and retried once with the new rule. A brand or type rule does not lock the products
  under it, so an edit committed between that check and the run's commit can be written by the old rule
  once; the next run corrects it.
- Safety valve: applying the `fixed` target directly is exempt. A `markup`
  change is exempt when all of these hold:
  the supplier's last full run (`lastFullRunAt`) ended `ok`; the rule's `valuesChangedAt` is after it; the
  supplier price comes from an item of the supplier being run; and that item has not changed since that
  full run (its `lastChange.at` is not later). So adding a brand rule over many products does not block the
  night run, while a supplier price read later by a targeted or report run, one read in this run, one held
  back by a blocked run, or one taken from another supplier still counts. The run result has
  `apply.valveExemptProducts` and `changedProducts` count visible changes in the final change list, including
  any changes recomputed during a retry.
- The MCP report counts products with price rules and lists their price changes under «Змінено ціни за
  правилами» with the supplier price and the rule.
  `lastRunSummary` has `ruleProducts`, `rulePriceChanges` and `valveExemptProducts`, and `/status` shows the
  count. Each such change in the run result has `reason: "price-rule"`, `supplierPrice` and `priceRule`.
- To move an own stock product with a hand-set price to a rule, set a `fixed` rule with that price first,
  then unmark own stock. The next run applies the rule with the margin floor and syncs the stock again.

### Minimum margin

- The deciding supplier's cost becomes `purchasePrice` on all product rows
  (`field: "purchasePrice"`, `reason: "supplier-cost"`). For Storm and Kalyanchik wholesale the run can
  use only dealer prices confirmed during that crawl, including unchanged dealer prices. If the crawl
  cannot confirm the cost, or a higher-ranked stale supplier holds back the cost update, the floor uses
  the product's existing `purchasePrice`. A fixed rule can use the deciding in-stock supplier's cost even
  when that supplier shows no retail price. Our own stock is never touched.
- Storm and Kalyanchik dealer prices are stored as supplier observations in report and apply modes.
  Standard MCP supplier-item responses include `costPrice` and `costChangedAt` only for tokens allowed to
  read product `purchasePrice`, including delete responses. The same permission is required to filter
  or sort supplier items by either cost field and to see costs in `supplier_watch_run`. Supplier-item
  create and update permissions govern writes to those fields.
- `minMarginPercent` in the supplier watch settings (above 0 and below 100; empty or 0 turns it off; set it
  in the admin or with MCP `write_supplier-watch-settings({ data: { minMarginPercent: 20 } })`). Margin is
  `(sold − cost) / sold`, sold being the price after the product `discount`, floored like the order report.
  When the supplier, `markup` or `fixed` price is below the margin, the watch sets the lowest price that meets it,
  rounded up to 10 UAH (5 UAH when the sold price it needs is under 100): `reason: "min-margin"` with
  `targetPrice`, `cost`, `minMarginPercent` and `marginPercent`. The watch updates the product price and
  keeps the saved rule. A target that already meets the percentage can be used as is, even below the
  rounded adjustment price. If no supported price can meet the margin, the watch keeps the current
  price and reports `min-margin-unreachable`.
- The same margin calculation applies when the cost equals or exceeds the supplier's retail price.
- Safety valve: purchase price writes are exempt. Every floor raise, including one for a fixed rule, is exempt when
  `minMarginChangedAt` (stamped on every change of the setting) or its rule's `valuesChangedAt` is after the
  supplier's last `ok` full run and the source belongs to that supplier and has settled since that run.
  A fixed target depends on the cost timestamp (`costChangedAt`). Other targets use the later of the
  supplier price and cost timestamps. Price drops after turning the floor off or
  lowering it also count when they use `price-changed` or `price-rule` for a supplier price or markup rule.
  In those cases raise the supplier's `maxChangeShare` for one run.
- Set `STORM_DEALER_EMAIL` and `STORM_DEALER_PASSWORD` for Storm or `KALYANCHIK_DEALER_LOGIN` (email) and
  `KALYANCHIK_DEALER_PASSWORD` for Kalyanchik wholesale. Let one full run for the supplier store the dealer
  costs, check a few `costPrice` and `purchasePrice` values, then set `minMarginPercent`.
- A supplier site that blocks the server's network is requested through the relay in `supplier-relay/`, a Vercel
  function pinned to `iad1`. On the server set `SUPPLIER_RELAY_URL` (the function address), `SUPPLIER_RELAY_SECRET` and
  `SUPPLIER_RELAY_HOSTS` (comma-separated domains, subdomains included). On the relay project set `RELAY_SECRET` to the
  same value and `RELAY_HOSTS`. Hosts outside the list are requested directly, and without these variables nothing
  goes through the relay.
- The Telegram report shows every margin raise and purchase price update in the main change list.
  In the MCP run result, purchase price changes come after the other changes. Costs and margins require
  read access to purchase prices.
  `lastRunSummary` has `minMarginPriceChanges` and `purchasePriceChanges`. MCP `supplier_watch_price_rules`
  with `product` shows the floor to a token that may read purchase prices.

### Runs, modes and safety

- Scheduled runs happen only at night: a supplier is due when the current hour in Kyiv (`Europe/Kyiv`, so
  summer and winter time follow the clock on the wall) equals its `runHour` and its last scheduled run
  (`lastScheduledRunAt`) started at least `intervalDays` minus 3 hours ago, unless a run is in progress.
  The 3 hours of slack keep a weekly run on the same night even when last week's run started late in the
  hour or the clocks moved in between. The scheduler checks every 5 minutes (at most every 15) and runs
  due suppliers one at a time, least recently run first; a supplier whose turn comes after its hour has
  ended, for example because a long run of another supplier filled the hour, waits for its next night. When clocks go forward the 03:00 hour does not exist, so a
  supplier with `runHour: 3` skips that night; when they go back the hour repeats, and a supplier still
  runs once (two scheduled runs are always at least 2 hours apart).
- Manual runs never move the night schedule: MCP `supplier_watch_run` and the Telegram `/check` command
  update `lastRunAt` (and `lastFullRunAt` for a full run in the supplier's own mode) but not
  `lastScheduledRunAt`. MCP `supplier_watch_run` runs one supplier now (`mode: "report"` lowers an
  `apply` supplier to a report; a run can never raise `report` to `apply`). A manual run in progress
  during the night hour only delays the scheduled run until the manual one ends.
- Only the HTTP server starts the watch, once it is listening. A console or data transfer leaves
  running suppliers alone.
- A supplier in `apply` mode writes product prices and stock, so creating one, switching one to `apply`
  or editing one (including `enabled`) through the admin or MCP needs the update permission on products.
  Code outside a request (the watch itself, scripts) is not limited. MCP `supplier_watch_run` needs the
  update permission on products unless `mode` is `"report"`.
- `report` mode crawls and reports what would change, writing no product. `apply` mode writes price and
  stock to every row of the product (both locales, draft and published) under the order code's row locks,
  never publishes or unpublishes, and refreshes the storefront once when something was written. A product
  whose price or stock moved during the run, or whose rows were locked by an order for 5 seconds, is
  re-read and retried once after the others; if it is still busy it waits for the next run.
- Every change in the result has a status: `planned` (report mode or blocked), `applied`, `skipped` (see
  its warning) or `not-applied` (the apply step failed before reaching it). The Telegram report shows
  applied changes in the main list and puts unwritten ones under «Не змінено». In report mode, or when
  the safety valve blocks every write, the header labels the list as unapplied. The report also shows
  apply and storefront refresh failures. The storefront can show old values until refreshed.
- A run of one supplier evaluates every product with at least one link to that supplier, with all its
  links to suppliers that are `enabled` and in `apply` mode, plus its own. A link to another supplier that
  is disabled or in `report` mode is left out as if it did not exist: it gives no stock, no price and no
  `other-supplier-stale` warning, so a new supplier can be tried in `report` mode without touching the
  catalogue. The MCP report lists such a supplier once under «Не враховано» when it has details to show.
  A link to an item ignored by a person (`state: ignored` not by a rule, or `gone` with
  `stateBeforeGone: ignored`) is left out the same way (code `item-ignored` in the run result).
  A product left without a usable link is not changed at all (never zeroed). An item ignored by a rule still counts.
  The remaining links either have fresh data or are stale:
  - an item of the supplier being run is fresh when this run listed it and read its page in a watch that
    succeeded (`lastSeenAt` and `lastPageAt` at or after the run's start, no `lastPageError`). Otherwise
    the MCP report explains why the item was left out. For example, an item linked during the run can
    have `page-not-read-this-run` because the crawl did not read its page;
  - an item of another supplier is fresh when its last full run (`lastFullRunAt`) ended `ok` or `partial`
    no more than `2 × intervalDays + 1` days ago, and that run listed the item and read its page by the
    same test. A `blocked` run is not fresh: its safety valve fired, so its data may be wrong;
  - a `gone` item is always fresh and out of stock, as long as its supplier passes the test above.
- Stock: 10 (when every row is at 0) as soon as one fresh link is in stock (with a colour, that colour is
  listed). 0 only when every link is fresh and out of stock, gone or without its colour. Otherwise the
  stock stays. When a stale link of another supplier stops the zeroing, the MCP report warns
  `other-supplier-stale` and says why that supplier's data is stale. A fresh link with unknown stock or
  without any colours (`options-missing`) also keeps the stock.
- Price: the RRP of the fresh, in-stock link whose supplier has the lowest `priority` (then the older
  supplier, then the older item). While no fresh link has the product in stock, the RRP of the best-ranked
  fresh link that is not gone and has a positive price, so every colour of a model follows the model price
  even when one colour is sold out, and a colour without options (`options-missing`) follows its item. When
  the best-ranked in-stock link has no price, the price stays and the MCP report warns `price-missing` instead
  of taking another supplier's price. Gone everywhere or no fresh price: the price stays. While a
  better-ranked link is stale the price stays too (warned as `other-supplier-stale` when the stale link
  belongs to another supplier), so a failed page does not flip the price to the second supplier and back.
- For a product linked to several items the MCP report names the supplier that decided each change, and for
  a zeroing every supplier's verdict.
- A link whose supplier item or supplier was removed from the database leaves the product unzeroed with
  the warning `broken-link`; delete that link in the admin.
- The watch owns the stock of linked products. A stock set to 0 by hand is restocked on the next run while
  the supplier has the product; to take a product off sale, unpublish it or unlink it. To manage a product
  by hand, mark it as our own stock; to set only its price, give it a price rule. An order cancelled
  after the watch zeroed a product returns its units to stock, and they stay sellable until the next run.
- Nothing is applied when the crawl failed, when more than half of the watches failed, or when the run would
  change more products than `max(ceil(maxChangeShare × linked products), minChangeFloor)` (status
  `blocked`). Linked products are those with at least one link to the supplier being run that are not our
  own stock, and a change
  decided by another supplier's data counts like any other; price changes a rule made without new supplier
  data do not (see «Price rules»). The floor lets a small catalogue through: with
  3 linked products and the defaults, up to 5 may change. A partial run applies only items of the watches
  that succeeded; the items of the others are stale links. Before writing a retry, the watch checks the
  recomputed changes together with writes already completed in the run. If they exceed the limit, the
  watch blocks the entire retry batch and reports any changes it already wrote.
- When rows of one product (locales, draft and published) disagree on stock, a zeroing sets all of them to
  0; a restock happens only when every row is at 0, otherwise the report warns.
- A watch whose listing has less than half of `lastListedCount` fails with `listing-shrank`. When two
  runs in a row fail that way with the same count, the third run with that count accepts it as the new
  baseline. To accept a shrink at once, clear `lastListedCount` of the watch in the admin (empty means no
  baseline). An empty listing that the adapter accepts counts as a shrink to 0. Both adapters refuse a
  listing page without product cards, because they cannot tell an empty category from a broken
  page; such a watch fails with `listing-error` until the category has products again or the watch is
  disabled.
- Banned category URLs are shared by all suppliers. A URL on another host is skipped; one on the host of
  a watch that the adapter refuses (for Kalyanchik, a `/uk/` URL; for Storm Hookah, a `/ru` URL) fails the watches it lies under, or every
  watch of the run when that cannot be told, until the URL is fixed in the settings.
- After each run a plain-text report goes to the Telegram chat in the settings. It lists every price,
  purchase price and stock change, new, gone and returned supplier items, and failures. The first line
  flags failed or partial runs, skipped writes, and errors. Dealer cost failures appear in short lines,
  with the number of unread dealer listings when available. Telegram splits long
  reports into messages of at most 4096 characters and caps the item, unwritten-change and error sections
  at 15 entries each. Without a token or chat the report is skipped and logged, and the run still counts.
  The MCP tool includes diagnostic warnings and caps every list in the run result at 50 entries
  (`truncated` counts the rest). Every change carries `sources` (the supplier, item and verdict that
  decided it) and `linkCount`. `lastRunSummary` keeps the counts, including
  `multiSupplierProducts`, `decidedByOtherSupplier`, `otherSupplierStale` and `ownStockProducts`.
- A `failed` scheduled run is retried after `SUPPLIER_WATCH_FAILED_RETRY_MS` (a day) when that is sooner
  than `intervalDays`, still only in the supplier's night hour, so by default on the next night;
  `blocked`, `partial` and `skipped` runs wait for the interval.
- A run owns its supplier through `runOwner` and a five-minute `runLeaseUntil` renewed every minute.
  A valid lease blocks another run even if the status changed. The HTTP process checks for abandoned
  runs at startup and every five minutes, including when only moderation is on. Only an expired lease
  or a legacy `running` row without a lease older than six hours allows takeover. A worker that loses
  ownership stops writing. Earlier changes stand. A hung process that still renews its lease needs a
  restart. Check the run and its last report first.
- Shutdown stops scheduling, cancels sample waits, lets the poll finish and releases held commands.
  It then waits up to `SUPPLIER_WATCH_SHUTDOWN_WAIT_MS` for supplier runs. An interrupted run can
  remain locked until its lease expires.

### Commands in the Telegram group

The reports and reviews bot needs `TELEGRAM_BOT_TOKEN` and `telegramChatId`. When commands are on,
one HTTP process polls `getUpdates` every 30 seconds by default. Keep this token separate from
`ORDER_TELEGRAM_BOT_TOKEN`. A webhook on the polling bot causes HTTP 409 and a second poller can
take updates. With the night scheduler off, the bot still handles moderation, `/reviews` and
`/help` when polling is enabled. It declines supplier commands.

The poller accepts messages in
the report chat, in any forum topic, replying in the topic of the command. Messages from other chats,
other bots' commands (`/check@OtherBot`), unknown commands and commands older than 10 minutes are
ignored silently. Only a `creator`, an `administrator` or an anonymous administrator posting as the
group may use commands. `/command@<bot username>` works as well as `/command`. The bot registers the
list with `setMyCommands` for that chat on the first poll.

The poller checks the active group when it saves a batch and again before it changes data or
starts each supplier check. Switching groups stops pending actions from the old group. Saved
changes stand and checks already running continue. If you edited the reviews topic while a
`/reviews` command was pending, check the saved topic and repeat the command in the intended
topic if needed.

Each new command or review decision by a named administrator costs one `getChatMember` call, even
within the same poll. The result must include a recognized role and the requested `user.id`.
A missing or mismatched ID or an invalid role leaves the command eligible for retry, up to three
attempts in all. The poller caches only confirmed denials for five minutes per user and chat.
Recovery checks membership again and clears a cached denial on success. After promotion, wait for
the cache to expire and send a new command.

The poller closes a denied command before trying to send a short refusal. It makes at most one
such attempt per sender and chat in five minutes, even if Telegram fails to confirm delivery.
This limit is separate from the role cache. A failed reply never reopens the command.

- `/check` runs every enabled supplier now, one at a time in the background, each in its own mode, like a
  scheduled run but without moving the night schedule. `/check <name>` runs one supplier (the name is
  matched without regard to case). The report goes to the report topic as usual; when the command was
  posted in another topic, a one-line «Готово» with the status and a link to the report topic follows
  there. A supplier whose run is in progress or queued is refused, and so is one whose last run (any
  kind) started or finished less than `SUPPLIER_WATCH_COMMAND_COOLDOWN_MS` (15 minutes) ago, with the
  minutes left, to spare the supplier's site. When a dealer sample holds a supplier, the bot runs
  the others first. It waits up to three times for the sample, then lists the supplier as not
  started. Each wait can produce a skipped-run report.
- `/status` sends one message per supplier: enabled, mode, the last run (Kyiv time), its status and
  counts (with the products of our own stock it left alone), and the next scheduled night run.
- `/help` lists the commands.
- `/reviews`, sent by an administrator inside a forum topic, makes that topic receive new buyer reviews
  (`reviewsThreadId`). Sent outside a topic (General, or a plain reply thread), it clears the binding and
  reviews go to General. When the bound topic is deleted, review messages fail to send (logged, the review
  itself is kept) until `/reviews` is sent again in an open topic. A closed topic fails the same way unless
  the bot is an administrator with the right to manage topics, which lets it post in closed topics.
- `/ignore <URL>` ignores a supplier item as a person's decision (`state: ignored`, `ignoredBy: person`),
  so it never comes back as a new item to draft. Before the lookup, trailing punctuation, the fragment and
  the whole query string are dropped, and so is a leading `/uk/` or `/ru/`; the rest is normalised by the
  adapter whose site it is and matched against the stored item `url` (a stored URL with a query is still
  found by the full link). When nothing matches, the supplier id in the URL (Kalyanchik `/<id>_slug/`) is
  tried. Items that are not gone win over gone ones; when several items share the URL, all of them are
  changed and the reply says so. A rule's ignore becomes a person's; an item that is gone is marked to come
  back ignored. When the item is linked to our products, the reply lists them (published or not) and says
  that the item no longer affects their price and stock, that they stay published as they are, and to
  unpublish them in the admin if they must go.
- `/unignore <URL>` undoes a person's ignore: the item goes back to `new`, or `linked` when it has links
  (its links decide the price and stock again from the next run), with a warning when a rule will ignore it
  again on the next run. A gone item comes back in that state. An item a rule ignores is left as it is and
  the reply names the rule.
- `/ban <brand>` adds brands to `bannedBrands` in the settings; several are separated by commas or
  semicolons. A brand already there in another spelling (compared the way the rules compare brands, so
  `Ya-Hya` and `yahya` are one brand) is skipped, and so is one shorter than 3 letters or digits or a
  category word (`hookah`, `кальян`, `кальяни`, `shisha` and their plurals). The reply says how many
  supplier items that are not gone each added brand matches now. `/unban <brand>` removes brands the same
  way. Both apply to every supplier from the next run and change no product. Long replies are capped at 15
  entries per list and split under Telegram's 4096-character limit.

The poller saves each batch of commands and the bot's next update ID in one transaction. The
numeric bot ID identifies the cursor, so rotating a token for the same bot keeps its place.
A new bot starts without an offset. The poller checks the bot's username with `getMe` for
addressed commands. Only administrators see the command menu.

A saved command has a one-minute lease renewed every 20 seconds. On restart the poller picks up
unfinished work. A transient failure allows up to three attempts in all. The bot checks permissions
again before retrying a change and drops unstarted commands older than ten minutes. It can finish
feedback for a change it already saved. A crash after sending a reply can leave that reply missing
or repeated. While polling, hourly cleanup removes command rows older than 24 hours even if the
chat setting was cleared. The cursor remains.

Before switching from the shared offset or rolling back, pause commands and let `/check` finish.
Wait for the next successful poll after the last command to confirm that batch, or wait ten minutes
for it to age out. Stop the old process before starting the other version. An unconfirmed batch
can run again on the first poll. Check the reviews topic, item exclusions, bans and recent hide/show
decisions if someone sent a command during the switch. An older worker can also reset an active run.

The same poller hides and restores buyer reviews. Each review message ends with how to do it: an
administrator replies to that message with 🙈 to hide the review or 👁 to show it again (the emoji starts the
text; anything after it is ignored). A reply counts only in the chat the review was posted to; a 🙈 that
replies to nothing, or to another message, is not a review command. The change takes effect on the next
poll (up to one poll interval), and a reply older than 10 minutes is ignored like any other command. The
bot puts 👍 on the reply, appends who hid or restored the review and when to the review message, and
recalculates the product rating (a failed recalculation is tried once more). At every start the backend
compares the stored rating of each product with its visible reviews and recalculates and refreshes on the
storefront the products where they differ. Members who are not administrators get a refusal, at most one
per 5 minutes per member counted together with the command refusals, and the review stays as it is. Text
and rating of a review cannot be changed, only whether it is hidden.

After an admin hide or show commits, the CMS checks the configured chat and edits the existing
review message to show the latest decision. It needs the original message link and bot access.
It never posts a replacement. Each attempt allows up to five edits if decisions overlap. Transient
errors allow three attempts total, with waits of one and two seconds extended by `retry_after`.
A wait over 30 seconds ends the retries. This edit runs in memory. After shutdown, permanent failure
or exhausted retries the label can be stale. Check the review in the CMS. Its visibility and the
product rating survive a failed edit.

### Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | empty | Separate bot for supplier reports, commands and buyer reviews. |
| `SUPPLIER_WATCH_SCHEDULER` | `true` in production | Enables night runs and supplier commands. Manual MCP runs still work when off. |
| `SUPPLIER_WATCH_COMMANDS` | `true` in production or when the scheduler is enabled | Set `false` to disable polling, including review commands. Outgoing reports and review posts use their own settings. |
| `SUPPLIER_WATCH_TICK_MS` | 300000 | How often the scheduler checks for due suppliers; values above 900000 are capped to it. |
| `SUPPLIER_WATCH_START_DELAY_MS` | 60000 | First check after boot. |
| `SUPPLIER_WATCH_TELEGRAM_TIMEOUT_MS` | 10000 | Timeout of one Telegram request. |
| `SUPPLIER_WATCH_FAILED_RETRY_MS` | 86400000 | How soon a failed run is retried, if sooner than `intervalDays`. |
| `SUPPLIER_WATCH_SHUTDOWN_WAIT_MS` | 10000 | How long shutdown waits for a run in progress. |
| `SUPPLIER_WATCH_COMMAND_POLL_MS` | 30000 | How often the Telegram commands are polled; `0` turns the commands off. |
| `SUPPLIER_WATCH_COMMAND_COOLDOWN_MS` | 900000 | Minimum time between the last run of a supplier and a `/check` of it. |

### First run

1. Set `TELEGRAM_BOT_TOKEN` on the server and `telegramChatId` in the settings; fill the banned brands and
   category URLs. Make the bot an administrator of the chat so it sees the commands.
2. Create the `supplier` with `enabled: true` and `mode: report`, then its watches.
3. Run `supplier_watch_run` and read the report: every listed product is now a `supplier-item`.
4. Link our products to their items with `supplier_watch_link` (`supplierOption` for colour variants) and
   run again until the report shows only the changes you expect. A product sold by several suppliers gets
   one link per supplier item; set `priority` on the suppliers (lower wins the price).
5. Switch the supplier to `mode: apply`. The first apply may change up to
   `max(ceil(maxChangeShare × linked products), minChangeFloor)` products. If it has to correct more at
   once, the run is `blocked` and the report lists what would change: check the list, raise
   `maxChangeShare` or `minChangeFloor` for one run and lower it back afterwards.

### Supplier links migration

On start the backend turns the legacy `product.supplierItem`/`supplierOption` into `supplier-link`
records, one transaction per product, and records that in the core store (`legacy-links-migration`). It
runs until it has finished once, and again whenever the links table is empty, never changing an existing
link. A product whose rows are linked on some rows only gets the link for the whole document. A product
whose rows point at different items or colours gets none, and a product whose transaction fails is
skipped while the others go on; both are kept in the core store (`legacy-links-problems`) and named once
in the next supplier watch report that reaches Telegram, to be linked by hand. Locking the legacy fields
in the admin runs after the migration, and its failure does not stop it.

Rollback: the previous release does not know `supplier-link` and drops its table and the `priority`
column, and keeps using the legacy fields. They hold each product's best-ranked link as it was at the
rollback, so a product linked to several suppliers falls back to its main supplier and a removed link
stays removed. Deploying this release again refills the empty table from the legacy fields, one link per
product, including links the previous release changed in the meantime; links to second suppliers have to
be made again. To re-run the migration on a non-empty table, delete the `legacy-links-migration` entry of
`strapi_core_store_settings` and the links that should be rebuilt.

The first apply run after this release may change many prices at once, since out-of-stock and sold-out
colour products now follow the supplier price too. If it is `blocked` by the safety valve, check the list,
raise `maxChangeShare` for one run and lower it back.

### Another supplier

A new site needs a `supplier` record and its watches. A new adapter in `src/supplier-watch/adapters/` is
needed only when the site's pages differ from every existing adapter: it exports `name`, `hasOptions`
(`true` when one item lists its colours as options, as at Kalyanchik; `false` when every colour is a
separate item, as at Storm Hookah, whose adapter must export `hasOptions: false`), `normalizeUrl(url)`,
`parseListing(html, url)` (cards and the next page URL) and `parseProduct(html, url)` (id, name, brand,
price, stock, colours), is registered in `adapters/index.js`,
and its name is added to the `adapter` enum of the `supplier` schema. An adapter name this build does
not register is treated as having colour options, so its colour links leave the stock alone. Test it on
saved pages in `tests/fixtures/supplier-watch/`, never on the live site.

### Storm Hookah adapter

`adapter: stormhookah` reads the Ukrainian version of https://www.stormhookah.com.ua (an OpenCart shop).

- URLs: `stormhookah.com.ua` and `http` links become `https://www.stormhookah.com.ua/...`; `utm_*` and
  `page=1` are dropped. The site has no `/ru/` prefix: the Russian version uses its own slugs on the same
  paths (`/kaliany` against `/kaliany-uk`) and `<html lang="ru">`. The adapter refuses `/ru` URLs and every
  page whose language is not `uk`, so a watch on a Russian URL fails with `listing-error`.
- Listing: cards are `.product-layout` blocks, 24 per page; the next page comes from `<link rel="next">`
  (`?page=N`), and the sort, order and limit parameters of the watch URL are carried over to it because the site's link drops them. Each card gives the OpenCart product id (`data-pid`), link, name and retail price. Stock is
  the cart button label: `До кошика` means in stock; `Немає в наявності` means out of stock (the site
  shows only these two today; `Очікується`, `Передзамовлення` and `Під замовлення` are also read as out of stock); any other label fails the listing with a parse error. A page past the
  end has no cards and fails like Kalyanchik's.
- Product page: everything comes from the JSON-LD `Product`: `productID` is the id, `sku` the article
  (stored as `model`), `brand.name` the brand, `offers.price` the retail price (the price for "Роздрібний
  покупець"; the HORECA price is ignored), which must be in `UAH`. The name is the last breadcrumb, the same
  short name the listing card shows (the `Product` name is a longer SEO title), so known cards do not need
  their product page on every run. Images are the gallery links.
- Availability (`offers.availability`, with or without the `https://schema.org/` prefix): `InStock` and
  `LimitedAvailability` → in stock; `OutOfStock`, `SoldOut`, `Discontinued`, `PreOrder`, `PreSale`,
  `BackOrder` and `MadeToOrder` → out of stock, because none of them can be shipped now. Any other value,
  or none, is a parse error for that product.
- Colours: the shop lists each colour as its own product with its own id, so `options` is always empty. A
  product page with OpenCart options (`option[...]` fields) is a parse error, so a change on the site shows
  up in the report instead of hiding colours. The adapter exports `hasOptions: false`, so links to Storm
  items carry no colour.

To add it in the admin: create a `supplier` with name `Storm Hookah`, `baseUrl`
`https://www.stormhookah.com.ua/`, `adapter: stormhookah`, `enabled: true` and `mode: report`; then a
`supplier-watch` for it with `listingUrl` `https://www.stormhookah.com.ua/kaliany-uk` (about 15 pages; it also
holds a few mouthpieces, mats and shafts, which arrive as supplier items too) or a brand inside it such as `https://www.stormhookah.com.ua/kaliany-uk/kaliany-storm-uk`. Then
follow "First run" above.

### Kalyanchik wholesale dealer prices

With both Kalyanchik dealer environment variables set, `kalyanchik-opt` opens a separate cookie session
through `https://opt.kalyanchik.ua/login/` and reads wholesale prices from authenticated listing cards.
The guest crawl supplies retail prices, stock and product details. Both sessions share the request
delay for the supplier. Guest cards, dealer cards and product pages need a single price after old and
struck-through elements are excluded. A price cannot span multiple HTML elements. Dealer cards
must have one `opt-price--close` span with a Russian or Ukrainian "Your price" label and a valid
RRP in the rest of `prod-price__opt`. Prices in colour option tables are ignored.
The parser rejects ambiguous groupings such as `120 800` and prices above 200,000 UAH.

The crawl reads dealer listings before requesting guest product details. Normal product refreshes
still run, including linked items. Extra reads resolve priced dealer aliases and supply missing
retail for a priced numeric item. Numeric card URLs identify their own IDs even when variants
share a canonical URL. A page that redirects to a different ID blocks the original card URL
for dealer pricing. URLs without an ID need a single confirmed match in the current crawl.

A dealer cost is accepted for a numeric product ID when its dealer observations agree and this
crawl confirms retail for that ID. A card with no price can use retail from a product page or
another card. Retail from a card with an unknown stock label still counts as evidence. An ambiguous
or invalid retail observation prevents dealer cost confirmation. The dealer cost must differ from
every confirmed retail price, can be at most 1.5 times the lowest one, and must be below the dealer
card's RRP. The MCP report lists the count and examples of retail-price rejections.
Rejected costs and failed dealer reads keep the previous cost. A guest product page with a valid price and stock status can
still update both fields when the listing card price is invalid or the dealer login fails.

The incomplete-listing warning names affected listings, including those with unresolved priced
aliases. Guest listing errors suspend miss counting. Readable cards are used when the listing
passes the shrink check. An item write error is reported and the item counts as present for miss
detection. If the product's set of supplier links, a link's option, the linked item, or its external
ID changes after planning, the affected product changes are skipped and listed under «Не змінено».
With either credential missing, the guest crawl runs on its own and batches last-seen updates for
unchanged items.

To verify the dealer prices after deploy, run `supplier_watch_run` with `mode: "report"` and one
`watchDocumentIds` entry. Each watch has a `crawl.watches[].counts.costPricesRead` count of items
whose newly read cost was used in that run, including costs that matched their previous value.

Use the read-only MCP tool `supplier_watch_dealer_sample({ supplier, listingUrl?, maxCards? })` to inspect
one dealer listing page from an enabled watch for the supplier. It defaults to the first enabled
watch and three cards, with a limit of five. The sample returns login verification, HTTP status,
and the dealer parser's counts. Card markup keeps sanitized classes, fixed structural IDs, and
path-only links and redacted titles for products recognized by the adapter. Bare amounts need a price,
cost, or opt marker on their own element. Private sections and page-level wrappers cannot supply cards.
For unfamiliar listings, it returns a bounded outline with markers for omitted private blocks and
price fragments from confirmed product containers. `priceHints` counts scripts and data attributes
with price keys outside private blocks. When the final URL has a different listing path or route, `pathMismatch` is true
and the URL leaves out the path. The token needs unconditional read access to suppliers and product
purchase prices across all configured locales. Each sample opens a fresh dealer session, is refused
during a Kalyanchik dealer crawl, and has a 60-second cooldown. Kalyanchik dealer crawls wait up to
90 seconds for a sample to finish, and shutdown cancels crawls still waiting for it.

### Kalyanchik retail adapter

`adapter: kalyanchik-retail` reads single product pages of the retail site https://kalyanchik.ua, for the
few products the wholesale site does not list. The retail site answers in 15–25 seconds a page and
Cloudflare blocks part of the requests, so its categories are not walked.

- Watches: every `supplier-watch` of this supplier has a product page as its `listingUrl`, one product per
  watch. The run reads that page only: there is no listing, no shrink check and no banned sub-category walk.
  Requests time out after 60 seconds instead of 20; a timeout or a 503 is retried twice, so one stuck page
  can take about three minutes.
- URLs: `www.` and `http` links become `https://kalyanchik.ua/uk/...`. The Russian version has no prefix
  and the same slugs, so a URL without `/uk/` gets it; a page whose `<html lang>` is not `uk` is refused.
- Product page: the id is the `product_id` field, the name the `one-card__title` heading, the brand comes
  from the page's own `Product` microdata (related products nested in it are skipped), the model from the
  `Модель:` field or the `sku`. The price is the regular one: the highest of the prices shown in the price
  block (a discount shows the old price next to the new one) and the declared microdata and `product:price`
  metas, in `UAH`. A price more than twice the lowest price of the block is a parse error, so an unrelated
  sum in the block (a free delivery threshold) cannot become the price. Stock is `one-card__available` or `one-card__not-available`; neither is a parse error.
  Colours (`Вид`) and images are read as on the wholesale site, so the adapter has colour options.
- Failures: a Cloudflare challenge, a timeout or a server error fails the watch with `product-page-error`
  and leaves its item, price and stock as they were. A page that answers 404 or 410 lists nothing, so its
  item is missed and becomes gone after two runs. Each watch counts the misses of its own item, so a
  blocked page of another watch does not hold them back. A 404 on a URL where no item was ever recorded
  fails the watch instead, since the URL is more likely wrong, and the watch's old item is left alone.

To add it in the admin: create a `supplier` with name `Kalyanchik retail`, `baseUrl`
`https://kalyanchik.ua/`, `adapter: kalyanchik-retail`, `enabled: true` and `mode: report`; then one
`supplier-watch` per product with the product's `/uk/` URL. Then follow "First run" above.

## Supplier purchase drafts

The MCP tool `prepare_supplier_order` prepares a purchase draft for an order: what to take from our own
stock, what to order from Storm and from Kalyanchik wholesale, at which price, with which margin, and the
text to send to each dealer. It only reads. It orders nothing, sends nothing, writes nothing and does not
know which purchases were already made by hand, so every call recalculates the same draft from the current
data. The person places the orders.

### Access

The token needs unconditional `plugin::content-manager.explorer.read` on seven models, with every field the
calculation reads:

| Model | Fields |
|---|---|
| `api::order.order` | `orderStatus`, `statusChangedAt`, `refund`, `stockReserved`, `order`, `originalItems` |
| `api::product.product` | `name`, `odId`, `compositeId`, `numberOf`, `restockHeldUntil`, `purchasePrice`, in every locale |
| `api::supplier-own-stock.supplier-own-stock` | `product` |
| `api::supplier-link.supplier-link` | `product`, `supplierOption`, `supplierItem` |
| `api::supplier-item.supplier-item` | `externalId`, `url`, `name`, `brand`, `model`, `costPrice`, `inStock`, `options`, `state`, `ignoredBy`, `stateBeforeGone`, `lastSeenAt`, `lastPageAt`, `lastPageError`, `dealerEvidence`, `supplier` |
| `api::supplier.supplier` | `name`, `adapter`, `priority`, `enabled`, `mode`, `intervalDays`, `lastFullRunAt`, `lastFullRunStatus`, `lastRunAt`, `lastRunStatus`, `dealerFullRunId` |
| `api::supplier-watch-settings.supplier-watch-settings` | `keepCostBrands` |

The code keeps this list in `PROCUREMENT_READ_FIELDS` (`src/supplier-procurement/access.js`), built from the
fields the catalogue reader names. A role without read access to orders does not get the tool. A role that
lacks any other part (a model, a field, a locale, or a rule with a condition such as "created by me") gets
one fixed refusal before any order, product or supplier row is read. The refusal is the same for an existing
order number and an invented one. Customer fields of an order (name, phone, address, promo code, TTN) are
never selected.

### Requests

Exactly one of three selectors, and no other keys:

```json
{ "orderId": 1234 }
{ "orderId": 1234, "packingUah": { "kalyanchik": 20, "storm": 15 } }
{ "confirmedToday": true }
{ "confirmedToday": true, "cursor": { "kind": "today", "day": "2026-12-29", "afterConfirmedAt": "2026-12-29T10:15:00.000000", "afterId": 1234 } }
{ "confirmedUndated": true }
```

- `orderId` is the order number from the admin panel. Orders in «В обробці» normally carry a warning that
  the items may change. If an item change is still open, the draft shows `composition-pending` in place
  of the general warning. Check the items with the manager before buying, even if the buyer can no longer
  accept the change. The warning stays out of dealer messages.
  A cancelled, shipped or finished order and a full refund are skipped
  with the reason. A partial refund, a registered shipment, an unknown status, unreadable lines or a pending
  packing charge give `disposition: "review"`. The tool shows the items for a manual check when it can read
  the full order. It omits plans, sums and dealer text.
- `confirmedToday` lists the orders that are «Підтверджено» now and got that status today by Kyiv time, oldest
  confirmation first, five per page. Each order is its own draft. `nextCursor` goes back unchanged as
  `cursor`; after Kyiv midnight an old cursor is refused. The page always carries `undatedCount` and the
  `manual-purchases-untracked` warning, also when it holds no draft.
- `confirmedUndated` lists the numbers of confirmed orders without a reliable confirmation date, five per
  page, with its own cursor. No draft is made for them.
- `packingUah` gives the packing the shop pays per dispatch, per source (`own`, `storm`, `kalyanchik`), in
  hryvnias with at most two decimals, for this calculation only. `0` is a real fee. Without it Kalyanchik
  uses the `packingFee` setting of the order report as an estimate, and the Storm and own-stock fees are
  unknown, which is not zero. It is refused together with `confirmedUndated`.

### The answer

`structuredContent` is `{ ok, calculatedAt, orders, undatedCount, undated, nextCursor, warnings }`. Every
order has `orderId`, `status`, `statusChangedAt`, `disposition` (`draft`, `skip`, `review`), `reason`,
`buyerPackingKop`, `manual`, `primary`, `alternative`, `comparison` and `warnings`. `content[0].text` says the
same in Ukrainian and is built from the structured answer alone.

- `primary` is the variant with the fewest dispatches. `alternative` is the cheapest split when it costs
  less; `comparison` holds the difference in goods, in packing and after both. A split that is cheaper for
  the goods but loses after packing leaves `alternative: null` and a `comparison` with
  `split-loses-after-packing`, so both numbers stay visible.
- A plan has `dispatches`, `totals`, `lists` (one per source, with `packing`, `rows` and `demand`) and
  `dealerBlocks`. A row keeps the internal part: internal SKU, lines, revenue, cost, margin, the chosen
  `offer` with its link, model, colour, colour SKU and check times, `backupOffer` (the other dealer's price
  for the same line, in no sum), `referenceOffers` (report-only suppliers and dealer prices of own-stock
  products, in no sum, each with its own link and SKU warnings), `rejected` cards with the reason, and
  `warnings`.
- `manual` lists the lines nothing is chosen for, with the reason and the cards a person can pick from. A
  product on a restock hold says «Уточнити наявність» with the end of the hold.
- `dealerBlocks[]` is `{ source, items, text }`, one block per dealer and none for own stock. An item has
  exactly `name`, `model`, `color`, `sku`, `quantity`, `url`: the lines assigned to this dealer in this
  variant. `text` has one line per item and is the only part meant for the dealer:

  ```text
  Шланг · модель H-20 · Синій · артикул 00817-B · 1 шт. · https://opt.kalyanchik.ua/…
  ```

  The block has no order number, price, margin, stock, internal SKU, warning, customer data or link of the
  other dealer. `sku` is the colour SKU of the ordered colour and is filled only when the last dealer check
  verified it; the Storm product code is `model`. A missing or disputed SKU leaves `sku: null` in the block
  and «Артикул кольору не вказано» or «Артикул кольору потребує звірки» in the internal part. Names, codes,
  SKUs and links are given whole, each on one line; nothing is shortened.

### The buyer's packing charge

For a personal at-cost reservation, `packing-pending` means the current basket has no agreed final total yet.
The tool returns the items for review with `buyerPackingKop: null` while packing is unknown, estimated or
awaiting the buyer's first approval. Even a zero fee in `packingUah` applies only to the shop's costs.

Run the tool again once the total is final. Two parcels at 20 and 15 UAH give one charge of `3500` kopecks.
Confirmed free packing gives `0`. If the shop proposes a higher charge for the same basket, the draft keeps
the agreed amount until the buyer accepts the increase. An open item change also leaves the agreed items
and charge in the draft. Accepting it can put the order back in review. The charge alone does not establish
whether the buyer has paid.

Purchase-price promo codes keep their single fixed charge. The draft separates packing from goods in both cases.

- `revenueKop` and `marginKop` cover goods alone at the agreed prices after discounts. Lines at 50.10 and
  120.11 UAH give `revenueKop: 17021`. The packing charge stays out of goods totals at every level.
- `orders[].buyerPackingKop` is the agreed charge for the whole order in kopecks. It is `2000` for 20 UAH,
  `0` when there is no charge and `null` for an order that is skipped or sent to review. For promo codes
  the draft, receipt and report all use the first remaining at-cost line with a positive charge.
  Lines with `packingKop` of `0` and `2000` give `2000`, and `2000` and `1500` give `2000`.
  It stays while one such line is left and goes with the last of them.
- A complete plan includes the agreed charge once in
  `afterPackingKop = marginKop + buyerPackingKop − packingKop`, where `packingKop` is what the shop pays for
  dispatches. For goods selling at 300 UAH and costing 1,400 UAH, a 20 UAH charge covers a single
  20 UAH dispatch. Both margins are −1,100 UAH. Buying for 1,300 UAH and splitting into two dispatches
  costing 35 UAH gives −1,015 UAH after packing. None of these figures establishes cash received.
- A partial plan (`partial: true`, a line left in `manual`) excludes the whole-order charge from
  `afterPackingKop`. The order still shows `buyerPackingKop`.
- Every complete variant includes the same agreed charge. It leaves the dealers, split, `comparison`,
  lists, dispatch count and `dealerBlocks` unchanged.
- The text names it once per order («Плата покупця за пакування: 20 грн — одна на все замовлення, від
  джерела закупівлі не залежить.»), repeats the amount in the sums of each full variant between «пакування»
  and «після пакування», and under a partial variant says that it is not included.
- An unknown packing fee or purchase price leaves `afterPackingKop: null`. For a complete plan,
  `totals.details.afterPackingKop.knownKop` includes the agreed charge in the known part.
- An unreadable charge or agreed price sends the order to review with `lines-invalid`. Other orders
  on the page still get processed. The following values on remaining lines prevent a draft.
  - Objects or lists (including `{}`, `[]`, `[10]` and `{"amount": 10}`) in `price`, in `discount`
    on a regular line or in `packingKop` on an at-cost line. The draft ignores `discount` on at-cost lines.
  - A negative line total or a total outside the safe integer range in kopecks.
  - A positive charge outside the safe integer range or with fractional kopecks. Every positive charge
    on an at-cost line is checked. The pair `2000` and `20.5` fails in either order, as does the string
    `"2000"`.
- Zero, negative numbers, `null` and nonnumeric text in `packingKop` contribute no charge. Objects and
  lists still fail. For `price` and `discount`, missing values, `null` and nonnumeric text count as zero
  and `true` as one, as in checkout and reporting. The amounts of a removed line
  (`quantity: 0`) are not read, whatever they hold. Only lines sold at cost under a promo code contribute
  to that code's packing charge.

### Estimates and unknown amounts

Every price says how it was taken, in `quality` (`confirmed`, `estimated`, `unknown`) and `reason`:

- A Kalyanchik card with a colour choice has one dealer price for all colours: «оцінка за ціною картки»
  (`card-price`). The margin and the difference that rest on it are estimates as well.
- A reference offer (`referenceOffers`: a report-only supplier, a dealer price of an own-stock product) with
  `priceScope: "card"` says so in the text as well: «130 грн за шт. — оцінка за ціною картки (спільна ціна
  для всіх кольорів)». It stays in no sum, no choice and no dealer block. The site price of a kept-cost
  brand, a previous price and an unknown one read as before.
- A surcharge or a price per colour shown on that card takes the card price out of the sums with
  `variant-price-required`, an amount that cannot be told apart with `price-unconfirmed`. A number alone
  under the SKU column is a SKU and no amount.
- A SKU cell that also shows a surcharge or an amount (`817 Доплата +20 грн`, or the amount in a block of its
  own inside the cell) gives no SKU at all, by the owner's decision of 29 December 2026: no part of the cell
  is taken for the code, the SKU of that colour asks for a check (`color-sku-review`) and the card price
  leaves the sums as above. The line stays with its dealer, with the product, the model, the colour, the
  quantity and the link; neither the warning nor the amount is copied to the dealer. The other colours of
  the card keep their SKUs. A code with no currency, percent sign or word for a price or a surcharge beside
  it (`817`, `00817-Z`, `+50`) is a SKU as written.
- A price mark that is not rendered counts with the digits the SKU cell shows, by the owner's decision of
  29 December 2026. Where a hidden currency, price word, recommended price label, percent sign or word for
  a surcharge makes an amount with shown digits (`817,<span hidden>грн</span>170`,
  `817. <span hidden>РРЦ:</span> 170`, `817<span hidden> грн</span>`, `817 +20<span hidden>%</span>`,
  `817 <span hidden>доплата</span> 20`), the cell gives no SKU: the colour asks for a check
  (`color-sku-review`), the card price leaves the sums, and the dealer line keeps the product, the model,
  the colour, the quantity and the link. No amount is cut out of the cell to guess a code. The mark may be
  split between hidden fragments that stand side by side, with nothing or only spaces between them, a
  no-break space too (`817,<span hidden>гр</span><i hidden>н</i>170`,
  `817,<span hidden>гр</span> <i hidden>н</i>170`); a line break inside a hidden fragment ends a word
  there as it does where text shows. An amount that is hidden whole, figures and all, is no part of the one
  code it touches: `817<span hidden>170 грн</span>` and `8<span hidden>170 грн<br>опт</span>17` are the
  code `817` with `price-unconfirmed`, and hidden words that name no price (`817<span hidden>опис</span>`)
  change nothing.
- Where a part of an amount may have stayed in what the SKU cell shows, the cell gives no SKU and the colour
  asks for a check, by the owner's decision of 29 December 2026. A number runs on across the edge of a hidden
  fragment only where its decimal separator leaves it open there, so the hidden price in
  `817 <span hidden>ціна 170,</span>50` takes the shown `50` and the whole cell is withheld, while
  `817 <span hidden>ціна 170,50</span>` keeps the code `817`; `817 +<span hidden>₴20,</span>50` and
  `817 +20,<span hidden>50 грн</span>` are one surcharge each (`variant-price-required`) with no SKU. Beside
  any price mark the cell does not show, a SKU is kept only where the cell shows one code: no plus sign and
  no second number after a space, a point or a comma. So `817,<span hidden>грн1</span>70`,
  `817 +<span hidden>20 грн</span>`, `817 20<span hidden> доплата</span>` and
  `817 20<span hidden>170 грн</span>` give no SKU, while `817<span hidden>170 грн</span>`,
  `<span hidden>РРЦ 170</span>817` and `817<span hidden>доплата</span>` keep `817`, and `+50` or `817 20`
  with no price mark in the cell are codes as written.
- Inside a code, hidden figures of a price that run straight on into the figures shown after them leave the
  code open, by the owner's decision of 30 December 2026: `8<span hidden>грн1</span>17`,
  `8<span hidden>UAH1</span>17`, `8<span hidden>РРЦ: 1</span>17` and `8<span hidden>опт<br>ціна 170</span>17`
  give no SKU (`color-sku-review`) with `price-unconfirmed`, and no code is guessed from what is left. A
  hidden amount with an end of its own keeps the code: a currency, a line break or the end of a hidden block
  after its figures (`8<span hidden>170 грн</span>17`, `8<span hidden>ціна 170<br>опт</span>17`,
  `8<div hidden>опт<br>ціна 170</div>17`), and so does one that stands before or after the whole code
  (`<span hidden>грн1</span>817`, `817<span hidden>грн1</span>`). Hidden figures beside no price mark
  (`8<span hidden>1</span>17`) are no amount. A hidden number is read by all its figures, whatever parts
  them: a fraction, a space between thousands and figures in the next hidden fragment run on the same way, so
  `8<span hidden>ціна 170,5</span>0`, `8<span hidden>UAH 1 700</span>0` and
  `8<span hidden>грн1</span><i hidden>7</i>0` give no SKU, while `8<span hidden>ціна 170,5<br></span>0` is
  the code `80`. The end of a hidden line or block ends the number before it whatever hidden figures follow:
  `8<div hidden>ціна 170</div><i hidden>7</i>0` and `8<span hidden>ціна 170<br></span><i hidden>7</i>0` are
  the code `80` with `price-unconfirmed`, while `8<span hidden>ціна 170</span><i hidden>7</i>0`, one line,
  gives no SKU. A line break inside the recommended price label leaves it that label, by the owner's decision
  of 30 December 2026: `8<span hidden>Р<br>РЦ 170</span>0` gives no SKU, while
  `8<span hidden>РРЦ 170<br></span>0` is the code `80`. A currency or a percent sign shown right after the
  figures of a hidden amount is the end of that amount, as a plus shown before it is:
  `<span hidden>ціна 170</span> грн`,
  `AB <span hidden>ціна 20</span> UAH` and `817 <span hidden>ціна 20</span>%` give no SKU
  (`color-sku-review`), and neither does the surcharge `817 <span hidden>ціна +20</span>%`
  (`variant-price-required`). The same holds where the currency shows in part or around hidden letters:
  `<span hidden>ціна 170</span> гр<i hidden>н</i>`, `<span hidden>ціна 170</span> UA<i hidden>H</i>` and
  `<span hidden>ціна 170</span> гр<i hidden>x</i>н` give no SKU, and so do `<span hidden>ціна 170 гр</span>н`,
  `<span hidden>ціна 170 г</span>рн` and `<span hidden>ціна 170 UA</span>H`, where only the last letters of
  the currency show. A hidden amount that holds its own currency leaves the code beside it (`817 <span hidden>ціна 20 грн</span>` is `817`), `AB<span hidden>1</span>%`,
  with no price mark, is the code `AB%`, and letters shown after hidden figures that only begin like a
  currency are a word of the code: `817<span hidden>old1</span>UAHtest` is `817UAHtest` with the card price.
  A word that runs on past the letters of a currency is no currency, whichever of its letters show:
  `817<span hidden>ціна 170</span>UA<i hidden>H</i>test` is the code `817UAtest` and
  `817<span hidden>ціна 170</span>UAHtest` the code `817UAHtest`, both with `price-unconfirmed`.
- A price word is read by all the letters it is written with, whichever of them show. Where the SKU cell
  shows some letters of a currency, a price word, the recommended price label or a word for a surcharge and
  hides the rest (`817 гр<span hidden>н</span>`, `817 г<span hidden>р</span>н`, `<span hidden>U</span>AH 817`,
  `ці<span hidden>на</span> 817`, `допл<span hidden>ата</span> 817`), the word makes an amount with the
  digits shown: the cell gives no SKU and the card price leaves the sums, with `variant-price-required` for
  the surcharge and `price-unconfirmed` for the rest. A `title` or an `alt` on such a tag leaves the word it
  stands in as it is written, whatever the hint names: `817 гр<span hidden title="грн">н</span>` and
  `817 гр<span hidden title="Blue">н</span>` are read as the cell is with no hint. A hint that names a part
  of an amount is read beside that too, in place of the hidden letters it stands on, and neither reading
  takes the other's amount away: `817 <span hidden title="ціна">г</span>рн`,
  `817 <span hidden title="170 грн">г</span>рн`, `ці<p hidden title="грн">на</p> 170` and
  `гр<span hidden title="грн">н:</span>170` give no SKU with `price-unconfirmed`, while
  `гр<span hidden title="Blue">н:</span>170` is the code `гр170` with the card price. A hidden currency after
  the digits is read the same under a hint that holds no figure: `817 <span hidden title="ціна">грн</span>` and
  `817 <span hidden title="ціна">гр</span><i hidden>н</i>` give no SKU, as they do with no hint, while a hint
  with the figures of an amount is that amount with the currency under it
  (`817<span hidden title="170">гр</span><i hidden>н</i>` is `817`).
- A `title` or an `alt` that names a part of an amount counts as text that is not rendered and stands where
  its tag stands, by the owner's decision of 29 December 2026: with the digits the cell shows it gives no
  price and no SKU (`817,<span hidden title="грн">x</span>170`, `817<span title="грн">170</span>`,
  `817,<img alt="грн">170`), whatever plain text its own hidden tag holds. A hint that is a whole amount of
  its own (`817<span title="грн 170"></span>`) leaves the code with `price-unconfirmed`. A hint that names
  no part of an amount is nothing to the price: `817,<span hidden title="Blue">x</span>170` is the code
  `817,170`, a hidden currency split beside it (`817,<span hidden>гр</span><i hidden title="Blue">н</i>170`)
  is still that currency, and `<span hidden>170 <abbr title="Українська гривня">грн</abbr></span>817` is
  the code `817` beside an amount hidden whole. A hint that names no part of an amount parts no word either:
  `817<span hidden>UAH<b title="Blue">test</b></span>` is the code `817` with the card price, as
  `817<span hidden>UAHtest</span>` is. Outside the SKU column a hint counts the same way where it stands: in
  a note `за <span hidden title="грн">x</span>170` and `за <img alt="грн">170` are `price-unconfirmed` like
  `за <span hidden>грн</span>170`, with the SKU of the row kept, while `title="Blue"` there leaves the card
  price. The hints a row is matched to its colour by are read as before.
- The SKU cell is read for an amount as it shows: a fragment that is not rendered joins nothing, so
  `817 +20<span hidden>old</span> грн` is the surcharge `+20 грн` beside the code, for the price as for the
  SKU, on a whole card and on a cut copy alike. Where conflicting styles leave it open whether a fragment
  shows, the cell is read both ways and the SKU asks for a check. An amount the markup holds whole without
  showing it still takes the card price out and leaves the one code the cell shows, as above. A fragment that is not
  rendered and holds an amount of its own inside a shown one (`817 +20<span hidden>170 грн</span> грн`) is a
  second amount: the price is `price-unconfirmed`, not a surcharge. A fragment that is not rendered and
  names no part of an amount is passed over where it stands inside a number or between its sign and its
  figures, right after the decimal separator too: `817 +20<span hidden>x</span>,50 грн`,
  `817 +20,<span hidden>x</span>50 грн` and the same with a `template` are the one surcharge `+20,50 грн`
  (`variant-price-required`), and the cell still gives no SKU. Hidden fragments that stand side by side,
  with no more than spaces between them, are read together first: the letters of one price mark split
  between them (`817,<span hidden>гр</span><i hidden>н</i>170`, `817, <span hidden>ці</span><i hidden>на:</i> 170`)
  are that mark, none of them is passed over and the price is `price-unconfirmed`, while plain words split
  the same way (`оп` and `ис:`) are still passed over. A `title` or an `alt` on such a
  fragment changes this only when it names a part of an amount: `817 +<span hidden title="Blue">x</span>20 грн`
  is still the one surcharge, while `title="170 грн"` there is a second amount (`price-unconfirmed`) and
  `title="+"` is a second sign of the same surcharge, as a hidden `+` is.
  Whether such a fragment names a part of an amount is read from its text line by line: a line break, a block
  and a fragment of its own inside it end a word there as they do where the text shows, so
  `8<span hidden>170 грн<br>опт</span>17` is the code `817` with `price-unconfirmed` and
  `817 +20<span hidden>170 грн<br>опт</span>,50 грн` is a second amount, while lines of plain words
  (`опис<br>опт`) are still passed over. The sign before a hidden fragment goes with the amount inside it
  on each line it is read by: `817 +<span hidden>20,50<br>грн</span>` is one surcharge
  (`variant-price-required`) with no SKU for the plus the cell shows. Where a number is shown right after
  the fragment, the sign is that number's and an amount inside the fragment is another one:
  `817 +<span hidden>грн 170</span>20 грн` is `price-unconfirmed`.
- In a SKU cell the letters of a currency name are a currency only where no other letter runs on from them
  on the side away from the number: `AQUAH2O-817` and `817UAHtest` are codes with the card price, in one
  piece or across inline tags, while `170грн`, `грн170`, `UAH170` and `170UAH` beside a code are amounts. A
  currency sign (`₴`, `$`, `€`) needs no such edge. Outside the SKU cell the letters are read as before.
  A tag outside the plain inline ones ends the letters of a code and joins the parts of an amount at once:
  `817 +20 г<ins>рн</ins>` and `817 +20,<ins>50</ins> грн` are one surcharge, and in
  `817 +20 грн <del>170 грн</del><ins>уточнюйте</ins>`, with the surcharge on either side, `170 грн` is an
  amount of its own (`price-unconfirmed`) as it is with no surcharge beside it. Nothing inside a fragment
  that is not rendered ends the letters of the code around it, whatever tags the fragment holds:
  `AQ<span hidden><ins>+20 грн</ins></span>UAH2O-817` is the code `AQUAH2O-817` with the hidden surcharge
  (`variant-price-required`), and an amount there leaves the price unconfirmed and the code as it is.
- A number after the recommended price label is an amount, with a currency or without: `817 РРЦ: 170`,
  `РРЦ 170` and the label with its letters spaced or split across tags give no SKU for that colour
  (`color-sku-review`) and take the card price out with `price-unconfirmed`; a surcharge beside it is a
  second amount and changes nothing. Spaces, inline tags and signs between the label and the number count
  for nothing, however many they are; only a letter ends the search: `817 РРЦ: ≈ 170`, `817 РРЦ .... 170`
  and `817 РРЦ: — (≈ 170)` are amounts, `817 РРЦ без 170` is a code. The same label in another column or
  beside the options takes the card price out the same way. The label with no number (`817 РРЦ`) and Latin
  look-alikes (`RRC-170`, `PPC 170`) are codes; a label that is not rendered together with its number
  leaves the code and still takes the card price out, while a hidden label before a shown number gives no
  SKU, as above.
- A cell outside the SKU column, and the text beside the options, is read for an amount as it shows as well
  as as written: `170<span hidden>x</span> грн` is the amount `170 грн`. A SKU that stands alone in its
  column is still no amount, and a table read on its own is not read again as text beside the options.
  One signed amount stays a surcharge (`variant-price-required`) across text that is not rendered and names
  no part of an amount, by the owner's decision of 29 December 2026: `+20<span hidden>x</span> грн` is
  `+20 грн`. A hidden fragment that names an amount (`+20<span hidden>170 грн</span> грн`) is another amount
  and the price is `price-unconfirmed`. A price word or a currency written across pieces that are and are not
  rendered in turn is read as the whole word it is written in: `за 170<span hidden> г</span>р<span hidden>н</span>`
  and `ц<span hidden>і</span>н<span hidden>а</span> 170` are amounts (`price-unconfirmed`). An amount one
  hidden fragment holds whole stays an amount of its own beside another hidden fragment
  (`+20 грн <span hidden>170 грн</span><span hidden>x</span>` is `price-unconfirmed`), while one signed amount
  split between hidden fragments (`<span hidden>+20,5</span><i hidden>0 грн</i>`, with spaces between them
  too) stays one surcharge, and a currency split that way after a shown number
  (`за 170 <span hidden>гр</span> <i hidden>н</i>`) is `price-unconfirmed`. A hidden
  fragment is read line by line too: `+20 грн <span hidden>опт<br>ціна 170</span>` is `price-unconfirmed`,
  and the sign before it goes with the amount inside on each line, so `+<span hidden>20,50<br>грн</span>`
  is one surcharge. A price word with its number stays an amount of its own beside a surcharge where a tag
  outside the plain inline ones, a hint that names a part of an amount or the edge between two hidden
  fragments sets the word apart: `<del>акція</del><ins>ціна 170</ins>` is `price-unconfirmed` alone and with
  `+20 грн` before or after it, and so are `вартість 170`, `РРЦ: 170`, `<img alt="ціна"> 170 +20 грн` and
  `+20 грн <i hidden>old</i><span hidden>ціна 170</span>`, whatever other hint the fragment carries. One
  surcharge that names its price word (`ціна +20 грн`), a currency or a price word split by such a tag
  (`+20 г<ins>рн</ins>`) and a surcharge beside hidden letters that run on into the word inside one fragment
  (`+20 грн <span hidden>oldціна 170</span>`) stay one surcharge. A signed amount that a hidden fragment
  begins and the currency or the percent sign shown after it ends is one surcharge as well, with another
  hidden fragment before it or with none: `<span hidden>ціна +20</span> грн`, `<span hidden>ціна +20</span>%`
  and `<i hidden>old</i><span hidden title="Blue">ціна +20,50</span> грн` are `variant-price-required`,
  while `та 170 грн` or `РРЦ 170` beside any of them is an amount of its own (`price-unconfirmed`), and so is
  a hidden price with no sign after a surcharge (`+20 грн <span hidden>ціна 170</span> грн`). Where the
  fragment leaves the signed number open at its decimal separator, the figures shown right after it end that
  number and are no amount of their own: `<span hidden>ціна +20,</span>50 грн` and
  `<i hidden>old</i><span hidden>ціна +20,</span>50 грн` are `variant-price-required`, with `та 170 грн`
  beside them `price-unconfirmed`; the end of a hidden line or block before the figures leaves them an amount
  of their own (`<div hidden>ціна +20,</div>50 грн` is `price-unconfirmed`).
- Text under `visibility: hidden` does not show, except the part a descendant with `visibility: visible`
  shows again; nothing under `display: none`, `hidden` or a `template` is shown again. This holds for names
  and amounts alike: a hidden `Blue Metallic` of which only `Blue` shows again is the row of Blue and is
  disputed like any name the cell holds without showing, and `РРЦ: ` followed by a hidden fragment whose
  `170` shows again is the amount.
- A colour is named by what its cell shows: `Blue<span hidden> Metallic</span>` is the row of Blue. When all
  the text of the cell, shown or not, spells another colour the card knows (an option or the name another
  row shows), both colours ask for a check (`color-sku-review`) and neither takes the SKU; when it spells no
  known colour, Blue keeps its SKU. Where conflicting styles leave it open which name shows, both are
  disputed. A row that shows nothing is no row, and a SKU beside a name that is not shown belongs to no
  colour, so the table is not read. A name the row does not show disputes nothing when it only repeats
  the colour of the row's own option ID; alone it gives no colour a code.
- Only a line break and the edge of a block part the words of a colour name. A block is a tag from a fixed
  list (`div`, `p`, `li`, headings, table parts and the like) or any tag whose own `display` names a block
  mode (`block`, `flex`, `grid`, `list-item`, `table…`); every other tag is inline (`span`, `label`, `ins`,
  `sup`, custom tags), and so is a block tag whose `display` names an inline mode (`inline…`, `contents`).
  With the colours `Blue Metallic` and `BlueMetallic`, `Blue<br>Metallic`, `<div>Blue</div><div>Metallic</div>`
  and `Blue<span style="display:block">Metallic</span>` are the first; `Blue<span>Metallic</span>`,
  `Blue<label>Metallic</label>` and `Blue<div style="display:inline">Metallic</div>` the second. Styles that
  give one tag both kinds of mode leave both spellings disputed. Only the tag's own `style` is read: no
  stylesheet and no layout.
- A price word, a surcharge word and a currency are read by the same words, in the SKU cell, in another
  column and beside the options alike: `за 170 г<ins>рн</ins>`, `за 170 U<label>AH</label>` and
  `ці<ins>на</ins> 170` are amounts (`price-unconfirmed`), and so is `817 за 170 г<ins>рн</ins>`, which gives
  no SKU either; `+20 г<ins>рн</ins>` is one surcharge (`variant-price-required`). Letters a line break or a
  block parts make no word: `за 170 г<br>рн` leaves the card price. A code is read more strictly: any tag but
  a plain inline one (`b`, `i`, `span`, `a` and the like) may end it unless its `display` says otherwise, so
  `817<sup>B</sup>`, `817<ins>-B</ins>` and `817<span style="display:block">818</span>` ask for a check while
  `817<b>-B</b>` is `817-B`; the word rule joins no parts of a code. Where the words show no amount, the text
  is read once more by the edges of a code, so `817 170 грн<ins>x</ins>` still takes the card price out.
- A sign hidden by `visibility` keeps its room, so between two shown parts of a name it leaves open whether
  the name is one word or two (`Blue<span style="visibility:hidden">x</span>Metallic`, or `Blue` and
  `Metallic` shown again under a hidden parent). By the owner's decision of 29 December 2026 neither spelling
  is trusted then: both colours ask for a check (`color-sku-review`) and neither takes the SKU. The SKU is
  kept only when the option ID of the row belongs to exactly one listed option and that option has one of the
  two spellings; that colour is then verified and the other is left alone. An ID of another colour, an ID no
  option carries, an ID two names claim, another name in the row or an amount in the SKU cell keep the
  check. So does a `title` or an `alt` in the row that names the other spelling
  (`<span title="Blue Metallic">` around the name beside the ID of `BlueMetallic`): the ID proves nothing
  against it. A hint that names the option of the ID changes nothing, and a hint with no ID picks no spelling.
  The other rows of the card keep their SKUs, with their leading zeros. Nothing under `display: none`,
  `hidden` or a `template` takes room (`Blue<span hidden>x</span>Metallic` is `BlueMetallic`), and a hidden
  sign beside a space or at the edge of the name parts nothing more.
- A brand from `keepCostBrands` is costed by the manual `purchasePrice`: «облікова оцінка»
  (`accounting-estimate`). The dealer's site price is shown as `referencePriceKop` with
  `referenceKind: "site-price"` and is never our purchase, so `purchaseKop` stays `null`.
- A price the last check did not confirm is unknown. The stored one is shown apart as
  `referenceKind: "previous-price"` and enters no sum.
- Packing has `origin`: `input`, `reportEstimate` or `unknown`.
- A sum with an unknown part is `null`; `totals.details` names the known part and what is missing.
- A row with one eligible offer is bought from it in every variant. When its price is unknown, that same
  unknown amount is left out of the ranking and of the difference between the variants, as a packing fee
  every variant pays is: the other rows are placed and compared as if the row had any known price, so a
  confirmed saving of a split stays confirmed. The row still counts as a dispatch of its dealer and stays
  in the dealer block, and every sum it enters (`purchaseKop`, `costKop`, the margins, `afterPackingKop`)
  stays `null` with the row named in `totals.details`. This holds only while the row has one offer: a
  price missing at one of two dealers can change with the dealer, so it leaves no saving
  (`primary-price-incomplete`), and a known amount is never dropped, also when it is out of range.
- A saving is stated only when it is positive and confirmed. An estimated difference is called an estimate,
  a difference without a known packing fee is given for the goods alone, and an unknown one is not given.
  The text titles the second variant «Дешевший поділ» only for a positive saving confirmed for goods and
  packing together; in every other case it is «Варіант із поділом». The margin and cost of a row or a line
  that rest on an estimated price carry the name of that estimate.
- Two or more units of one article ask «Уточнити кількість»: a page shows availability, not the quantity.

### A Kalyanchik card without a linked colour

Only the dealer view of a Kalyanchik card shows whether it offers a colour choice: the guest page may show
none. A link without `supplierOption` is therefore bought from only after a dealer read of that very card,
made by a run that ended usable, found no choice. Until then the card is not chosen and not a backup, none
of its prices enters a sum, and the draft shows it with its link and the reason `dealer-card-unchecked`:
«картку ще жодного разу не перевірено після дилерського входу…». The line goes to `manual` when no other
source is eligible; another dealer or own stock is used as usual and the card is listed in `rejected`. A
link with an exact colour, a Storm card and own stock do not depend on this.

What counts and what does not:

- A failed dealer sign-in, a dealer listing that left the card out, a guest read of the page, a card that
  has no stored check, and a read by a run that failed, was blocked, was interrupted or lost the supplier
  are not a dealer view. A check stored for another supplier, adapter or card ID proves nothing either.
- A dealer card whose own closing tag did not arrive (the response ended inside the card) is not a dealer
  view, even when its price arrived whole: it proves no absence of a choice, checks no price and no colour
  SKU, and takes no known choice back. The closing tag counts when it arrived up to its `>`, with nothing
  but spaces before it: `</div ` at the end of the response closes nothing. A choice the card shows before
  the cut still counts. Other cards of the same listing that arrived whole are read as usual; the stored
  cost and the listing warnings follow the dealer listing as before.
- When the same card arrived whole in one place and cut in another, the cut copy can only dispute the whole
  one. A surcharge or a price per colour on it takes the card price out of the sums with
  `variant-price-required`; an amount that cannot be told apart takes it out with `price-unconfirmed`.
  Another SKU for a colour, or rows the resolver cannot tell apart, send that colour's SKU to a check
  (`color-sku-review`) and leave the price. A cut copy that shows the same changes nothing, and it never
  fills a SKU the whole card lacks.
- Of the table of a cut card the rows that ended are read, and the row left open is read with them once a
  cell of each column was closed by its own `</td>` up to the `>`, in either column order: a copy that ends
  with `<td>Синий</td><td>818</td>` disputes a whole `817` before `</tr>` arrives. A cell cut inside its
  text (`81`), inside its closing tag (`</td`, `</td `) or ended by another tag gives no row, and neither
  does a SKU whose colour cell has not arrived. A number in the open row is a SKU, not an amount, when it
  stands under the SKU column of a table without spanning cells; under a column without a name, in a
  spanning cell or beyond the columns it is an unclear amount as before. A surcharge or an amount that
  arrived in the SKU cell of the open row takes the card price out like one anywhere else on the copy;
  it takes the SKU of the whole card out only once the row counts, so not without its colour.
- A stored check whose run date cannot be read is refused (`identity-unconfirmed`) and carries no absence of
  a choice over to later visits; a choice it knows is kept.
- Once a confirmed read found no choice, the supplier watch keeps that in the private `dealerEvidence`
  (`noChoiceBefore`) through later visits without a dealer view, so a failed sign-in does not send the card
  back to a manual check: it stays eligible with an unknown price, the stored one shown apart.
- A choice the dealer card showed stays required (`variant-required`) until a confirmed dealer read finds
  none; a read by a run that did not end usable takes nothing back. A choice seen later ends the memory.

### Before the first dealer crawl

The draft trusts only what the supplier watch stored in a finished, usable run. Until the first full dealer
run after this version is deployed, the cards have no dealer check: prices are unknown (the stored price is
shown apart), Kalyanchik colour SKUs ask for a check, a Kalyanchik card without a linked colour waits for a
manual check (`dealer-card-unchecked`), and Storm cards have no product code. After a full
run, a card that run did not check is not offered (`not-seen-this-run`), and a card of a failed or unfinished
run stays unknown until a later run checks it. Run the suppliers once after the deploy (see "Runs, modes and
safety") before relying on a draft.

A run has two clocks: `dealerEvidence.runAt` is the start of the supplier run, while `lastSeenAt` and
`lastPageAt` of a card carry the start of the crawl inside that run. The crawl normally starts a moment
later, yet a clock that steps back can date it earlier. Each visit therefore writes the stamp it leaves on
its cards into the private `dealerEvidence` as `visitAt`, and the draft ties a check to its card when the
card was seen at or after `runAt` or carries exactly that stamp:

- a write of a run that failed, was blocked, was interrupted or has not ended keeps the card out
  (`run-failed`, `run-unfinished`) wherever the crawl start falls, also after another section is checked;
- a check of a targeted run that ended usable keeps its price, colour SKU and Storm code; its read times
  count from the earlier of the two starts;
- a check without `visitAt` (stored before this version) and a stamp the card does not carry are read by
  `runAt` alone, as before;
- a Storm card that did not change gets only its check rewritten and is stamped when the crawl ends, so a
  retry cut in between replaces the check of the failed run while the card still carries that run's stamp.
  The new check then carries the private mark `unconfirmedBefore` and the card stays out however often the
  retry is cut, also after another section is checked, until a usable run checks the card itself. A retry
  written over a confirmed check carries no mark: the card stays eligible on the stock that check confirmed,
  with an unknown price and no code;
- the same mark is set when the retry rewrites a check the draft refuses: a check of another card (the site
  now shows the card under another number) or one without a readable run date. Nothing is carried from one
  card to the other, and the card stays out until a usable run checks it under its new number. A card that
  never had a check keeps its stored stock, as before;
- a confirmed check that belongs to the supplier's current full run (`fullRunId` equals the supplier's
  `dealerFullRunId`) and whose `visitAt` is the latest stamp of the card is the last word on that card: a run
  of another section that starts a millisecond before, at or after that visit and fails, is blocked or has
  not ended does not take the card out or its price away. A check without the ID, of another full run, not
  confirmed, or of a card stamped again after the visit is read by the supplier's latest status as before;
- a full run is still compared by its own start: cards stamped before it are `not-seen-this-run` until
  the next usable run sees them.

`visitAt` and `unconfirmedBefore` are in no API answer, no MCP answer and no draft.

### How to verify

- `node --test tests/supplier-procurement-packing.test.mjs` on local Postgres checks reservations, buyer
  decisions, changes to the basket and stale drafts.
- `node --test --test-name-pattern='procurement MCP' tests/supplier-procurement-mcp.test.mjs` on a local
  Postgres checks the access refusals, the control example, the dealer blocks, pagination, the recheck of
  changed orders and that no table changes. Tests boot Strapi with `NODE_ENV=test`, and
  `config/env/test/server.js` turns off its update check there (`logger.updates.enabled: false`), so a fresh
  checkout asks the npm registry nothing; no other environment reads that file.
- After a deploy, call the tool with a known order number and compare the draft with the cards in the admin
  panel. A second call returns the same draft. Call it with a token of a role that lacks one of the fields
  above and expect the refusal for a real and for an invented number alike.

## Storefront pages after a catalog change

Every catalog change is published under a revision and delivered to the storefront at `STOREFRONT_REVALIDATE_URL`. The storefront deletes the pages the change names: the changed products' pages and their listings, or every catalog page when the change cannot be limited. A deleted page is rendered again on its next request, so nobody is served a copy older than the change. The storefront deletes the same pages once more a few seconds later, and Strapi sends one settle pass after 90 seconds, for pages a render stored while the change was being published. Code lives in `src/storefront/`.

A change of price or stock names the listings its products appear in: the category, the type and the brand (`lists`, `stockLists`, `stockProducts`). Supplier runs and stock moves of orders do so, and `POST /api/storefront/order-publications` names them to the storefront that took the order, with the products the order holds at that moment (`products`); that storefront deletes the same pages. It uses the listings only when `products` holds every product it accepted, since the order may have changed by then. Without those fields the storefront deletes every listing of the shop; that still happens when a product cannot be placed (a slug that cannot name a listing, no composite ID), when a product of the order is no longer published, when the listings could not be read in time, and for changes of reviews and images.

After the storefront accepted a delivery or a settle pass, Strapi requests the affected pages itself (`rebuild.js`), so they are rendered before a visitor has to wait. Only this opening of pages waits; pages are deleted at once, so a visitor who comes first gets the new price or stock from a fresh render:

- a run starts once no change has followed for 3 minutes, and at the latest 15 minutes after the first change. Orders handled one after another are seconds to two minutes apart (25 to 115 seconds on 28.12.2026), and the settle pass of a change comes within 90 seconds, so one run usually covers the whole series and opens pages that are not deleted again. A settle pass does not prolong the pause. A run never starts sooner than 6 seconds after a delivery it names, when the storefront has deleted the pages for the second time. A full refresh and a delivery the run does not name can delete its pages too, so each moves a waiting run to 6 seconds after itself, but never past the latest start: one that comes in the last 6 seconds before it does not hold the run back. A delivery in the last 6 seconds before the latest start is left for the next run, so changes that never pause cannot postpone it, and the run that starts skips the pages that delivery names, so they are opened once, after their last deletion. A run that waits for a settle pass alone has no first change and so no latest start: it starts 6 seconds after the last delivery of any kind, so full refreshes that keep coming hold it back until they end. It sends two requests at a time, with the same pauses as the manual warm-up;
- a delivery that arrives while a run is requesting pages deletes some of them again. The next run requests only the pages whose last answered request started sooner than 30 seconds after the last delivery and those that got no answer, so a page requested later is not requested twice. Only the time of the last delivery counts, whichever run it waits for and whatever pages it names, also a full refresh and a change too large to rebuild: a delivery can delete more pages than a run can name (every listing of the shop, or more addresses than a run takes), and a page requested once too often answers from the cache. The 30 seconds cover the second deletion of a large change: the storefront deletes page tags 16 at a time, so for hundreds of tags it can still be deleting when the 6 seconds are over. The storefront does not report the end of that deletion, so a page a run requested in those seconds can be deleted once more; it is rendered by the next run that names it, or by its first visitor;
- it requests the changed products' pages, the home pages and the listings the change names, read from the storefront sitemap (kept for 6 hours, read again when a changed product is not in it). City and selection pages count as part of the listing above them; those that were not deleted answer from the cache and are not rendered. A change that names no listings opens every listing of its products' sections;
- at most 2000 addresses and 200 products per run; a change that no longer fits is left to the visitors, and changes that arrive during a run are merged into the next one;
- waiting changes are kept in memory: after a restart their pages are rendered by the first visitor;
- it runs only when `STOREFRONT_SITE_URL` and `STOREFRONT_REVALIDATE_URL` name the same site;
- a change that refreshes the whole catalog is not rebuilt this way: those pages are rendered as visitors open them, or by the manual warm-up on the Strapi home page.

The log line `Storefront pages after a catalog change: … requested, … rebuilt, … already cached, … failed` reports each run. `rebuilt` counts the pages the storefront had to render: `x-vercel-cache` is `REVALIDATED` for a page deleted by its tag and `MISS` for one that was not stored at all.

Deploy the CMS before the storefront. An older CMS names no listings for an order, and the storefront then deletes every listing as before.

## Reviews

Buyers review products on the storefront; Strapi stores the reviews and keeps the product rating. Code lives in `src/reviews/`.

- `review` (Content Manager «Review»): one review per product (`productOdId`) and phone, with the rating 1–5, an optional text, the buyer's first and last name and phone, and the order that gave the right to review. In the admin panel a review can only be hidden or shown again (`hidden`; `hiddenBy` and `hiddenAt` are filled in on hiding and cleared on showing) or deleted; it cannot be created there, and its text, rating and the other fields cannot be changed. Hiding, showing or deleting recalculates the product rating and refreshes the product on the storefront.
- `POST /api/storefront/reviews`: called only by the storefront's `/api/reviews` route, with `Authorization: Bearer <STOREFRONT_REVALIDATE_SECRET>`. The body is `{ odId, rating, text?, firstName, lastName, phone }`. Answers: 201 `{ review }` (the public fields, never the phone), 400 `INVALID` with the bad `fields`, 401 `UNAUTHORIZED`, 403 `NO_ORDER` (no order for this phone with this product that is `Виконано`, or created before statuses were tracked and not `Скасовано`), 404 `PRODUCT_NOT_FOUND` (unknown or unpublished product), 409 `DUPLICATE` (this phone already reviewed this product, hidden or not), 429 `TOO_MANY` (5 attempts per phone a day; a created review does not count) and 503 `NOT_CONFIGURED` without the secret. A new review is posted to the reviews topic of the supplier watch group after the answer (see «Commands in the Telegram group»).
- GraphQL `productReviews(odId, start = 0, limit = 5)` returns `{ total, average, reviews }` with the visible reviews of a published product, newest first, at most 20 per page; it needs the same permission as reading products.
- Product fields `ratingAverage` and `ratingCount` (the average of the visible reviews rounded to 0.1, and their number) are written only by the rating recalculation: edits from the admin panel, the API or MCP drop them. At every start the backend checks them against the visible reviews and repairs the products where they differ.

Hiding and showing a review from Telegram are described in «Commands in the Telegram group». Never grant the MCP token permissions on Review: the review tools it would get return the buyer's phone.

## Order limits

One phone number may place 5 storefront orders an hour and 10 in 24 hours. `ORDER_LIMIT_PER_HOUR` and `ORDER_LIMIT_PER_DAY` change the numbers after a restart; `0` turns that limit off. Code lives in `src/api/order/utils/order-limit.js`.

- Numbers are compared by their last nine digits, so `+380 67…`, `067…` and `67…` are one number.
- Only saved storefront orders count (those with an idempotency key), including cancelled ones. A refused order, a sold-out cart or a repeat of a saved order does not use up the limit.
- Orders created in the admin panel, through MCP or by an import without an idempotency key are never refused and do not count.
- A refusal creates no order and moves no stock. It answers with the error code `ORDER_LIMIT` and `retryAfterSeconds`; the storefront turns it into a 429 and tells the buyer when to try again. The log line does not contain the phone.

## Order notifications in Telegram

New orders are posted to a Telegram channel. Staff change an order's status by commenting on its post in the linked discussion group (`В обробці`, `Підтверджено`, `Відправлено`, `Виконано`, `Скасовано`). Once the HTTP server starts listening, it registers `POST /api/order-telegram/webhook`. Its `allowed_updates` include `message`, `edited_message` and `callback_query` for answers to shipment questions. Code lives in `src/order-telegram/`.

Environment variables (the feature is off until the first five are set):

- `ORDER_TELEGRAM_BOT_TOKEN`: the bot token.
- `ORDER_TELEGRAM_WEBHOOK_SECRET`: a random string; Telegram sends it back in `X-Telegram-Bot-Api-Secret-Token` and the webhook rejects any other value.
- `ORDER_TELEGRAM_CHANNEL_ID`: the numeric id of the channel (`-100…`).
- `ORDER_TELEGRAM_GROUP_ID`: the numeric id of the channel's linked discussion group (`-100…`).
- `ORDER_TELEGRAM_PUBLIC_URL`: the public base URL of this Strapi, for example `https://admin.example.com`.
- `ORDER_TELEGRAM_TIMEOUT_MS`: optional Bot API timeout, 10000 by default.

Setup:

1. Create a bot and make it an administrator of the channel (with the rights to post and edit messages) and of the discussion group.
2. Group administrators who change statuses must turn off "Remain Anonymous"; otherwise the change is recorded as "анонімний адмін" instead of their name.
3. A bot has one webhook, so staging needs its own bot, channel and linked discussion group. Keep the bot identifiable as the author of its replies. Before enabling live tracking, use that dedicated test setup to check both buttons, the bot's identity in callbacks and the fallback to the order post after deleting a tracking comment.

Use one channel and one linked discussion group per database. Message IDs are unique within
that setup. Keep all HTTP workers on the same build and bot configuration. Incoming work belongs
to the original bot, channel and group. New posts store the configured channel privately. Refreshes,
discussion links, pins and the active list respect that channel even after a refresh job finishes.
Restore the original channel to recover queued work. Earlier posts and posts registered without
a configured channel have no proof of origin. Keep the original configuration for them. Before
moving channels, drain both queues and isolate old registrations from the new channel.

### When a comment is missing

Check the linked discussion, bot permissions and webhook registration first. The endpoint returns
503 for missing configuration and 401 for a wrong secret. A storage failure or an eight-second
timeout returns 500. Telegram may redeliver while the first request is still finishing. HTTP 200
can mean the command is waiting for the order. The bot ignores unknown threads and warns about
ambiguous matches without logging the comment.

Once the bot sees an automatic forward, it can save a comment even if the sender is still posting
the order. Confirming a single part reserves its ID. Only a complete registration or recovery
connects the discussion to the order. After the database confirms the outer commit, the CMS
checks that order for waiting comments and refreshes the post. It also checks both queues when
the HTTP server starts listening and every 30 seconds. Tests and CLI sessions do not start these
workers automatically. With the bot disabled, cleanup still runs in the HTTP process. On shutdown
each worker stops taking work and waits up to five seconds for outstanding work.

The private `order_incoming` queue stores just the event data needed for recovery. Keep
`ENCRYPTION_KEY` stable on all servers. When unset, the CMS uses the first key in `APP_KEYS`.
Drain pending payloads before changing that key or switching between the two sources. Restore the
original key before retrying unreadable work. Do not copy payloads or buyer details into logs.
Tracking commands, proposal codes and long waybill-like numbers appear as `[tracking]` in the
order history, even in a note or a rejected command. Ordinary phone numbers, dates, time ranges
and prices stay in notes. Adjacent digit groups can look like a waybill and get hidden, so put
spaces around `+` in sums and after `:` before a phone number. A number that looks like a
proposal code can also be hidden. Send ordinary item positions and refund amounts separately
from tracking information.

- Each sweep visits up to 20 orders and handles up to 20 events per order. A worker claims work
  for 60 seconds. Failed attempts become eligible again after 5, 10, 20, 40, 80, 160 and 320 seconds.
  There are eight scheduled attempts including the first. Up to seven earlier redeliveries can
  try again without spending or postponing those attempts. The polling interval affects actual times.
- Each new status or item command by a named administrator costs one `getChatMember` call. Only
  denials are cached, for five minutes per user and discussion group in this bot. After promotion,
  wait out that window and send a new command. Payment and parcel decisions, edits and recovery
  bypass this cache and clear a prior denial on success. Both approval and denial require a
  recognized role and a matching `user.id`. An invalid role or a missing or mismatched ID leaves
  the command eligible for the retries above. Replaying a completed command keeps its decision,
  including a refusal.
- A later decision, shipment or stock change can invalidate an earlier command. Parcel proposals,
  confirmations and registrations in an occupied slot wait for earlier commands that can change
  the order status or tracking version, including removals that can cancel the order. The ten-minute
  confirmation window can expire while an earlier command waits for a retry. When tracking is active,
  a resume request can still proceed during a forward status change. A new shipment on a live line
  can register in a free slot and invalidate a pending confirmation.
- If a newer decision overrides a pending removal of the last item, the bot may wait for that
  removal to finish before adding a product by number or link, or restoring a position with `➕`.
  Check the order in Strapi and wait for recovery. Do not resend `🛒` or `➕`. Each comment counts as a
  separate command and can add the product twice.
- A Telegram metadata update preserves a pending command when the bot can verify the original
  sender, message, text or caption and attachment. It never counts as a second command.
  After changing a payment, item or tracking command, restoring the original text still
  requires a new comment.
- Before a command commits, an edit can only correct an exact status to another exact status.
  The bot uses the latest correction, even while it checks permissions or waits to retry. Changing
  a status to a note or a different kind of command stops the original. Editing a payment, item
  or tracking command stops both versions. After commit, edits cannot undo those operations.
  Only the active status comment can correct an existing status. Telegram timestamps and update
  IDs distinguish edits in the same second. Without IDs some edits are indistinguishable.
  Check the order after a refusal and send the intended command in a new comment.
- Incoming work expires after 24 hours. Exhaustion or expiry clears the payload and leaves a
  duplicate marker for another 24 hours. Each cleanup pass retires up to 100 expired payloads and
  removes up to 100 expired markers. Older versions may already have discarded evidence of an edit.
  Recovery cannot reconstruct a missing event or guarantee a reply or reaction lost after commit.

If the bot cannot confirm a status, item or payment change, it can warn once while the command
is pending. Wait and check the order in Strapi. Do not resend the command. A new comment counts
as a separate command, even with identical text. Once retries run out, the bot tries once to
ask you to verify the order if the same discussion still links to it. Either reply can be lost.

For an exhausted or expired event, compare the order, comments, stock history and shipment state
before acting. Check the post registration for an unbound event. If the change is missing, use a
fresh command after checking its prerequisites. A missing thumbs-up alone is insufficient evidence
to repeat a payment, stock or shipping decision.

### When a Telegram post is behind the order

The CMS records a private `order_refreshes` revision in the same transaction as manual edits,
status changes, item changes, payments, tracking updates and completed registrations. A newer
revision survives an older editor's completion. Edits use the latest committed order and item
history. Up to 20 due orders and 20 legacy tracking rows with `pending_header` are checked per
sweep, including when carrier polling is off.

One editor holds a 60-second lease and renews it before each request. A timeout can leave a late
edit in flight, so the CMS rechecks the affected message. A missing post waits five minutes or
until registration. Temporary failures retry for up to 24 hours per revision with delays doubling
from 5 seconds to 320 seconds. Telegram's `retry_after` pauses that order even for a newer revision.
A permanent rejection or inconsistent item display can leave the body stale. The CMS can still
update the header of a known post when a continuation is missing.

Look for the order ID and failure category in the CMS log. After a permanent rejection, an expired
refresh or a long outage, restore access and verify the channel and registered messages. From a
trusted CMS console call `refreshOrderHeader(strapi, orderId)` from `src/order-telegram/header`
with the numeric order ID, then compare the actual message with the saved text. Repair conflicting
items or registrations first. A missing or deleted message cannot be edited back into existence.

An extra post added when edited items no longer fit has a separate recovery path. Wait for its
automatic forward. If the send is uncertain, check the channel for that exact order and part.
Only after confirming absence and waiting at least two minutes, call
`refreshOrderHeader(strapi, orderId, { retryMissing: { id, claimedAt } })`. Use the numeric
`order_posts.id` of the pending continuation linked to that order, with empty `base_text` and
null `channel_message_id`. Pass its latest `updated_at` as `claimedAt`, preserving milliseconds.
A different timestamp or a newly registered message prevents a second send. Time alone never
authorizes a resend. If the post exists, keep it and check the forward and link.

### Pinned active orders

Set `ORDER_TELEGRAM_ACTIVE_INDEX=true` on the Strapi HTTP server and restart to enable the list. It defaults to off and works independently of carrier polling. Configure all five order bot settings above. The bot needs channel administrator rights to post and edit messages (`can_post_messages` and `can_edit_messages`, including pinning in a channel). Use a private staff channel and its numeric `-100…` ID. The list and the original posts are visible to channel members.

The bot silently pins the first page after publishing it, even for an empty list. It retries until Telegram confirms the pin, then leaves it alone. If staff unpin that message, it stays unpinned across refreshes and restarts. Staff can pin it again manually. Deleting the first page makes the bot publish and pin a replacement. The list worker never unpins or deletes messages.

The list includes open orders, even those without a status, post or waybill. It excludes completed and cancelled orders. If any registered first part is known to belong to another channel, the bot omits the entire order from the list and the count. The bot links the order number to the first registered part using the configured channel, even for older posts with no recorded channel ID. Without a registered first part, the number appears as plain text. Use the comments under the order post for commands. The list shows problems first, then order numbers in ascending order within each priority.

`видано` counts verified collections out of expected parcels. Carrier acceptance alone does not establish arrival or collection. The fraction beside `Бракує ТТН` or `Потрібна нова ТТН` counts registered numbers out of expected parcels. In live mode the list also identifies the parcels awaiting an address decision, a fresh Nova Poshta check after approval or a replacement number. A more urgent problem can appear alongside these reminders.

Each page holds at most 25 orders. The first page shows the total and links to the second and last pages. Other pages link to the first and their neighbors. Appending an order usually changes only the summary and the last page. Opening a new page also changes the previous last page. A change in priority or the removal of an early order can shift rows across many pages.

The HTTP process refreshes at startup, coalesces committed changes for 1.5 seconds and reconciles every minute. It edits the first page first, resumes where it left off on long lists and clears unused pages last for later reuse. Unchanged active pages become eligible for a repair edit after 15 minutes. A missing page gets a replacement and updated links. During a large refresh, some links can temporarily lead to a heading or older content. Order rows are written only after the message ID is saved. If an initial send succeeds but its response is lost, an unpinned heading can remain.

The index spaces requests at least four seconds apart per channel, including across batches and restarts. This budgets 15 requests per minute for the index. Other bot activity shares the channel limit. After about 12 requests the worker finishes the current page and schedules another batch with fresh order data. A 400 or 403 denial of pinning delays the next pin attempt for that message by one minute, even across restarts. Page edits and cleanup continue. A replacement first page gets its own pin attempt. Telegram's `retry_after` stops the entire batch immediately and takes priority over the default one-minute delay. After a permission failure, restore the bot's channel rights and allow the next retry.

Preserve the private `order_telegram_active_index` table across restarts. It stores the channel, page IDs, pin confirmation, content digests, check times, progress, worker lease and request deadlines. Setting the flag to `false` stops updates after restart and leaves the last messages in place.

### Pinned order posts

Set `ORDER_TELEGRAM_PIN_ORDERS=true` on the Strapi HTTP server and restart. This defaults to off and works independently of the active list and carrier polling. Configure the five order bot settings above, including the numeric `-100…` channel ID. Give the bot channel administrator rights to post and edit messages (`can_post_messages` and `can_edit_messages`, including pinning).

At startup and after publication, the bot silently pins only the first part of each order in `В обробці`, `Підтверджено` or `Відправлено`. It skips old orders without a status. It unpins its own order posts when the status changes to `Виконано` or `Скасовано` and pins them again if reopened. Telegram may show a “pinned a message” service line. The bot leaves that line in place.

If you unpin an open order by hand, the bot pins it again only after the order closes and reopens. Moving between open statuses does not trigger another pin. Deleting an open order removes its pin record and leaves the post pinned, so you must unpin it by hand.

Preserve the private `order_telegram_pins` table across restarts. It records the message ID, pin state and retry deadlines per order. If a request is still pending after a restart or a lost response, the bot retries according to the current order status. The bot checks for missed updates every minute, skips deleted posts and stops the current sweep after a permission denial. Telegram’s `retry_after` pauses all order post pin and unpin requests until the deadline. Disabling the flag leaves existing pins in place.

### Commands in the order comments

For [orders with an agreed price snapshot](#orders-with-an-agreed-price-snapshot), check the
current revision and settlement before using these commands. Item edits can require buyer approval.
The ledger rules below take precedence over the legacy payment marks in this table.

Only group administrators can run commands. Other users receive a refusal. Send one complete command in a new comment or media caption. Surrounding whitespace, a presentation selector and one skin tone on `👌` are allowed. Extra words, a second command or another line of text make the message a note. The bot gives notes no reaction or reply. Editing a note cannot turn it into a command. Send a fresh comment instead. A malformed number, position or quantity can trigger an error reply.

Drain and stop all older Telegram command workers before using the new shortcuts. An older worker can mark an order as paid on `💳↩️` or record a full refund on `💸↩️`.

After an upgrade, saved and queued notes stay notes even if their text now matches a command.

Use the position numbers on the original order posts. `№` and `#` are optional. Keycaps (`1️⃣0️⃣` or `🔟` for 10) and other decimal digits work too. Separate up to 20 positions with spaces or commas. To limit a position to two units, use `➖ 3 ✖️ 2`. The bot also accepts `×`, `*` and Latin or Cyrillic `x` in either case. A zero, a missing quantity after a multiplier, a quantity over two digits, a stray separator or extra punctuation invalidates the entire list.

| Comment | What it does | Stock |
| --- | --- | --- |
| `🔄`, `👌`, `📦`, `✅` | Sets `В обробці`, `Підтверджено` (the client confirmed the order, it is not shipped yet), `Відправлено` or `Виконано` and clears the cancel reason. | Leaving `Скасовано` reserves the items again; without enough stock the status stays. |
| `❌` | Cancels the order with the reason "клієнт відмовився". | Returns the reserved stock. |
| `🚫` alone | Cancels the order with the reason "немає у постачальника". | Sets every product of the order to 0 and holds it (see below); the reply lists the products that had stock on the site and how much. |
| `➖ 3`, `➖ 3 х1` | Removes position 3, or one unit of it, as a client refusal. | Returns the removed units. |
| `🚫 2`, `🚫 2 х1` | Removes position 2, or one unit of it, because the supplier is out. | Sets the product to 0 and holds it. |
| `➕ 3`, `➕ 3 х1` | Restores what was removed from position 3, latest removal first. | Reserves the restored units again when they had been returned; nothing is restored without enough stock. |
| `🛒 67001`, `🛒 67001 ✖️ 2, 67002` | Adds new positions by catalog article number. The second example adds two units of 67001 and one of 67002. | Uses the same prices, promo terms and stock checks as adding by link. |
| `💳` | Marks the order as paid in full and clears any refund. `💳↩️` clears both marks. | Unchanged. |
| `💸`, `💸 200` | Records that all the money, or 200 UAH in total, went back to the client. A new amount replaces the earlier one. `💸↩️` clears the refund. | Unchanged. |
| `↩️ 180` | Records that the shop paid 180 UAH in total for the delivery of a parcel the client did not collect. A new amount replaces the earlier one. `↩️↩️` clears it. | Unchanged. |

Payment commands leave the status, items and tracking unchanged. Use `💳` alone for payment. The bot refuses partial prepayments. A partial refund takes one positive amount in whole hryvnias (`200`, `200 грн`, `1 500 ₴`). Zero never clears a mark. The exact commands `💳 ні` and `💸 ні` still work as undo. Phrases such as `💳 не оплачено` or `💸 200 грн за колбу` are notes. A partial refund needs an order that is paid, completed or already refunded, and not cancelled, and cannot exceed the total; an amount equal to the total is a full refund. A full refund works in any status. Editing a comment never runs a payment command. The first line of the post shows `💳 оплачено`, `💸 гроші повернуто` or `💸 повернено 200 грн`. Cancelling a paid order gets a reminder to return the money. The marks live in `paid`, `refund` and `refundAmount` of the order, are read-only in the admin panel and are dropped from every create or update request.

Send the shop’s total delivery cost for an uncollected order as a separate comment, for example `↩️ 180 грн`. Use whole hryvnias from 1 to 10,000. For two parcels, send the combined cost. Clear it with `↩️↩️`. The exact older command `↩️ ні` still works. Send any explanation separately. The bot treats `↩️ 180 грн не забрав` as a note and leaves the amount unchanged. Editing a comment cannot set or clear the cost.

Only group administrators can record this staff expense. It works in any status and leaves buyer payments, history, contents checks, proposals, items and tracking unchanged. The latest command wins even if Telegram delivers an older one later. A cost entry cannot block a delayed cancellation. The post header shows `↩️ доставка назад 180 грн` after the payment marks. A long header can shorten this to `↩️ 180 грн`, trim the author and omit the time or older payment details to keep the current action and proposal visible. Cancelling a shipped order prompts staff for the cost if none is recorded.

The order keeps `deliveryLoss` through status changes. The admin panel shows the amount read-only. `deliveryLossMessageId` prevents duplicate and out-of-order changes. `deliveryLossChangedAt` brings the order into nightly reconciliation even if the comment has been deleted. The admin form, list and search omit both fields, as do public REST and GraphQL responses. Administrators can still read them through the Content Manager API or MCP. Create and update requests cannot set any of the three fields.

For `🛒`, use the first number in the last part of the product URL. For example, `/67001-bamboo` gives the catalog article `67001` (`odId`). Separate articles with commas. A space alone is ambiguous. Each addition accepts up to 20 entries and 20 units per product in total. If any entry is invalid, unavailable or matches multiple published products, the whole request fails. Translations of one product count as a single match.

Both articles and links include translations with a missing article number in price and stock checks. If the bot says the catalog changed during a check, it left the order intact. Verify the products in the store and send the command again.

An article list can look like a 14-digit waybill even if you use `*` for quantities. The bot hides these lists and adds nothing. Send a new comment with `✖️` and the quantity after each article, even for one unit. For example, use `🛒 67001 ✖️ 1, 67002 ✖️ 1, 7001 ✖️ 1`.

To select a specific variant, use `➕ <product URL>` or `➕ <product URL> ✖️ 2` with its full store link. Leave a space before the multiplier. A product slug ending in Latin or Cyrillic `x`, with or without digits, must match the catalog exactly. Separate links with spaces, commas or semicolons. Keep links, article numbers and position numbers in separate commands.

If a query or fragment ends in what looks like a quantity, such as `?view=1x2` or `#detailsx2`, add a separate quantity even for one unit (`✖️ 1`). Otherwise the bot rejects the whole list. Campaign dimensions such as `?utm_content=300x250` work as usual.

For legacy orders, an exact link also works for a published product with no article number. If two products share the same URL key, check the duplicates in Strapi before trying again.

Several positions fit in one comment (`➖ 1 3 х2`). If any position is unknown, already removed or asks for more than is left, nothing changes and the reply lists the problems. A removal of everything that is left cancels the order instead, as `❌` for `➖` and as `🚫` for `🚫`, and the reply says so. `❌` or `🚫` on an order that is already cancelled only changes its reason; stock does not move, and the reply says so. Item commands need an order that is not cancelled. A successful item command gets 👍 and a reply with the changed positions and the new total; the order posts strike out removed positions, show reduced quantities and the new totals. Every item change is stored as an `order-change` record with the position, quantity, reason, author, comment and stock effect (a removal that empties the order becomes a cancel and writes none), and the original items are kept in `originalItems`. When `🚫` sets a product to 0, its line in the reply ends with "(на сайті було N)" when the product had N > 0 on the site, and the `order-change` record keeps that number in `stockBefore`, so the stock can be put back by hand if the command was a mistake. When no product matches a line, its stock is not changed and the reply names the line so stock can be fixed by hand. Edits of a comment never run an item command, and a redelivered comment is applied once.

A product set to 0 by `🚫` keeps a restock hold for seven days in `restockHeldUntil`. Supplier watch keeps its stock at zero during the hold and shows the hold in the MCP report. Any stock change made by hand in the admin panel ends the hold.

Known limits:

- The oldest copy controls the layout and pin. Other copies can supply consistent position data
  but can keep their original text. New posts carry a private versioned snapshot of the displayed
  lines. A delivery ID alone says nothing about the availability of a snapshot. Old text-only posts
  still work where the lines can be matched.
- Before the first item change the original lines must match. Afterwards a corrected name can keep
  the same position, identifiers, price, discount and quantity. A changed product ID in a structured
  post requires proof that both IDs refer to the same product. A missing original or a substitution
  blocks positional stock and parcel changes. A cancelled order rejects item commands.
- An earlier supplier removal can touch a different line of the same product if a later removal
  already consumed it and all variants still have zero stock and base stock under an active hold.
  The earlier command leaves that hold intact. Replenishment, a conflicting change or losing the
  last remaining line prevents this exception.
- The admin form sends changed fields. Status, reason and item edits include the original status,
  timestamp and cancellation reason. On HTTP 409, reload and compare the current order before
  editing again. Renaming a buyer leaves a concurrent status or reason alone. Reload old forms
  after upgrading. Editing lines of a cancelled order can invalidate later positional commands.
- The hold ends after seven days even when the supplier site still lists the product wrongly.
- Analytics outside Strapi (Google Analytics) keep the original purchase.

### Nova Poshta tracking

The Strapi HTTP process checks open orders at startup and every 15 minutes when polling is enabled. Private tracking tables live outside the public order schema. Telegram commands work with polling disabled. Only `live` mode sends shipment warnings and accepts button decisions.

**Manual status commands take priority.** An administrator can ship an order with `📦` alone or complete it with `✅` alone. A note such as `📦 відправлено о 14:30` leaves both the status and any open address question unchanged. The usual stock, payment and report rules apply. Shipping leaves an open question actionable. Completion or cancellation invalidates the buttons. A manual status never approves the address or records a carrier receipt.

In live mode, after a successful command the bot gives 👍 and attempts one reminder for the first applicable issue in this order. It checks for a conflicting name or phone, a deleted waybill, a waybill created before the order, a delivery mismatch, a redirect on hold, an unanswered address question and a reserved slot awaiting a replacement. This also applies to a repeated status on an active order. A lost reminder does not undo the command. Telegram redelivery sends no second reminder.

A standalone `📦` can reopen a completed or cancelled order. The bot includes the reminder if an issue remains. Repeating `✅` on a completed order sends no reminder. The order lock protects the decision, including a refusal. Replaying the message after reopening cannot apply a rejected command. Temporary failures remain retryable.

| Server setting | Effect |
| --- | --- |
| `ORDER_TRACKING_MODE=off` | Default. No carrier calls or automatic transitions. Expired command payloads are cleared in every mode. Replay markers remain. |
| `ORDER_TRACKING_NOVA_API_KEY` | Private Strapi secret for `TrackingDocument.getStatusDocuments`. Use a dedicated server key. Never expose it to the storefront or print requests and responses. |
| `ORDER_TRACKING_MODE=dry-run` | Sends registered numbers and the normalized recipient phone to Nova Poshta. Logs aggregate predictions only. The fixed counters `stages` and `identities` count parcels. Each affected order contributes its highest-priority issue to `problems`. No order IDs, personal data, external codes or error texts appear in these counts. Leaves evidence, orders, stock, reports and Telegram untouched. |
| `ORDER_TRACKING_MODE=live` | Requires the key and `ORDER_TRACKING_VERIFIED=own-and-partner`. Missing credentials, missing confirmation or an unknown mode disable polling. |

Keep live mode disabled until an authorized operator checks both shop and partner responses against known shipment histories. Include a cash-on-delivery shipment from each source. Confirm the date formats, direct shipment fields, masked and missing recipient data, settlement names and branch numbers, collection, refusals, returns and linked money transfers. Compare dry-run totals on a controlled set. Set the verification flag only after both checks pass. To stop automatic writes, set the mode to `off` and restart Strapi.

#### Shipment commands

Send one command per parcel under the order. Use a 14-digit waybill number and the final parcel count. An older order without a status stays in the active list. Set an active status before registering its first number. A missing slot blocks automatic shipping and completion. Each registration takes one message. Sending another `📦` alone would mark the order shipped manually.

The numbers below are examples. Telegram group members can read tracking comments.

| Action | Example |
| --- | --- |
| Register one parcel | `📦20450000000001` |
| Register the second of three parcels, including its order positions | `📦 2/3 20450000000001: 1-3, 7` |
| Replace the second waybill | `📦🔁 2/3 20450000000002` |
| Remove the second waybill | `📦➖ 2` |
| Change the expected parcel count to three | `📦🔢 3` |
| Confirm the recipient after a manual check | `📦🔍 2 20450000000001` |
| Resume automatic tracking | `📦▶️` |
| Confirm the proposed change | `📦👍 000000000000123` |

When the bot asks for confirmation, check the proposed change and copy the entire last line, including all 15 digits and any leading zeros. The same administrator must send that line as a new comment under the same order within ten minutes. A code works once and expires if the order status, recipient or shipment changes. A reaction, a lone `👍` or digits alone cannot confirm anything. Telegram identifies anonymous administrators by the sending chat, so those posting as the same chat share one identity.

Spaces between the two emoji and standard presentation selectors are optional. The first digit can follow `🔁`, `➖`, `🔢`, `🔍` or `👍` directly. Keep a space before the waybill in `📦🔁2/3 20450000000002` and `📦🔍2 20450000000001`. The exact older commands `📦 replace`, `📦 remove`, `📦 total`, `📦 verify`, `📦 resume` and `📦 confirm <12 hex digits>` still work with their original arguments, as does the optional `ТТН` label before a waybill. The 15 decimal digits represent the same unsigned 48-bit code stored as 12 hexadecimal digits. Both forms use the original deadline.

Removing the last number or reducing the total clears tracking when no registered number or reserved replacement slot remains.

To list the order positions in a parcel, append a colon and the numbers from the order post, as in `📦 1/2 <number>: 1-4, 7`. Separate numbers or ranges with commas or spaces. Use `-` or `–` for a range. Positions must be between 1 and 99 and have a positive quantity. Each position belongs to at most one parcel in the order. Repeat the same slot and number to add its first list immediately. Repeating the same list leaves it unchanged. Changing the list requires confirmation with `📦👍` and the code. A confirmed `📦🔁 2/3 <number>: 5,7` replaces the list along with the number. Omit the list to keep the slot's positions. Removing a slot also releases its positions, including when you reduce the total.

#### Address checks in the order discussion

`Зареєстровано ТТН` confirms that the number was saved. Registration alone does not ship the order. Automatic shipping requires fresh carrier evidence of acceptance or collection for every parcel, with the recipient and destination checks satisfied and tracking active. Automatic completion requires full collection. In live mode a new or replaced number gets a carrier check immediately after commit. Scheduled checks and carrier notifications also cover older numbers. For a separate recipient the bot checks that person’s name and phone. It compares the recipient's town, region and branch or locker with the order. A transit location or a missing field alone cannot establish a change. If the carrier confirms a difference but the delivery point is incomplete, the bot sends one warning without buttons. It asks for a decision once it can show the disputed details.

If only the pinned list shows a delivery mismatch and the order's pickup point is unclear, correct `department` in Strapi and wait for the next direct check from Nova Poshta.

For a different delivery point, the bot replies to the tracking comment or replacement proposal. For an older number without a comment, or if Telegram reports the comment missing, it uses the verified root of the same order discussion. Without a verified discussion it waits. The question gives the order, parcel, last four digits of the waybill and the known delivery points. It omits street addresses, names and phone numbers. Check the recipient with the sender if Nova Poshta has hidden any details.

Any current administrator of the linked group can answer on the original bot message. The bot checks membership, the author, group, order thread and current shipment before accepting the first valid click. Only the buttons can answer an address question. The ten-minute limit for `📦👍` does not apply to them. While the question is open, polling continues but automatic shipping and completion wait. Typed answers, reactions and repeated clicks have no effect. The bot records who answered and when, then replaces the buttons with the result.

- **Так, клієнт змінив адресу** confirms that this is the client's waybill and the client agreed to the displayed point. This also covers hidden recipient details for that change. The bot preserves the order address and never requests a reroute. It asks Nova Poshta again. Only a fresh direct response for that number and point can establish acceptance or collection. This decision cannot approve a basket change or release a contents check. An earlier lookup or a missing disputed field cannot do so. Another change of point needs a new decision. Changing the recipient, removing or replacing the number, or closing and reopening the order invalidates the old approval.
- **Ні, замінити ТТН** immediately removes that number. The slot, expected count and active item positions stay reserved, even for the only parcel (`0/1`). A confirmed parcel count change updates the example in the rejection message for a slot that stays reserved. Send a different number with `📦 <number>` or `📦 2/3 <number>` for that slot. For a packed order the replacement keeps the original physical parcel, even if another parcel has the same positions. The bot checks the new number from scratch. If the rejection was a mistake, use `📦➖ <slot>` (`📦➖ 1` for the only parcel) and confirm the removal before registering the original number again. This releases the slot's positions. Other parcels keep their assignments and receipts.

If you repack after rejecting a number, settle any price change with the buyer, check the contents again and resolve any outstanding payment or refund. For a single parcel with the same goods and quantities, send the new waybill directly. If the parcel count or contents changed, or the bot cannot verify the match, use the exact `📦➖` command in its reply. Confirm the release of that reserved slot, then register the new waybill against the current packing. A confirmation issued before repacking expires when the packing changes.

A conflicting phone or name blocks address approval even after an earlier agreement. The bot names the conflicting fields without displaying their values. Replace a wrong waybill, or correct the recipient in Strapi and wait for fresh direct evidence covering the conflicting fields. Hiding a field or sending a later match for an unchanged recipient cannot clear the conflict. Deleted waybills and those created before the order get a replacement notice without buttons.

Keep the private `order_shipment_reviews` table across restarts. The refresh worker retries failed sends and edits with backoff. A lost reply from Telegram can leave an extra message without buttons. The bot adds buttons only after verifying the sender, group and either the order thread or the exact reply target. Only the saved message can accept a decision. If that message disappears before the keyboard is attached, the bot tries one replacement. A second disappearance or a contradictory send receipt stops that delivery and leaves the problem unresolved. Check the discussion and the pinned list. A missing final edit target is retired. After a keyboard edit with an uncertain result, including a timeout or server error, the worker can reapply the saved result after a minute, with up to three repair attempts. Stale buttons cannot change a decision.

Before rolling back to a CMS version without the shipment review content type, pause tracking and command processing. Back up the private `order_shipment_reviews` table and reconcile open questions, saved decisions and reserved replacement slots with the affected orders. Strapi can drop the table when the older version starts.

#### Recipient verification and automatic status changes

Check the recipient of the direct shipment independently. For the second parcel, send `📦🔍 2 <number>` and confirm the proposal. This confirms only the recipient for that number. It cannot resolve a different address or override a conflict. Each name token can match only once. Common settlement prefixes with or without a dot are ignored. The bot compares regions when both addresses explicitly name one.

Without explicit approval of a changed delivery point, a missing or compatible masked phone requires review. Compatible initials or masked names require manual confirmation or a later exact match for the masked field. Recognized spelling variants and transliterations require an exact recipient phone and manual review.

The recipient can name a trusted person to collect the parcel in the Nova Poshta app. The bot ignores `TrusteeRecipientPhone` and checks `PhoneRecipient` against the order phone to establish identity.

Forward changes between processing, confirmed and shipped keep tracking active, including standalone 👌 and 📦. A backstep, reopening a closed order or a missing or inconsistent status stamp pauses automatic transitions. Later forward commands, slot edits and recipient verification preserve the pause. To resume an open tracked order, send `📦▶️` and then the bot’s `📦👍` line. This keeps all numbers and waits for fresh carrier evidence. Repeating a number without a position list or repeating a count has no effect.

The bot rejects new position lists if the order lines no longer match the published post. When an order leaves the cancelled status, it keeps stored lists only if the items have never changed and still match the post. Otherwise the bot clears the lists and you must send them again. Waybill numbers and recorded receipts stay in place.

One sequential request per order covers at most 99 numbers, with a ten-second timeout and a 2 MiB response limit. Each automatic transition requires a single successful response covering every slot from 1 through N. The poller checks `Number`, the creation time against the order, and `PhoneRecipient` against the order phone. It checks available recipient names, city and branch for conflicts. The request phone, a masked phone and the sender phone cannot establish identity on their own. Dates are interpreted in Kyiv time to the second. Unknown formats and ambiguous times require review.

The bot takes `StatusCode` from a fresh `TrackingDocument.getStatusDocuments` row for the registered `Number`. A notification only requests that lookup. Codes must be integers or their exact decimal strings. The optional `Status` text cannot supply a missing code, date, address or payment. New wording, language, punctuation and missing or blank descriptions are fine. A non-null description of the wrong type is malformed.

- Code 1 means the label exists. Codes 4–8, 41 and 101 count as carrier acceptance unless a collection time contradicts them. The order ships once all parcels are accepted or collected. Transit locations and estimated dates play no part. On code 6, a different number in the delivery branch clause holds that observation. The bot compares it with the carrier's destination number, falling back to the approved or ordered point. The clause alone cannot establish a destination or trigger an address question.
- Codes 9–11 require a valid `RecipientDateTime` strictly after waybill creation and no later than the check. Only full collection completes an order. A money transfer note cannot establish whether anyone was paid. The [tracking field reference](https://pkg.go.dev/github.com/RomaBilka/parcel-tracking/pkg/determine-delivery/carriers/np) distinguishes collection from branch arrival. See also [Nova Poshta's return linkage](https://novaposhta.ua/additional-services/easy-return/).
- Direct evidence requires both `OwnerDocumentType` and `LastCreatedOnTheBasisDocumentType` to be present and empty. Ambiguous links, redelivery or cash-on-delivery fields and unsuccessful delivery attempts produce `linked`. An empty `UndeliveryReasons` array alone does not mark a parcel as `linked`. Code 106 stays `linked` even with return or redirect wording. Independent return evidence still blocks the number. Both transitions wait for a fresh direct response.
- Some explicit contradictions produce `linked` for that poll only. These include a pending or denied handoff, a partial shipment, a refusal or a return. For collection they also include non-receipt, pickup still pending or collection by the sender. These checks cover known statements and may miss other phrasings. On their own they cannot erase a previous receipt, recipient confirmation or address approval. A later direct check can resolve the uncertainty.
- Code 104 or the standalone message `Переадресовано` on a direct waybill prompts a check of the current delivery point. A negated or incidental mention has no effect. If the new point is unknown, check the number while polling continues. Once Nova Poshta identifies a different point on that number, the bot can ask for approval, including on a `Redirecting` record. Repeating the redirect for the approved point neither asks again nor proves acceptance or collection. Wait for a fresh direct status matching the approved point. An edit to the recipient or address invalidates approval. Even if the edited address now matches the rerouted parcel, automatic status changes can remain paused. The bot never follows a linked number automatically.
- Refusal codes 102 and 103, return code 105, structured return evidence (including partial returns), deletion and waybills predating the order remain blocked on later polls. Previously recorded blocks remain in force after address approval or `📦▶️`.

Carrier calls run outside the order lock. Each status transition checks the previous status and timestamp under the same order lock, invalidates pending confirmation codes and advances or clears the tracking stamp. An in-flight poll must still match its original claim, status stamp, order, recipient and complete shipment snapshot. Temporary errors retry on the next sweep. An administrator can answer a pending address question during a carrier outage. Automatic updates wait for fresh evidence. Status changes use the normal stock lifecycle, Telegram header refresh and sheet paid rule. The next live sweep repairs missed header updates, including completed orders.

In `live` mode the report counts each collected parcel independently. Direct codes 9–11 with valid collection times and a matching or verified recipient establish receipt even if another slot is missing, another parcel has a problem or automatic transitions are paused. A disputed parcel contributes no cash. After approval the carrier must also confirm the agreed point. A missing response or a failed poll preserves an established receipt. For orders without an agreed price snapshot, a blocking state, replacing or removing the number, dropping its slot or changing the recipient stops that parcel from contributing cash. [Orders with an agreed price snapshot](#orders-with-an-agreed-price-snapshot) keep recorded receipts. Changes to receipts or parcel positions queue a report after commit. Automatic completion still requires fresh evidence for all parcels in one poll.

After a transition rolls back, the worker repeats the same checks under the order lock before recording a warning and keeping proven receipts for the report. The active list shows `Не вдалося змінити статус` for that recipient and tracking state. The next successful reconciliation clears the warning. A changed recipient, status or parcel set invalidates it. The warning carries no carrier response or exception text.

`readTrackingProgress(strapi, orderIds, now = Date.now())` in `src/order-tracking/progress.js` returns a map from numeric order IDs to `{ total, registered, accepted, delivered, problem }`. In live mode it can also include slot lists `address`, `checking`, `replacement`, `mismatchSlots` and the flag `identity`. A reserved slot counts toward `total` only. Accepted includes delivered. Untracked orders have zero counts. Deleted orders are omitted. No personal data or waybill numbers are exposed. A failed automatic transition overrides all slot problems. Otherwise the first applicable code in the exported `PROBLEM_PRIORITY` wins across all slots and the order itself, or `null` if none applies.

1. `transition`
2. `refused`, `return`, `redirected`, `deleted`, `old`, `mismatch`
3. `linked`, `slots`, `verify`, `manual`
4. `unknown`, `stale`, `retry`

#### Carrier notifications

Set `ORDER_TRACKING_WEBHOOK_SECRET` to a private string of 32–600 ASCII letters and digits. Notifications require verified `live` mode and an HTTPS `ORDER_TELEGRAM_PUBLIC_URL` pointing to Strapi. The bot maintains one Nova Post `numbers` subscription for `POST /api/order-tracking/webhook` and keeps its waybill list in sync with open orders. Nova Post sends the secret in `X-NP-Key`.

A notification triggers the normal `getStatusDocuments` check for every parcel in the order. Only that response can establish delivery or change the order. A failed check, a code mismatch or conflicting latest codes schedule one more check after 60 seconds. A new mismatch or failure restarts that timer. Notification checks never replace the sweep.

An order moves to a daily sweep, on the first run after 00:00 UTC, once every parcel has sent a notification with one clear latest status code and a regular sweep has then seen the same codes, with a normal status for the current recipient. Each notification, each carrier check and a lost subscription put the order back on the 15-minute sweep until a regular sweep confirms it again, so a failed, stale or interrupted check is repeated within 15 minutes. The same holds for a parcel that has not sent a notification yet, a missing or unclear carrier answer, an edited recipient, and all orders while notifications are off. The daily sweep exists to catch a notification the carrier never sent.

The route records a notification under the order lock before it answers. A carrier answer requested before that moment is discarded, and the check that follows the notification asks again. If the notification cannot be saved, the route returns HTTP 503 so the carrier can repeat it, and the check still runs. A notification older than the recorded one, or a repeat of it, leaves the recorded status as it is. The active list treats the evidence of an order on the daily sweep as current for two days instead of 30 minutes. In live mode `📦🔍` asks the carrier before it answers and refuses unless that check finished.

Every 15 minutes the bot also retries unconfirmed additions, including numbers the carrier refuses or already has. The bot retries unconfirmed removals too. If the order reopens, it requests the number again. On shutdown it finishes the current push request (10-second timeout) and saves the result before stopping.

Clearing the secret disables notifications and makes the route return HTTP 503. The subscription stays in place. In live mode, a nonempty secret with an invalid format or an unusable public URL triggers a startup warning.

### Storefront settings

The storefront posts the orders and needs `ORDER_TELEGRAM_BOT_TOKEN` and `ORDER_TELEGRAM_CHANNEL_ID` with the same values. Without them orders are still accepted and are sent once the variables are set.

The existing storefront `API_TOKEN` must be a **Custom** Strapi token. For V2 orders, both
`GET /api/cron/notify-orders` and `POST /api/cron/repost-orders` require `api::order.order.find`
and `api::order.order.claimNotification` for the GraphQL lookup. Full access tokens cannot
retrieve these orders. Senders use `claimNotification` for claims and receipts at
`POST /api/orders/:id/claim-notification`. Keep `api::order.order.markNotified` for older
senders that still register batches at `POST /api/orders/:id/mark-notified`.
Check [both delivery paths](CUSTOMER_ACCOUNT.md#open-in-stages) before enabling the portal.
The scheduled `/api/cron/notify-orders` sweep runs at 06:00 UTC.
Check its counts and storefront logs. A failed sweep returns HTTP 502. Check for missing credentials
or a skipped sweep even if the request succeeded.

### Recover a delivery

Use `POST /api/cron/repost-orders` on the storefront with `Authorization: Bearer <CRON_SECRET>`
and `{"ids":["<documentId>"]}`. The route accepts up to ten distinct document IDs. Check each
entry in `results`. It skips posted orders. Only eligible open orders start a new copy. A started
multipart delivery can finish after the status changes, using its saved parts. The CMS records
confirmed message IDs privately and can finish registration after a lost answer.

| Result | Operator action |
| --- | --- |
| `CLAIMED` | Another sender holds the order. Wait for the two-minute lease to end and check again. |
| `LOOKUP`, `CLAIM`, `SEND`, `INCOMPLETE`, `TIME` | Check connectivity, credentials and logs, then repeat the request. The sender keeps confirmed parts and stops at any uncertain part. |
| `MARK` | Keep every listed message in the channel. Record its ID and part. Repeat the request to finish registration or obtain an `UNCERTAIN` result. |
| `UNCERTAIN` | Compare the order number, part number, sender and content in the channel with the pending delivery. Follow the procedure below. |
| `DATA`, `NOT_RESERVED` | Check the stored order and its reservation before correcting data. |
| `CONFLICT` | Check the original channel messages and stored copies. Resolve conflicting IDs, parts or decisions before retrying. Never clear a claim to force a new send. |

For `UNCERTAIN`, pass exactly one document ID and the returned `part` and `attempt`. For example,
if part 2 exists as message 12345, the body has this shape.

```json
{"ids":["<documentId>"],"resolve":{"part":2,"attempt":"<attempt>","messageId":12345}}
```

Use `"messageId":null` **only after confirming the part is absent**. That decision permits a new
send. If unsure, leave it pending. A late forward can still confirm a part. Repeat the same decision
after a lost response. A stale attempt or conflicting message needs another channel check.

### Sender protocol and deployment

Use `POST /api/orders/:id/claim-notification` for the initial claim and every part outcome.
Use the numeric order ID in the path. Each request has a top-level `delivery` object with
`"version":1` and the same `owner` for that sender (13-digit millisecond timestamp, hyphen, UUID).
The other fields inside `delivery` depend on what happened.

| Request | Additional fields inside `delivery` |
| --- | --- |
| Claim | Supply `parts` to start a delivery. Each part has `text` and an optional `snapshot`. Omit `parts` to resume only. A repost sets `repost` to `true` and can include the verified `resolve` decision above. |
| Telegram confirmed the message | Send `"outcome":"sent"`, the delivery `id` and `part` from the step, Telegram's `messageId` and the boolean `more`. |
| The message may be in the channel | Send `"outcome":"unknown"`, `id`, `part` and `more`. Omit `messageId`. Use this for a timeout, an HTTP 5xx or an unreadable Telegram reply. |
| The sender knows it did not post this part | Send only `"outcome":"not-sent"` alongside `version` and `owner` if the request never went out or Telegram returned `"ok":false` with a status below 500. This also releases a lost claim if the sender never tried to post. |

Set `more` to `true` only if there is time for another part. Read `data.delivery.state` after
each call. Only `next` authorizes sending the returned `text` for that `part` of `total`. Keep
the `attempt` for verification. If a receipt response is lost, retry the receipt with the same
owner. Do not post the message again.

For `busy`, wait for the two-minute lease to expire. For `uncertain`, check the channel and
follow the `UNCERTAIN` procedure above. A lost claim followed by a lost release can also leave
a part uncertain. Its automatic forward can confirm it. Stop on `done` (registered) or `none`
(nothing to send). A `paused` response gives the sender no further part. Earlier parts may
already be in the channel.

Legacy senders claim without a `delivery` object and register the entire batch at
`POST /api/orders/:id/mark-notified` with `{"posts":[{"messageId":12345,"text":"<full post>"}]}`.
An empty body or `{}` on that route silences the order and retains any started delivery.
Never send versioned outcomes there. An older CMS can silence the order on any call to that route.

Keep the private `notifyDelivery` state until registration. Empty parts can remember a cancelled
claim without starting a delivery. The CMS remembers ten released senders individually in
`released`, then summarizes earlier cancellations in `releasedThrough`, `releasedAhead` and
`releasedUntimed`. Clock drift or old owners without a timestamp can pause an unrelated attempt
on that order. If the sender reports `INCOMPLETE`, check clocks, use a current sender and retry later.

Every original part must have the exact second line `№ <numeric order id>`, or
`№ <numeric order id> (k/n)` for multiple parts. HTTP rejects malformed marks with 400. Stored
copies with ambiguous, incomplete or contradictory evidence cause 409 during recovery. Compare
all copies and their order with the channel before an authorized operator repairs links or
confirms missing dates manually. Two complementary partial copies without delivery IDs can look
like one complete copy. Before release, count historic posts with missing or inconsistent second
lines and check those orders against the channel.

Deploy the CMS first and the storefront second. An older CMS cannot give a new sender a delivery
step. Before rollback, pause new sends, finish or reconcile outstanding parts and drain comment
and refresh work. Preserve the private tables, keys and fields. Roll back the storefront first,
then the CMS. Old workers can resend a whole order if they encounter an unfinished delivery.
Follow the polling bot drain procedure above at both deployment boundaries.

## Purchase-price promo codes

Deploy Strapi first, then the storefront and all notification workers. The server token for
`POST /api/orders/promo-quote` needs both `api::order.order.create` and
`api::promocode.promocode.find`. Keep the token server-side. Wait for old senders to drain,
check the report assumptions below and verify quote, confirmation and a Telegram edit in an
isolated environment before enabling a code. The private `usePurchasePrice` switch defaults
to off. Enabling it requires a separate, authorized publication of that promo code. Existing
codes keep their percentage behavior. A positive use count is checked but never decremented.

The server verifies the quote again at checkout. Eligible products sell at the agreed unit
price in kopiykas without a further discount. Items with no usable cost and items outside the
selected categories keep their ordinary pricing and rounding. The buyer
pays `ORDER_REPORT_PACKING_FEE` once if any active at-cost line ships from Kalyanchik. The rate
defaults to 20 UAH and zero disables it. The order freezes the category scope and rate in
`promoTerms`. Each stored line carries `promoPricing` with its status and applicable rate.
Removing the last qualifying line drops the charge. Restoring it brings back the same price
and fee. An addition uses the frozen terms and the new item's current pricing and supplier.
Items with confirmed promo prices stay locked after cancellation. If restoration cannot identify
a product, check its catalog mapping before trying again.

Receipt `value` is the payable UAH total, including any positive `packing` amount shown
separately. Only products appear in `items`. Telegram display snapshots use version 2 for these
orders, including those with no charge. They record each line's pricing and the summary fee.
The delivery protocol stays at version 1. Ordinary orders keep version 1 snapshots or their
historical text-only format. A rollback must preserve stored pricing and snapshots and keep
compatible readers for orders already placed. Refund rules and whole-UAH partial refund input
are unchanged.

## Orders with an agreed price snapshot

The order sidebar requires `admin::customer-account.payments` and permission to read
`order`, `orderStatus`, `paid` and `refund` on this order. Keep the Strapi order portal
enabled with a valid index configuration. Staff can still settle orders during an
[account pause](CUSTOMER_ACCOUNT.md#pause-and-recover). Save other edits first.
The sidebar records payments, refunds and expenses made outside Strapi. It never moves funds.

- Enter a payment or refund as the **new amount** in UAH. The optional packing portion is
  part of the refund. An excess payment after a price cut is returned first. The packing
  expense field replaces the actual total paid by the shop, including zero.
- Before dispatch, leave the packing portion blank when returning a partial cash-on-delivery
  advance, even in several transfers. To credit goods or packing instead, enter the packing
  portion explicitly. Enter **0** for goods alone.
- Once staff have marked the order shipped or completed, or the carrier has accepted even
  one parcel, a blank field credits goods first, then packing. A live report of transit
  or delivery counts for this rule while a missing or masked phone awaits verification.
  It does not confirm the recipient or payment. The rule still applies after a tracking
  number changes or tracking stops. The 💸 reply shows how much was recorded
  for goods, packing, an advance or an overpayment. Check the breakdown before recording
  another payment.
- A recent carrier scan can suggest movement while the carrier status remains
  `linked` or `unknown`. For a partial transfer or cash-on-delivery payment, check
  the two balances in the sidebar. With UAH 450 received on a UAH 1,402 order,
  refunding UAH 450 for goods leaves UAH 952 to collect. Returning the advance
  leaves UAH 1,402 to collect. Choose the reason and confirm the amount.
  You can include packing in a goods refund.
- In Telegram, send 💸 with the cumulative amount, or 💸 alone for the money still
  held. If a choice is needed, the bot shows the two balances without posting a
  refund. Copy the line starting with `💸🛒` for goods or `💸💳` for an advance.
  Keep the space and all 20 digits, including leading zeroes. Send the line alone
  in the same discussion from the personal admin account that requested the refund.
  If you posted as the group or channel, repeat the original 💸 command from your
  personal account. Older prompts with `💸 goods #…` or `💸 advance #…` still work
  for their original personal account until the order revision changes.
  To correct a mistake, `💸↩️` reverses all refund records. Re-enter each actual
  refund in the sidebar. The ledger keeps the original choice and the reversal.
- Completing an order manually (✅) records its status only. Check the actual receipts
  before marking the remaining amount with 💳. Use the sidebar for a partial payment.
  The buyer sees that payment is being checked until reconciliation. A verified carrier
  receipt counts automatically only for an explicit cash-on-delivery order. Transfers
  and orders with no payment method still require staff verification.
- To correct the number on the same parcel, use `📦🔁 2/3 <number>`. Using `📦➖`
  and adding a new number can leave the original shipment pending reconciliation.
  Specify the positions when moving a parcel. The service matches known numbers before
  using the slot. If the old and new numbers are both active, it tracks two parcels.
  When moving an item, list it on the new parcel. Adding the former number back
  without a list preserves only the items still assigned to it. For example, if you
  move item 2 out of a parcel containing items 2 and 3, receiving that parcel counts
  only item 3. List item 2 on the original parcel again if you move it back.
  Correct a mistaken list before delivery. Adding items to a recorded receipt leaves
  any payment difference for staff to verify.
- For cash on delivery, each parcel counts once, after allowing for advances and goods
  already received. If all labels list positions, only those goods count. Otherwise,
  delivery of all active parcels can cover the full order unless a missing shipment
  casts doubt on what arrived. If a parcel moved or returned without a list, check
  its contents even if another parcel now lists all its previously assigned items.
  This also applies after a recipient correction, outage or unknown status. Earlier
  tracking history cannot confirm delivery to the current recipient.
- You can discard an unused empty label. If you remove one of several labels with
  assigned goods, record where those goods went, even before the first scan. Only items
  still in the agreed order count. Check missing goods, reshipments and payment
  differences against the receipts, even on completed orders. Do not request payment
  for undelivered goods.
- The staff commands have cumulative semantics. 💳 confirms the unpaid part of an agreed
  sale, 💸 with a whole-UAH amount marks the cumulative refund, and 💸 alone returns the
  remaining money held. Repeating a mark leaves the ledger unchanged. A goods or packing
  refund never authorizes another collection. A confirmed price increase can create a
  new balance. Cancellation sets the target to zero. After reopening, record only money
  actually received again, excluding any earlier goods and packing refunds.
- To correct a mistaken entry, reverse the recorded refunds first, then payments if needed,
  and enter the right amounts. Reversals remain in the audit trail. After a lost response
  or a conflicting edit, reload and check the latest totals before entering another amount.
- Estimated or unknown prices block payment and manual dispatch. See
  [packing and buyer decisions](CUSTOMER_ACCOUNT.md#pack-and-settle-an-order).
  A retry returns the original checkout receipt even after an amendment. Purchase
  analytics are best effort. After the first final amount, the original buyer can
  trigger a deduplicated event. A later price change leaves that amount and opaque
  transaction ID intact. Refunds have separate internal event IDs. Keep customer,
  staff and procurement data out of events. Reconcile against orders and payments.
- On cancellation before agreement, G and AG stay blank. Z retains any recorded
  packing expense and AB shows its effect on margin. Both stay blank when the cost is unknown.
  If the buyer had agreed to a price, G and AG keep that agreement even when a
  later packing proposal was still open. Cancellation creates no receipt of funds.
  After removal of the last personal at-cost item, [check for a missing shop expense](CUSTOMER_ACCOUNT.md#reconcile-the-report).

### Approving a report layout for agreed prices

Leave `ORDER_REPORT_PRICING_LAYOUT` unset until the owner has reviewed a separate copy.
The sync refuses to write a priced order without approval. It never installs a new tab,
header or formula for that order. Existing orders without snapshots keep the rules below.

1. Check the entire destination columns for unrelated data. Keep the three tabs and
   base headers in `src/order-report/layout.js`. Reserve income Y for delivery loss
   (`Втрати на доставці, грн`) in every layout. Compare the other headers with
   `src/order-report/pricing-uk.js`. On an old test copy with packing charges in Y,
   first preserve those amounts in a free AG (`Компенсація пакування, грн`) by order.
   Reconcile Y against actual delivery losses before changing its heading. Never
   relabel existing amounts as losses. Leave Z through AF in place and check the
   current titles in W, AB, AE and AF. Legacy rows can share the new W heading.
2. Income G already includes the buyer's packing charge in AG. Z holds the actual
   shop packing expense when recorded, AA the `sale-v1` revision, AB the net margin, AC and AD
   returned goods and packing amounts, AE gross receipts and AF the amounts returned
   for price reductions, cancellations and advances before dispatch. X includes all returns.
   I/T and U/V track the last automatic status and fee so manual overrides survive. Z takes
   priority over U. W shows the margin on the last confirmed contents of received
   parcels once a payment is recorded. Those contents survive label removal and
   disabling tracking. A return deducts the refund once and keeps the cost already
   incurred. W remains available on active orders and after completion while payment
   still needs verification. Use AE minus X for cash retained. For example, with
   all goods delivered and only UAH 450 of UAH 1,402 received by transfer, I shows
   partial payment. W can show UAH 310 of margin while AE stays at UAH 450. Verify
   the remaining UAH 952 against the bank before confirming payment.
3. Position N and O hold the exact unit and line amounts. P tracks the last automatic
   share in J. Check position formulas I, K and L against O and the manual share. Check
   income Q against AB when AA contains a sale revision. Keep unknown margins blank.
   Both AB and W include packing expense and returns. Keep Y out of both margins.
   Verify the [cash formula](#cash-formula-in-income-n1) and both kinds of row on
   the copy before asking the owner to approve the headers and formulas.
4. Read the three header ranges in order (income A1:AG1, positions A1:P1, changes A1:K1)
   with `client.batchGet`, first with default rendering, then with `{ render: "FORMULA" }`.
   Review both results and use `layoutFingerprint(headers, raw)` from the layout module
   for the approved environment value. Use the fingerprint of the exact destination
   reviewed by the owner. The previous A1:AF1 approval cannot authorize writes.
   Every priced sync checks the grid size, headings and both reads before writing.
   A mismatch stops the write. Inspect the destination and restore the approved
   layout or repeat the review before retrying reconciliation.
   The in-memory fixture in `tests/support/priced-sheet.mjs` is for tests only.

## Order report in Google Sheets

The report covers all orders. Orders with a price snapshot require an approved
layout. While the buyer's first final total is pending, sync defers the sale.
A delivery loss during that wait needs only the date in A, order number in B,
document ID in P and loss in Y on the approved layout. Clearing the loss clears Y.
Agreement or cancellation fills in the same row. Without a loss command, a pending
sale makes no sheet requests.

Strapi writes only its own report cells. People and formulas control the rest.
The rules below describe orders without a price snapshot. For priced orders apply the
[approved layout and settlement rules](#approving-a-report-layout-for-agreed-prices),
including the separate treatment of margins and receipts. Code lives in `src/order-report/`.

What is written where:

- `Доходи`, one row per order: A order date (a date serial), B order number (the numeric `id`), D client, E items as `Name ×Q; Name ×Q`, F units, G total, H status, I paid (see below), P `documentId`, S cancel reason (`клієнт відмовився`, `немає у постачальника` or empty), T the paid value Strapi last wrote, U the Kalyanchik packing fee, V the fee Strapi last wrote, W cash for collected parcels (`Каса за отримані посилки, грн`), X a partial refund (`Повернено клієнту, грн`) and Y the delivery loss (`Втрати на доставці, грн`). E, F and G show the current items and total after Telegram commands, the same numbers as the order post.
- `Позиції`, one row per position of the order: A order date, B order number, C product name, D product id (`odId`), E category in Ukrainian, F quantity, G price, H discount %, M row key `<documentId>:<position>`. Positions follow the original items when the order has `originalItems`, so their numbers never shift.
- `Зміни складу`, one row per item change made in Telegram: A date and time, B order number, C position, D product, E product id, F action (`прибрано` / `повернено`), G reason, H quantity, I author, J stock on the site before `🚫` set it to 0, K the `order-change` id. Rows are only appended.

Strapi never writes `Доходи` C, J–O, Q, R or `Позиції` I, K, L (array formulas and the columns people fill), never writes a whole row and never deletes or moves rows. It reads the names and sizes of all sheets, but cell values only of these three, and never writes any other sheet. Values are sent as raw values, so text is never parsed as a formula.

Our share (`Позиції` J, `Наш %`): a product can carry a purchase price (`purchasePrice`, a private field that the public API never returns; set it in the admin panel). When a position's product has one and J of its row is empty, the sync writes the share of the sale price that stays with the shop: `(sale price − purchase price) / sale price × 100`, where the sale price is the unit price after the line discount, rounded down like the storefront does. Only an empty cell is written: a value that is already there, typed by a person or written earlier, is never changed, so a later change of the purchase price does not rewrite past orders (clear the cell to have it written again at the current purchase price). The value saved last in the admin panel counts, published or not. Products without a purchase price leave J for people to fill. To set purchase prices for many products at once, use the MCP tool `set_product_purchase_prices` (up to 200 products by `odId` per call, all or nothing, written to every locale and version without publishing; it needs the update permission on the `purchasePrice` field of products, and shows the previous price only to a token that may read that field). A product form that was open in the admin panel before the tool ran writes its old value back when saved.

Kalyanchik packing fee (`Доходи` U, with V the value Strapi last wrote): Kalyanchik charges a fee for packing every parcel it ships for us. The wanted value of U is `ORDER_REPORT_PACKING_FEE` when the order is not `Скасовано` and at least one product still in it (quantity above 0) ships from Kalyanchik, and empty otherwise, so removing the last Kalyanchik position or cancelling the order clears it. A product ships from Kalyanchik when it is not our own stock and its best-ranked supplier link (ranked like the supplier watch does: lowest supplier `priority`, an unset one counting as 100, then the older supplier, then the older item) belongs to a supplier with the adapter `kalyanchik-opt` or `kalyanchik-retail`. Products without a link get no fee. Like the paid rule, Strapi writes U (and V) only while U is empty or still holds the value in V, so a value typed by a person (0 for an order Kalyanchik did not ship, 40 for two parcels) is kept; to drop the fee type 0, because a cleared cell is filled again. The formula of `Наш дохід з %` (Q) subtracts U, and `У касі` (N) takes Q for paid orders, because the shop resells and only its share reaches the cash.

How a row is found: `Доходи` by `documentId` in P (a row with an empty P by the order number in B and the order date in A), `Позиції` by the key in M, `Зміни складу` by the change id in K. Row numbers are never stored, so rows can be sorted, filtered and inserted by hand. A missing row is written to the first empty row under the data, and the sheet grows when it is full.

For purchase-price orders, income G includes the buyer's agreed packing charge once. An at-cost
product defaults to 0% in an empty share cell J even if the catalog cost has since changed.
Buyer packing has its own report-only position keyed `<documentId>:packing`, with blank product
ID and category, the frozen price, zero discount and 100% initial share. Its quantity is 1
when due and 0 after cancellation or removal of the last qualifying item. The row never
adds a unit to the order or a position to inventory or shipments. Existing J entries are kept.
Check that the owner's formulas aggregate service rows by order even with a blank product ID.
If a manual share on a fractional at-cost line is nonzero, a formula that floors every unit
price can differ from W. The sync leaves all formulas intact.

For partial cash, Strapi subtracts the entire fee in U once, as soon as the customer collects the first Kalyanchik parcel with a positive-quantity position. This includes any manual change to U. Collecting only our own stock incurs no fee. If several parcels come from Kalyanchik, cash can be slightly understated until the order is complete.
It credits the buyer's packing share once upon collection of the first qualifying at-cost
position. This uses the frozen line rate independently of the current supplier and expense in U/V.

The paid rule sets I to `Так` for `Виконано` and `Ні` for `Скасовано` in every mode. In `live` mode an active order (`В обробці`, `Підтверджено` or `Відправлено`) gets `Частково` if at least one collected position still has a positive quantity. Otherwise the default is `Перевірити`. Strapi writes it only when I is empty or still holds the value in T, and then updates T too. A value a person typed (for example `Так` for a prepayment, `Повернення` or `Тест`) is left alone until the person sets I back to the value in T. Rows of the old import have an empty T, so a filled I there is never touched.

Payment commands in Telegram come first, in every mode. A full refund (`💸`) sets I to `Повернення`, even for a cancelled order. `💳` or a partial refund sets it to `Так` until the order is cancelled. Such a mark replaces a value typed by a person once, when T does not hold it yet; what a person types afterwards stays. W is empty while a mark is in force. X holds the amount of a partial refund and is empty after a full refund or a cancellation. Y holds the amount recorded with `↩️` in every status, `Скасовано` included, and is empty when none is recorded.

In `live` mode Strapi calculates W independently of manual edits to I. For each collected position it multiplies the current quantity by the discounted unit price rounded down (the exact agreed price for at-cost items), then multiplies by the numeric share in `Позиції` J divided by 100. A blank J uses the share written in the same sync. A missing or nonnumeric share contributes zero. Strapi rounds the total after packing to two decimal places. It clears W when no collected positions remain or the order closes. In `off` and `dry-run`, an active row with `Частково` in T keeps I, T and W unchanged.

### Cash formula in income N1

The owner maintains N1 in `Доходи`. Strapi never edits it. For each row with an
order number in B, select the amount before delivery loss, then subtract numeric
Y once. A blank Y counts as zero. Keep this subtraction outside every branch,
including the manual override. A negative result is valid.

| Payment status in I | Amount before subtracting Y |
| --- | --- |
| `Так` or `Частково` with a numeric J, including zero | J. Enter the override before delivery loss and after any returns. |
| `Так` without an override | Q. For a priced row Q uses AB. For a legacy row subtract numeric X from Q. |
| `Частково` without an override | Numeric W or zero. Subtract numeric X only on a legacy row. |
| Any other value, including `Ні`, `Повернення` and blank | Zero. |

A sale revision in AA identifies a priced row. X and U have already been accounted
for in its margins. For example, with Y = 180, a priced partial row with W = 310
gives N = 130. A manual J = 121 gives N = −59. A cancelled row with I = `Ні`
gives N = −180. Clearing the loss restores each value before the subtraction.

### Report operations

Removed positions: a position removed with `➖` or `🚫` keeps its row in `Позиції` with quantity 0, a partly removed one shows what is left, and `➕` brings the quantity back. The removal itself is a row in `Зміни складу`.

When it runs:

- After creation, an admin edit or a committed Telegram change to status, items, payment, refund or delivery loss. The write runs after the commit, so a Sheets failure never blocks or rolls back the order, the admin save or the bot reply; it is only logged, without secrets.
- Once a night: from `ORDER_REPORT_RECONCILE_HOUR` (Kyiv time) a check that runs every 15 minutes syncs every order created or updated in the last `ORDER_REPORT_RECONCILE_DAYS` days, and every order whose delivery loss was recorded or cleared in those days: `↩️` leaves the order's update time as it is and keeps its own change time. The window is never shorter than two days, so two runs in a row overlap: a change saved while one run was reading the orders, whose own write to the sheet failed, is still inside the window of the next run. In `live` tracking mode it also checks every active order with a tracking row, even after the last waybill is removed. It processes each order once, oldest first, one at a time with a 1.5 s pause between orders (a service account may make about 60 reads a minute). It runs once per Kyiv day; the day is kept in memory, so a restart after the hour runs it again about a minute after the start. That is harmless because a sync only writes what differs. The job stops on shutdown or after three failures without a successful sync. Incorrect headers on orders without a price snapshot count toward that limit. For example, three such orders that fail on Y1 stop the run. The job reports a rejected pricing layout (`REPORT_LAYOUT`) as a failure in the summary. That rejection and a deferred sale both leave the stop counter unchanged. The job logs a summary at the end. Only the process that serves HTTP runs it.
- By hand: a restart after the reconcile hour runs it once. Or open `npm run strapi -- console` on the server and run `await require("./src/order-report/reconcile").reconcileOrders(strapi)`; it prints `{ total, synced, unchanged, failed, stopped }`.

Environment variables (the feature is off until the first three are set):

- `ORDER_REPORT_SHEET_ID`: the spreadsheet id from its URL (`/spreadsheets/d/<id>/edit`).
- `ORDER_REPORT_CLIENT_EMAIL`: the service account's e-mail.
- `ORDER_REPORT_PRIVATE_KEY`: the service account's private key (`private_key` from its JSON key file).
- `ORDER_REPORT_TIMEOUT_MS`: optional Google API timeout in milliseconds, 1000–120000, 10000 by default.
- `ORDER_REPORT_RECONCILE_HOUR`: optional hour (0–23, Kyiv time) from which the nightly reconcile runs, 4 by default.
- `ORDER_REPORT_RECONCILE_DAYS`: optional window of the nightly reconcile in days, 2–365, 7 by default.
- `ORDER_REPORT_PRICING_LAYOUT` holds the [approved fingerprint](#approving-a-report-layout-for-agreed-prices) for priced orders only.
- `ORDER_REPORT_PACKING_FEE`: optional Kalyanchik packing fee per order in UAH, 0–10000, 20 by default; 0 turns the fee off.

A numeric value outside its range falls back to the default.

Setup:

1. In Google Cloud, create a project (or use an existing one), enable the Google Sheets API and create a service account. Create a JSON key for it. A Google Workspace organisation policy can forbid creating service-account keys; personal Google accounts are not affected.
2. Share the spreadsheet with the service account's e-mail (`client_email` in the JSON file) as an editor.
3. Put `ORDER_REPORT_SHEET_ID`, `ORDER_REPORT_CLIENT_EMAIL` and `ORDER_REPORT_PRIVATE_KEY` into the environment. For the key, paste the `private_key` value from the JSON file without the surrounding quotes, keeping its `\n` sequences; Strapi turns them into line breaks. A key pasted with its quotes, with real line breaks or with Windows line endings (`\r\n`) works too. Changing an environment variable on the host restarts the service.

For an order without a price snapshot, the first sync checks the headers of `Доходи` and `Позиції` and adds `Причина скасування` in `Доходи` S, `Оплачено від Strapi` in `Доходи` T, `Пакування Кальянчика, грн` in `Доходи` U, `Пакування від Strapi` in `Доходи` V, `Каса за отримані посилки, грн` in `Доходи` W, `Повернено клієнту, грн` in `Доходи` X, `Втрати на доставці, грн` in `Доходи` Y, `Ключ Strapi` in `Позиції` M and the sheet `Зміни складу` with its headers when they are missing. A sheet that ends before one of these columns gets the column appended. If one of these header cells in `Доходи` or `Позиції` already holds another text, the check fails, the log names the cell, and the sync stops. Verify the column contents before restoring its expected heading. The priced W heading is also accepted. The check runs on the first sync after a start and again after a sync that failed while it was reading or writing the sheet, so a header changed later is noticed only then. Rows of the old import are adopted, not duplicated:

- A `Доходи` row is found by `documentId` in P; a row with an empty P is adopted when its order number in B and its date in A match the order, and the sync fills P.
- Rows in `Позиції` have no key: the first sync of an order adopts them by the order number and the product (product id, or the name when the id is empty) and writes the key. A filled `Наш %` stays as it is; an empty one is filled when the product has a purchase price. Positions without a matching row are appended. Rows of the order that match no position are left as they are and named in a warning in the log, for a person to remove.
- Totals of imported rows may change by a hryvnia where the import rounded a discounted price differently: the sync rounds each line down, like the storefront.

Known limits:

- Keep columns P, M, T, S, U, V, W, X and Y in place. On a priced layout also preserve income Z through AG and positions N through P. Do not rename `Доходи`, `Позиції` or `Зміни складу`. The sync checks the headers and stops when they are wrong, but a lost key column can also make it add the column again and append duplicate rows, and a renamed or deleted `Зміни складу` is created again, empty.
- A person who sorts or inserts rows in the second between the sync's read and its write can make one update land in the wrong row.
- A position removed completely keeps the product id of the original line.
- Outside the reconcile window, only active orders with a tracking row get another nightly check, and only in `live` tracking mode.
- Failures never block orders and are only logged; nobody is notified.
- Test orders are not detected; mark them `Тест` in I by hand.
- Customer and product text is stored as plain text and is safe inside the spreadsheet, but a CSV export opened in a spreadsheet program can treat text starting with `=`, `+`, `-` or `@` as a formula.
- New rows get no number or date format of their own, so format the date and money columns as whole columns once.
- The first change of an order is reported at once; changes that arrive while that report is running are covered together by one report right after it, so the sheet can lag the order for a moment.
