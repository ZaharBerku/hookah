This is a [Next.js](https://nextjs.org/) project bootstrapped with [`create-next-app`](https://github.com/vercel/next.js/tree/canary/packages/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/basic-features/font-optimization) to automatically optimize and load Inter, a custom Google Font.

## Customer accounts and guest orders

Follow the [operator guide](../admin/CUSTOMER_ACCOUNT.md) for server-only tokens, rollout and recovery.
Enable the Strapi portal before the Next.js portal. Keep guest checkout available during an account pause.
Signed-in price quotes use `/api/account/quote` and `quoteId`. For `v2.` attempts on `/api/sendOrder`,
follow [portal recovery](../admin/CUSTOMER_ACCOUNT.md#checkout-and-lost-responses).
The two-minute lookup rule below applies only to legacy keys.

## Promocodes in the cart and checkout

Deploy the CMS changes before this storefront. Set `STRAPI_URL` and the server-only `API_TOKEN` on Next.js. The token needs Order create and Promocode find for previews, plus the existing Order find permission for checkout retries. Publish a code in Strapi with an exact name, valid dates, a positive number of uses, any minimum in UAH and its chosen categories. The number of uses is checked but never decremented. A value of one does not make the code single-use.

The purchase-price switch takes precedence over the percentage. All products count toward the minimum at their full price, including products outside the selected categories. An empty category selection applies to no products. A missing, inconsistent or excessive purchase price keeps the product's ordinary selling price, including its own discount. The buyer sees a notice beside that product. A qualifying Kalyanchik shipment adds the CMS setting `ORDER_REPORT_PACKING_FEE` once per order. The default is 20 UAH, and zero disables the fee. Delivery is separate.

Enter the code in the cart or at checkout and choose Apply. The summary compares the price without the code to the amount due, including any packing. For example, two units at 123.45 UAH with 20 UAH packing cost 266.90 UAH. If 100 UAH plus 20 UAH packing exceeds the ordinary 110 UAH price, the buyer can remove the code before ordering. Changing quantities or reopening checkout runs another check. A stock issue keeps the code while the buyer adjusts the cart. A failed check requires a retry or explicit removal.

The browser posts only `name` and `items` with `compositeId` and `quantity` to `/api/promocode`. The route limits each IP to 30 checks per minute per instance and forwards checks to `/api/orders/promo-quote`. Neither response is cached. Only the code is remembered in a one-hour cookie. Quoted prices and packing stay in memory.

Changing a quantity clears the previous quote immediately. The cart checks again 300 ms after the last quantity edit. In the cart and mini-cart, `add_to_cart` waits up to seven seconds for a matching promo price and counts only the added units still in the basket. A failed check or a code change drops the pending event. Catalog, search and product pages report the price shown on the product card even when the browser remembers a code.

For a pending legacy order, tab session storage keeps the key, product IDs and quantities, code, opaque confirmation ID and time of the last submission that could have created the order. An unchanged checkout can retry with the same key. If that retry fails a price, code, stock or validation check, checkout immediately looks up the original order without placing another. A changed checkout or a legacy tab with only a key goes straight to lookup. The tab remembers lookup-only mode across reloads.

An empty lookup can mean the first submission is still committing. Only a successful empty lookup started more than two minutes after the last possible write rules out a missing order. A later attempt then needs a fresh click. Older keys without a timestamp start that window on the first lookup. Lookups and confirmed refusals never extend it. Rate limits, a pause or a busy stock lock on the first attempt keep a reusable key without freezing the basket. None of them cancels an earlier uncertain attempt.

After five minutes, checkout refreshes stock before placing a new order. It waits up to seven seconds for the matching promo check and continues only if the cart, code and terms still match the buyer's confirmation. A failed or superseded check stops the submission.

For public quotes, only a purchase-price code sends `promoQuoteId` to `/api/sendOrder`. If the first attempt returns `PROMOCODE_CHANGED`, review the refreshed amount and confirm again. A recovered order shows the original number and payable amount when a valid receipt is available. The same products and quantities clear regardless of order. A different basket stays on screen for separate confirmation. The accepted receipt's `value` already includes packing. Analytics uses that value and the sold products, with no separate packing item. Keep the legacy `CheckPromocode` GraphQL document available to tabs opened before the rollout.

## GraphQL documents from the previous deployment

The browser's GraphQL requests go through `/api/graphql`, which accepts only the documents listed in `src/lib/graphqlAllowlist.ts`. A tab opened before a deploy keeps sending the old documents until it reloads, so the proxy also accepts the documents stored in `src/lib/previousGraphqlDocuments.json`: the browser documents of the deployment that is live now.

Regenerate the file whenever your branch changes a GraphQL document the browser sends (any `@/query/*` document imported by `graphqlAllowlist.ts`, or a fragment it uses), and commit the result. Merges to `main` stay staged until someone promotes them, so `main` can be ahead of the live site: generate the file from the commit of the promoted production deployment (shown on the deployment in Vercel), not from `main`:

```bash
git fetch origin main
node tests/support/allowlisted-documents.mjs <commit of the live deployment>
```

`tests/graphql-allowlist.test.mjs` fails when a document on `origin/main` would be rejected. It skips locally when `origin/main` is not fetched, and fails instead when `CI` is set.

## City selections

The hookah and Swipe city pages list products from `src/utils/catalog/landingSelections.ts`. Their tests run against `tests/fixtures/landing-selections.json`, a recording of the live catalog.

- Before and after editing selections, and whenever stock changes, run `node tests/fixtures/landing-selections.mjs --check`. It reads the live catalog, writes nothing and exits non-zero when a pick is missing or sold out, a city opens with products from its parent's first page, a city would show fewer than 8 cards or a pick comes from an excluded brand or thin-stock line.
- After changing a city's fill-up rule, record it with `node tests/fixtures/landing-selections.mjs --city swipe/poltava`. Changing picks needs no recording while they are in the recorded catalog.
- Record the whole fixture again (`node tests/fixtures/landing-selections.mjs`, a few minutes) when the tests should see newer stock. After editing city texts or selections, also bump `CITY_PAGES_EDITED_AT` in `src/utils/catalog/catalogLandings.ts`.

## Duplicated texts

`tests/text-uniqueness.test.mjs` fails when two indexable pages of a locale share more than 0.3 of their 5-word runs, repeat a sentence of 12 or more words, or have the same title or meta description. Existing duplicates are listed per pair in `tests/support/text-uniqueness-allowlist.json`: the similarity score, and a hash of each repeated sentence, title or description, so a new repeated sentence fails even in a listed pair. After rewriting such a text, drop its entries with:

```bash
UPDATE_ALLOWLIST=1 node --test tests/text-uniqueness.test.mjs
```

Text that has to read the same everywhere (payment, delivery, returns, the 18+ rule) goes into `tests/support/shared-boilerplate.json`. Each entry is a phrase of at least five words, used on two pages or more, that both checks skip. Keep the list short and leave marketing copy out of it: an entry hides that text on every page.

When two pages are meant to share more than that, add just that pair. The test prints a warning for what it adds, and the diff of the allowlist is what gets reviewed:

```bash
ALLOW_NEW_PAIR='/hookah/kyiv|/hookah/lviv' node --test tests/text-uniqueness.test.mjs
```

Separate several pairs with commas. Page paths are the ones the failure message prints, without the locale.

Brand pages without written texts are listed in `tests/fixtures/brand-pages.json` (the brand listing URLs of the live sitemap); add a new brand page there.

To check new texts for copies elsewhere on the web (paid, run by hand), see `node scripts/copyscape-check.mjs --help`. Start with `--dry-run`.

## HEAD requests

HEAD requests to product and listing pages must not reach Strapi or render the page. The middleware answers them directly.

- **Product URLs.** `productRedirect` calls `/api/product-path/...?stored=1`. It uses only saved route data (see `storedOnly` in `src/lib/catalogRead.ts` and `offline` in `src/lib/catalogState.ts`). HEAD repeats a saved move with its 308 or 307 and `Location`. A current record of a missing product gives 404. With no saved answer, HEAD returns an empty 200.
- **Historical product URLs.** When the exact historical path has a saved record of a missing product, HEAD still returns an empty 200. Only GET checks that the product is gone and the brand still has published products in that language before sending a 301. Use GET without following redirects to verify the status and `Location`.
- **Listing URLs.** `headRequest` returns an empty 200.
- **Removed brands.** These still get the 410 from `removedCatalog`, which runs first.

The empty 200 sends `Cache-Control: public, max-age=0, must-revalidate`, so the CDN does not cache it. Vercel also keys its cache on the request method, so a HEAD response is never served for a GET. The cache warmer in `scripts/warm-cache.mjs` sends GET.

**Why this exists.** On 21 December 2026 a client walked the sitemap and sent HEAD to every product page in both locales. Each HEAD looked up the route in the CMS and rendered the page in full. Strapi runs as a single instance, and it returned about 15,000 503s in 17 minutes.

**Known gap.** If nothing is saved for a URL yet, HEAD returns 200 even when GET would redirect or return 404. This is accepted because search engines index with GET. Do not let HEAD call Strapi to close this gap.

If you add a middleware step or a page that reads the CMS, make sure HEAD requests to catalog URLs never reach it. These tests cover the behaviour: `tests/product-redirect.test.mjs`, `tests/cached-listing.test.mjs` and `tests/catalog-cache.test.mjs`.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js/) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/deployment) for more details.
