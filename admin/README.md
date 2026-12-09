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
  `intervalDays` (7), `requestDelayMs` (1000), `maxChangeShare` (0.3), and the last run: `lastRunAt`,
  `lastRunStatus` (`running`, `ok`, `partial`, `failed`, `blocked`, `skipped`), `lastRunSummary`.
- `supplier-watch`: one listing URL (a category or a brand inside it) with brand filters, `requireInStock`,
  `trackNew`, and the category, type and subtype new products belong to.
- `supplier-item`: one supplier product. `state` is `new`, `linked`, `drafted`, `ignored` or `gone`
  (gone after two complete runs without it).
- `supplier-watch-settings` (single type): `telegramChatId`, `bannedBrands`, `bannedCategoryUrls`,
  `inStockOnlyBrands`.
- `product.supplierItem` and `product.supplierOption` (the supplier's colour name of a variant) are private
  fields. `update_product` cannot write them; use the MCP tool `supplier_watch_link`.

### Runs, modes and safety

- A scheduler checks every hour and runs, one at a time, enabled suppliers whose last run is older than
  `intervalDays`. MCP `supplier_watch_run` runs one supplier now (`mode: "report"` lowers an `apply`
  supplier to a report; a run can never raise `report` to `apply`).
- `report` mode crawls and reports what would change, writing no product. `apply` mode writes price and
  stock to every row of the product (both locales, draft and published) under the order code's row locks,
  never publishes or unpublishes, skips a product whose price or stock moved during the run, and refreshes
  the storefront once when something was written.
- Nothing is applied when the crawl failed, when more than half of the watches failed, or when the run would
  change more than `maxChangeShare` of the supplier's linked products (status `blocked`). A partial run
  applies only items of the watches that succeeded.
- After each run a plain-text report goes to the Telegram chat in the settings. Without a token or chat the
  report is skipped and logged; the run still counts.

### Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | empty | Bot API token for the reports. The storefront sends orders through a user session, not a bot, so this is a separate bot added to the report chat. |
| `SUPPLIER_WATCH_SCHEDULER` | `true` when `NODE_ENV=production` | `false` turns the hourly scheduler off; MCP runs keep working. |
| `SUPPLIER_WATCH_TICK_MS` | 3600000 | How often the scheduler checks for due suppliers. |
| `SUPPLIER_WATCH_START_DELAY_MS` | 60000 | First check after boot. |
| `SUPPLIER_WATCH_TELEGRAM_TIMEOUT_MS` | 10000 | Timeout of one Telegram request. |

### First run

1. Set `TELEGRAM_BOT_TOKEN` on the server and `telegramChatId` in the settings; fill the banned brands and
   category URLs.
2. Create the `supplier` with `enabled: true` and `mode: report`, then its watches.
3. Run `supplier_watch_run` and read the report: every listed product is now a `supplier-item`.
4. Link our products to their items with `supplier_watch_link` (`supplierOption` for colour variants) and
   run again until the report shows only the changes you expect.
5. Switch the supplier to `mode: apply`. If the first apply has to correct many prices at once, raise
   `maxChangeShare` for that run and lower it back afterwards.

### Another supplier

A new site needs a `supplier` record and its watches. A new adapter in `src/supplier-watch/adapters/` is
needed only when the site's pages differ from every existing adapter: it exports `name`,
`normalizeUrl(url)`, `parseListing(html, url)` (cards and the next page URL) and
`parseProduct(html, url)` (id, name, brand, price, stock, colours), is registered in `adapters/index.js`,
and its name is added to the `adapter` enum of the `supplier` schema. Test it on saved pages in
`tests/fixtures/supplier-watch/`, never on the live site.
