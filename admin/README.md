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

Strapi keeps the catalog in line with supplier sites (Kalyanchik first). For every supplier it walks the
listing pages of its watches, records each supplier product as a `supplier-item`, and for products linked to
an item writes the supplier's price (RRP) and stock (in stock → 10 when ours is 0, out of stock or gone → 0;
colour variants follow the supplier's colours in stock). New supplier products wait as items in state `new`
for the catalog agent; nothing is published automatically. Code lives in `src/supplier-watch/`.

### Content types

All four are private (no content API, no GraphQL), unlocalised, without draft and publish; edit them in the
admin or through MCP (`list_supplier`, `update_supplier-item`, ...).

- `supplier`: site, `adapter`, `enabled` (off by default), `mode` (`report` by default or `apply`),
  `intervalDays` (7), `requestDelayMs` (1000), `maxChangeShare` (0.3), `minChangeFloor` (5), the last
  run of any kind: `lastRunAt`, `lastRunStatus` (`running`, `ok`, `partial`, `failed`, `blocked`,
  `skipped`), `lastRunSummary`, and the last full run in the supplier's own mode, which the schedule
  follows: `lastFullRunAt`, `lastFullRunStatus`.
- `supplier-watch`: one listing URL (a category or a brand inside it) with brand filters, `requireInStock`,
  `trackNew`, and the category, type and subtype new products belong to. `lastListedCount` is the size of
  the listing on the last successful run; `shrinkCount` and `shrinkStreak` track a listing that shrank
  (see below).
- `supplier-item`: one supplier product. `state` is `new`, `linked`, `drafted`, `ignored` or `gone`
  (gone after two complete runs without it). `ignoredBy` says who ignored it: `rule` (the crawl, from the
  watch and settings rules, re-checked every run) or `person` (kept until a person changes it). Setting
  `state: ignored` in the admin or through MCP makes it `person`; to keep a rule-ignored item ignored
  after its rule changes, set `ignoredBy` to `person`. `lastSeenAt` is the last run that listed the item,
  `lastPageAt` the last run that read its product page.
- `supplier-watch-settings` (single type): `telegramChatId`, `telegramThreadId`, `bannedBrands`,
  `bannedCategoryUrls`, `inStockOnlyBrands`. `telegramThreadId` (optional) sends the report to that forum topic
  of the chat instead of General.
- `product.supplierItem` and `product.supplierOption` (the supplier's colour name of a variant) are private
  fields. `update_product` cannot write them; use the MCP tool `supplier_watch_link`. It writes every row of
  the product (both locales, draft and published), needs the update permission on that product in every
  locale it has, and still links a colour the item does not list right now (it may be sold out) but
  returns a warning with the colours the item lists.

### Runs, modes and safety

- A scheduler checks every hour and runs, one at a time, enabled suppliers whose last full run in their
  own mode (`lastFullRunAt`) is older than `intervalDays`, unless a run is in progress. MCP
  `supplier_watch_run` runs one supplier now (`mode: "report"` lowers an `apply` supplier to a report; a
  run can never raise `report` to `apply`). A manual report run of an `apply` supplier, or a run limited
  by `watchDocumentIds`, moves only `lastRunAt` and does not delay the scheduled run.
- Only the process that serves HTTP boots the watch (resets interrupted runs and starts the scheduler),
  once its server is listening. `strapi console` and data transfers load the app without listening, so
  opening a console on Render does not touch a run in progress.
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
  its warning) or `not-applied` (the apply step failed before reaching it). The report lists only
  `applied` changes as changed and the rest under «Не змінено», names the apply error, and says when the
  storefront refresh failed, so the site still shows the old values until it is refreshed.
- Only data read in the current run is applied. A linked or drafted item that this run did not list (missed
  once, its watch failed, was disabled, deleted or left out of a partial run), whose page failed to load,
  or whose page this run did not read (`page-not-read-this-run`, for example a product linked while the
  run was going) keeps its product as it is, and the report names it; the next run syncs it. A `gone`
  item always counts: its product goes to 0.
- A product is synced only when every row (both locales, draft and published) is linked to the same item
  with the same colour. A relation edited in the Content Manager links only the row being edited, so such
  a product is left alone with the warning `partially-linked`; relink it with `supplier_watch_link`.
- The watch owns the stock of linked products. A stock set to 0 by hand is restocked on the next run while
  the supplier has the product; to take a product off sale, unpublish it or unlink it. An order cancelled
  after the watch zeroed a product returns its units to stock, and they stay sellable until the next run.
- Nothing is applied when the crawl failed, when more than half of the watches failed, or when the run would
  change more products than `max(ceil(maxChangeShare × linked products), minChangeFloor)` (status
  `blocked`). The floor lets a small catalogue through: with 3 linked products and the defaults, up to 5
  may change. A partial run applies only items of the watches that succeeded.
- When rows of one product (locales, draft and published) disagree on stock, an out-of-stock supplier
  item zeroes all of them; a restock happens only when every row is at 0, otherwise the report warns.
- A watch whose listing has less than half of `lastListedCount` fails with `listing-shrank`. When two
  runs in a row fail that way with the same count, the third run with that count accepts it as the new
  baseline. To accept a shrink at once, clear `lastListedCount` of the watch in the admin (empty means no
  baseline). An empty listing that the adapter accepts counts as a shrink to 0. The Kalyanchik adapter
  refuses a listing page without product cards, because it cannot tell an empty category from a broken
  page; such a watch fails with `listing-error` until the category has products again or the watch is
  disabled.
- Banned category URLs are shared by all suppliers. A URL on another host is skipped; one on the host of
  a watch that the adapter refuses (for Kalyanchik, a `/uk/` URL) fails the watches it lies under, or every
  watch of the run when that cannot be told, until the URL is fixed in the settings.
- After each run a plain-text report goes to the Telegram chat in the settings. Without a token or chat the
  report is skipped and logged; the run still counts. The MCP tool returns the run result with every list
  cut to 50 entries (`truncated` counts the rest); `lastRunSummary` keeps the counts.
- A `failed` run is retried after `SUPPLIER_WATCH_FAILED_RETRY_MS` (a day) when that is sooner than
  `intervalDays`; `blocked`, `partial` and `skipped` runs wait for the interval.
- The run lock is `lastRunStatus: running` on the supplier, plus an in-process guard. The backend is
  expected to run as a single instance (one Render service): on boot it marks every supplier still
  `running` as `failed`, since that run died with the previous process. A second instance would reset
  the lock of a run that is still going. On shutdown the scheduler stops and waits up to
  `SUPPLIER_WATCH_SHUTDOWN_WAIT_MS` for a run in progress before the storefront notifier stops, so the
  run's refresh still goes out. A run writes its final status only while
  `lastRunAt` still holds its own start time, so a run whose lock was taken over (stale after 6 hours)
  does not overwrite the newer one.

### Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | empty | Bot API token for the reports. The storefront sends orders through a user session, not a bot, so this is a separate bot added to the report chat. |
| `SUPPLIER_WATCH_SCHEDULER` | `true` when `NODE_ENV=production` | `false` turns the hourly scheduler off; MCP runs keep working. |
| `SUPPLIER_WATCH_TICK_MS` | 3600000 | How often the scheduler checks for due suppliers. |
| `SUPPLIER_WATCH_START_DELAY_MS` | 60000 | First check after boot. |
| `SUPPLIER_WATCH_TELEGRAM_TIMEOUT_MS` | 10000 | Timeout of one Telegram request. |
| `SUPPLIER_WATCH_FAILED_RETRY_MS` | 86400000 | How soon a failed run is retried, if sooner than `intervalDays`. |
| `SUPPLIER_WATCH_SHUTDOWN_WAIT_MS` | 10000 | How long shutdown waits for a run in progress. |

### First run

1. Set `TELEGRAM_BOT_TOKEN` on the server and `telegramChatId` in the settings; fill the banned brands and
   category URLs.
2. Create the `supplier` with `enabled: true` and `mode: report`, then its watches.
3. Run `supplier_watch_run` and read the report: every listed product is now a `supplier-item`.
4. Link our products to their items with `supplier_watch_link` (`supplierOption` for colour variants) and
   run again until the report shows only the changes you expect.
5. Switch the supplier to `mode: apply`. The first apply may change up to
   `max(ceil(maxChangeShare × linked products), minChangeFloor)` products. If it has to correct more at
   once, the run is `blocked` and the report lists what would change: check the list, raise
   `maxChangeShare` or `minChangeFloor` for one run and lower it back afterwards.

### Another supplier

A new site needs a `supplier` record and its watches. A new adapter in `src/supplier-watch/adapters/` is
needed only when the site's pages differ from every existing adapter: it exports `name`,
`normalizeUrl(url)`, `parseListing(html, url)` (cards and the next page URL) and
`parseProduct(html, url)` (id, name, brand, price, stock, colours), is registered in `adapters/index.js`,
and its name is added to the `adapter` enum of the `supplier` schema. Test it on saved pages in
`tests/fixtures/supplier-watch/`, never on the live site.
