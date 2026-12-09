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
items writes the price (RRP) and stock (in stock at any linked supplier → 10 when ours is 0, out of stock or
gone at every linked supplier → 0; colour variants follow each supplier's colours in stock). One product may
be linked to items of several suppliers. New supplier products wait as items in state `new` for the catalog
agent; nothing is published automatically. A product without any link is never touched. Code lives in
`src/supplier-watch/`.

### Content types

All five are private (no content API, no GraphQL), unlocalised, without draft and publish; edit them in the
admin or through MCP (`list_supplier`, `update_supplier-item`, `list_supplier-link`, ...).

- `supplier`: site, `adapter`, `enabled` (off by default), `mode` (`report` by default or `apply`),
  `intervalDays` (7), `runHour` (3, the Kyiv hour 0–23 its scheduled runs start in), `requestDelayMs`
  (1000), `maxChangeShare` (0.3), `minChangeFloor` (5), `priority` (100; the lower number wins the price of
  a product linked to several suppliers, ties go to the older supplier), the last run of any kind: `lastRunAt`,
  `lastRunStatus` (`running`, `ok`, `partial`, `failed`, `blocked`, `skipped`), `lastRunSummary`, the last
  full run in the supplier's own mode, manual or scheduled: `lastFullRunAt`, `lastFullRunStatus`, and the
  last full run the scheduler started, which the schedule follows: `lastScheduledRunAt`,
  `lastScheduledRunStatus`. Clear `lastScheduledRunAt` to make a supplier due on its next night.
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
  of the chat instead of General. `telegramUpdateOffset` is private and hidden in the Content Manager: the
  command poller keeps its Bot API update offset there.
- `supplier-link`: one link of our product to one supplier item: `product` (the product's `documentId`, so
  one link covers both locales, draft and published), `supplierItem` and `supplierOption` (that supplier's
  colour name of the variant). A product has at most one link per supplier item (the private `linkKey`
  carries a unique index) and any number of links to items of other suppliers. Link and unlink with the
  MCP tools `supplier_watch_link` and `supplier_watch_unlink`: both need the update permission on supplier
  items and on the product in every locale it has, never touch or publish the product's rows, and leave its
  other links alone. `supplier_watch_link` adds a link or changes its colour, moves an item in state `new`
  to `linked`, and still links a colour the item does not list right now (it may be sold out) but returns a
  warning with the colours the item lists. A linked supplier item cannot be deleted; the links of a deleted
  product go with its last row.
- `product.supplierItem` and `product.supplierOption` are the links of the previous release: private,
  read-only in the admin and ignored. They are kept for one release so a rollback still has its data; drop
  them in the release after the one that adds `supplier-link`, once no rollback past it is planned.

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
- A run of one supplier evaluates every product with at least one link to that supplier, with all its
  links. Each link either has fresh data or is stale:
  - an item of the supplier being run is fresh when this run listed it and read its page in a watch that
    succeeded (`lastSeenAt` and `lastPageAt` at or after the run's start, no `lastPageError`). Otherwise
    the report names it (missed once, its watch failed, was disabled, deleted or left out of a partial run,
    its page failed, or this run did not read its page, `page-not-read-this-run`, for example a product
    linked while the run was going);
  - an item of another supplier is fresh when that supplier is enabled, its last full run
    (`lastFullRunAt`) ended `ok`, `partial` or `blocked` no more than `2 × intervalDays + 1` days ago, and
    that run listed the item and read its page by the same test;
  - a `gone` item is always fresh and out of stock, as long as its supplier passes the test above.
- Stock: 10 (when every row is at 0) as soon as one fresh link is in stock (with a colour, that colour is
  listed). 0 only when every link is fresh and out of stock, gone or without its colour. Otherwise the
  stock stays; when a stale link of another supplier is what stops the zeroing, the report warns
  `other-supplier-stale` and says why that supplier's data is stale. A fresh link with unknown stock or
  without any colours (`options-missing`) also keeps the stock.
- Price: the RRP of the fresh, in-stock link whose supplier has the lowest `priority` (then the older
  supplier, then the older item). While nobody has the product, or the price is missing or not positive,
  the price stays. While a better-ranked link is stale the price stays too (warned as
  `other-supplier-stale` when the stale link belongs to another supplier), so a failed page does not
  flip the price to the second supplier and back.
- For a product linked to several items the report names the supplier that decided each change, and for
  a zeroing every supplier's verdict.
- A link whose supplier item was removed from the database leaves the product unzeroed with the warning
  `partially-linked`; delete that link in the admin.
- The watch owns the stock of linked products. A stock set to 0 by hand is restocked on the next run while
  the supplier has the product; to take a product off sale, unpublish it or unlink it. An order cancelled
  after the watch zeroed a product returns its units to stock, and they stay sellable until the next run.
- Nothing is applied when the crawl failed, when more than half of the watches failed, or when the run would
  change more products than `max(ceil(maxChangeShare × linked products), minChangeFloor)` (status
  `blocked`). Linked products are those with at least one link to the supplier being run, and a change
  decided by another supplier's data counts like any other. The floor lets a small catalogue through: with
  3 linked products and the defaults, up to 5 may change. A partial run applies only items of the watches
  that succeeded; the items of the others are stale links.
- When rows of one product (locales, draft and published) disagree on stock, a zeroing sets all of them to
  0; a restock happens only when every row is at 0, otherwise the report warns.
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
  cut to 50 entries (`truncated` counts the rest); every change carries `sources` (the supplier, item and
  verdict that decided it) and `linkCount`. `lastRunSummary` keeps the counts, including
  `multiSupplierProducts`, `decidedByOtherSupplier` and `otherSupplierStale`.
- A `failed` scheduled run is retried after `SUPPLIER_WATCH_FAILED_RETRY_MS` (a day) when that is sooner
  than `intervalDays`, still only in the supplier's night hour, so by default on the next night;
  `blocked`, `partial` and `skipped` runs wait for the interval.
- The run lock is `lastRunStatus: running` on the supplier, plus an in-process guard. The backend is
  expected to run as a single instance (one Render service): on boot it marks every supplier still
  `running` as `failed`, since that run died with the previous process. A second instance would reset
  the lock of a run that is still going. On shutdown the scheduler stops and waits up to
  `SUPPLIER_WATCH_SHUTDOWN_WAIT_MS` for a run in progress before the storefront notifier stops, so the
  run's refresh still goes out. A run writes its final status only while
  `lastRunAt` still holds its own start time, so a run whose lock was taken over (stale after 6 hours)
  does not overwrite the newer one.

### Commands in the Telegram group

While the scheduler is on and `TELEGRAM_BOT_TOKEN` and `telegramChatId` are set, the backend polls the
Bot API with `getUpdates` every 30 seconds (no webhook, no public route) and answers commands posted in
the report chat, in any forum topic, replying in the topic of the command. Messages from other chats,
other bots' commands (`/check@OtherBot`), unknown commands and commands older than 10 minutes are
ignored silently. Only chat administrators (status `creator` or `administrator`, checked with
`getChatMember` and cached for 5 minutes, or an anonymous administrator posting as the group) may use
them; anyone else gets a short refusal. `/command@<bot username>` works as well as `/command`. The list is
registered with `setMyCommands` for that chat on the first poll.

- `/check` runs every enabled supplier now, one at a time in the background, each in its own mode, like a
  scheduled run but without moving the night schedule. `/check <name>` runs one supplier (the name is
  matched without regard to case). The report goes to the report topic as usual; when the command was
  posted in another topic, a one-line «Готово» with the status and a link to the report topic follows
  there. A supplier whose run is in progress or queued is refused, and so is one whose last run (any
  kind) started or finished less than `SUPPLIER_WATCH_COMMAND_COOLDOWN_MS` (15 minutes) ago, with the
  minutes left, to spare the supplier's site.
- `/status` sends one message per supplier: enabled, mode, the last run (Kyiv time), its status and
  counts, and the next scheduled night run.
- `/help` lists the commands.

The update offset is saved in the settings before the commands of a batch run, so a restart never runs a
command twice (a command lost in a crash has to be sent again). The backend must be the only consumer of
the bot's updates: a webhook on the same bot makes `getUpdates` fail with 409 (logged once), and a second
process polling the same bot silently takes some of the commands. Members who are not administrators get
one refusal per 5 minutes, then are ignored; the command menu is shown to administrators only. Set `SUPPLIER_WATCH_COMMAND_POLL_MS=0` to turn the commands off.

### Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | empty | Bot API token for the reports. The storefront sends orders through a user session, not a bot, so this is a separate bot added to the report chat. |
| `SUPPLIER_WATCH_SCHEDULER` | `true` when `NODE_ENV=production` | `false` turns the night scheduler and the Telegram commands off; MCP runs keep working. |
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
link. A product whose rows are linked on some rows only gets the link for the whole document; one whose
rows point at different items or colours gets none and is logged with a warning, to be linked by hand.

Rollback: the previous release does not know `supplier-link` and drops its table and the `priority`
column, and keeps using the legacy fields, which still hold the links as they were at the migration
(links made since then are not in them). Deploying this release again refills the empty table from the
legacy fields, including links the previous release changed in the meantime. To re-run the migration on a
non-empty table, delete the `legacy-links-migration` entry of `strapi_core_store_settings` and the links
that should be rebuilt.

### Another supplier

A new site needs a `supplier` record and its watches. A new adapter in `src/supplier-watch/adapters/` is
needed only when the site's pages differ from every existing adapter: it exports `name`,
`normalizeUrl(url)`, `parseListing(html, url)` (cards and the next page URL) and
`parseProduct(html, url)` (id, name, brand, price, stock, colours), is registered in `adapters/index.js`,
and its name is added to the `adapter` enum of the `supplier` schema. Test it on saved pages in
`tests/fixtures/supplier-watch/`, never on the live site.
