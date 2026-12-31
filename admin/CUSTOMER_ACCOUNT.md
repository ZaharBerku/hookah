# Customer accounts and guest orders

Rehearse privately with synthetic data and local substitutes for mail, carriers, payments, messaging and reports. Obtain owner approval before a live release or any expansion of access.

[Rollout](#open-in-stages) · [Permissions](#staff-permissions) · [Sign-in](#help-a-buyer-sign-in) · [History](#recover-earlier-orders) · [Pricing](#set-personal-prices) · [Retries](#checkout-and-lost-responses) · [Packing and payments](#pack-and-settle-an-order) · [Rollback](#pause-and-recover)

## Configure the servers

All five switches default to off. Use `true` or `false`. Restart affected instances and drain old ones after every change. Keep all settings server-side and out of logs and shared caches.

| Service | Setting | Requirement |
| --- | --- | --- |
| Strapi | `ORDER_PORTAL_ENABLED` | Requires `CUSTOMER_ORDER_INDEX_SECRET` and `CUSTOMER_ORDER_INDEX_VERSION` (positive safe integer, default `1`). Use different random index and account secrets, each at least 32 characters. Identical secrets disable the portal. |
| Strapi | `ORDER_PORTAL_PAYMENT_DETAILS` | Empty by default. Supply only approved bank instructions for eligible transfers. |
| Strapi | `CUSTOMER_ACCOUNT_ENABLED` | Requires the working portal, `CUSTOMER_ACCOUNT_SECRET`, a nonblank `CUSTOMER_EMAIL_FROM` and the Nodemailer provider. |
| Strapi | `CUSTOMER_SMTP_HOST`, `CUSTOMER_SMTP_USER`, `CUSTOMER_SMTP_PASSWORD`, `CUSTOMER_SMTP_PORT` | Authenticated SMTP with STARTTLS (default port 587) or implicit TLS on 465. Only `NODE_ENV=test` with host `127.0.0.1` permits a local sink without authentication or required TLS. |
| Strapi | `CUSTOMER_HISTORY_CLAIMS_ENABLED`, `CUSTOMER_PERCENT_ENABLED`, `CUSTOMER_AT_COST_ENABLED` | Independent switches for new history links, percentage prices and maximum discounts. All three share [one optional pilot list](#open-in-stages). |
| Next.js | `STRAPI_URL`, `API_TOKEN` | Use the trusted CMS URL (default `http://127.0.0.1:1337` for local use). Serve the storefront over HTTPS with same-origin requests and secure cookies. |
| Next.js | `ORDER_PORTAL_ENABLED`, `ORDER_PORTAL_API_TOKEN` | Both required for the guest portal. |
| Next.js | `CUSTOMER_ACCOUNT_ENABLED`, `CUSTOMER_ACCOUNT_API_TOKEN` | Both required in addition to the Next.js portal pair. Strapi checks access again. |

Use three distinct server tokens. For the two new **Custom** tokens, append each listed action to its scope prefix. Keep these private scopes off all other credentials and public roles.

| Token | Route and permissions |
| --- | --- |
| `CUSTOMER_ACCOUNT_API_TOKEN` | POST under `/api/customer/`, prefix `api::customer.customer.` with `authenticate`, `quoteCart`, `readProfile`, `updateProfile`, `readHistory`, `requestHistory`, `attachHistory`, `readAvatar`, `putAvatar`, `removeAvatar`. |
| `ORDER_PORTAL_API_TOKEN` | POST under `/api/orders/portal/`, prefix `api::order.order.` with `portalSession`, `portalSubmit`, `portalQuery`, `portalAction`, `portalRestore`. |
| Existing `API_TOKEN` | Use **Custom**. Keep catalog GraphQL reads including `api::product.product.find`, legacy `api::order.order.create` and `api::promocode.promocode.find` for public quotes. Scheduled retries and reposts both require `api::order.order.find` and `api::order.order.claimNotification`. See [notification permissions](README.md#storefront-settings) for older senders. |

## Check identities and the order index

1. Back up PostgreSQL with `pg_dump -Fc`. Rehearse `pg_restore` in a fresh isolated database with outbound jobs off. Repeat after exercising the feature. Compare order counts and originals, reservations, ownership, revocations, claims, price rules, sale and proposal revisions, shipments, ledger totals, audit entries, sequences and indexes. With matching keys, verify allowed and denied reads on a second device.
2. Run both scripts from `admin` with the intended database settings exported (`DATABASE_CLIENT=postgres`, `DATABASE_URL` or individual settings, `DATABASE_SCHEMA` default `public`). Verify the target before writing.
3. Before upgrading, run `node scripts/check-customer-logins.js` against the existing Users & Permissions schema. Investigate duplicate usernames, normalized collisions and `ambiguousLogins`. Never merge accounts by name. Verify the existing `authenticated` role and production `JWT_SECRET` prerequisite. The CMS disables standard user and auth controllers even with switches off. Check for dependencies.
4. After the compatible CMS starts, stop on `Order key index missing` or `Order key index not checked` and verify uniqueness. With the CMS index secret and version, run `node scripts/index-customer-orders.js --dry-run`. Compare `documents`, `exact`, `ambiguous`, `distinctPhones` and `repeatGroups`. Investigate `duplicates` and `skipped`. Exact matches grant no access.
5. On the authorized copy run `node scripts/index-customer-orders.js --apply`. Each page commits independently (default `--page-size=50`, range 1 to 500). Rerun to resume. On stable data expect zero `missing` and `stale` on dry run and zero `written` on repeat apply. Verify unchanged `assigned`, `revoked`, order fields, references and rights.

To rotate the index key, pause claims and drain old writers. Replace the index secret and increment its version together across Strapi and jobs. Keep the account secret. Repeat the backfill after any overlapping writes. Verify counts, resume claims and refresh pending reviews.

## Open in stages

Before enabling `ORDER_PORTAL_ENABLED` on the live site, verify the storefront token type and permissions. A Full access token cannot see V2 orders in the retry and repost lookups. A successful first post can hide this problem. In isolation, leave a synthetic eligible V2 order unposted for each route. Verify that the [scheduled retry](README.md#storefront-settings) and [repost](README.md#recover-a-delivery) each find their order and deliver exactly once to a test destination. Repeat both runs and confirm there are no duplicates.

1. Start Strapi first with all switches off. Drain **every** old CMS instance. Follow the [sender upgrade sequence](README.md#sender-protocol-and-deployment). Check guest checkout, public promos, stock, retry and notification receipts with the old and new storefronts. Keep discounts and codes relying on new category rules off until both services agree.
2. Enable `ORDER_PORTAL_ENABLED` on Strapi, check health, then enable it on Next.js. Rehearse guest checkout, reload, transfer and lost response. Expect one order and one reservation per purchase.
3. Keep all three extensions off. Enable `CUSTOMER_ACCOUNT_ENABLED` on Strapi, then Next.js. Test the inbox, confirmation, sign-in, profile and a signed-in order visible only to its owner. **Registration and login are open to everyone.** The pilot limits only extensions.
4. In Strapi **Customers**, use `read` to find the exact sign-in email. Open **Personal discount** and verify the buyer. In the browser Network panel inspect the staff-only `POST /customers/price-rule` response. Copy only `data.customer.customerId` into protected configuration. Never export headers, responses or contacts.
5. Verify the exact key `CUSTOMER_PILOT_IDS` on every CMS instance. Supply comma-separated immutable UUIDv4 values. Case and surrounding spaces are normalized. **An absent or misspelled key admits everyone to enabled extensions.** An explicit empty value or any malformed entry, including a trailing comma, silently excludes everyone. Hosts may strip empty values. Use the feature switch to pause.
6. Restart with the list in place and drain old instances. With the Strapi portal on, repeat the [index checks](#check-identities-and-the-order-index) on the approved target database. Run `node scripts/index-customer-orders.js --apply` to pick up orders placed while the portal was off. Repeat after any `Order search index update deferred` warning. Verify zero `missing` and `stale` with `--dry-run` before enabling claims.
7. Enable claims first, then percentages after [SKU review](#set-personal-prices) and [report approval](#reconcile-the-report). Enable maximum discounts last, after [packing checks](#pack-and-settle-an-order). Restart and drain Strapi between steps.
8. At each step test two confirmed accounts in separate browsers with the same phone and terms, only one listed. Only that account should get the enabled benefit. Compare requests, attachments, staff approvals, profile benefits, quotes and checkout. Switch the list to the other account after quoting, restart and drain. Verify stale prices cannot reserve stock and existing purchases remain accessible.
9. Before removing `CUSTOMER_PILOT_IDS` for general access, turn off all extensions that must stay restricted. Drain, remove the list, restart and repeat the checks.

## Staff permissions

Check assigned permissions under **Customers → Customer accounts**. Actions use the prefix `admin::customer-account.` and the signed-in staff identity. Test allowed and denied actions. Status edits and [bot commands](README.md#commands-in-the-order-comments) have separate permissions.

| Actions | Allowed work |
| --- | --- |
| `read` | Find a confirmed active customer by exact sign-in email or normalized phone and inspect saved terms. Always confirm the email, even for a unique phone result. |
| `read` + `archive` | Review, look up, approve or reject purchases and revoke access. Reviewers can find blocked accounts. For a blocked or unconfirmed owner only revocation is available. |
| `read` plus `percent` or `read` plus `at-cost` | Change percentage or maximum terms respectively. Switching directly between them requires both permissions. |
| `read` + `eligibility` | Review specific products. Add `at-cost` to see purchase price exceptions. |
| `payments` | Record payments, refunds, packing and contents on priced orders. Also requires Content Manager read access to that order's `order`, `orderStatus`, `paid` and `refund` fields. Customer search is separate. |

## Help a buyer sign in

- Use `register` with email and password, then `confirm` in the same browser. Require 15 or more characters, at most 72 UTF-8 bytes and a strong password. The eight-digit code lasts 15 minutes with five attempts. Wait 60 seconds before `resend`. Use only the latest code. Lost browser proof requires fresh registration.
- `login` rotates the account session. Use `forgot` and `reset`, then sign in again. `changeEmail` requires the current password. `confirmEmailChange` verifies the new address in that session and triggers notice to the old address. Never request passwords or codes. A neutral reply cannot confirm delivery. Check the sink and `Customer email delivery failed` warnings.
- `__Host-customer` lasts 30 days. `__Host-order` is a separate renewable 30-day guest session. Both use Secure, HttpOnly and SameSite=Lax. `logout` ends this session. `logoutAll` ends all account sessions. Both clear guest access on this device. After `LOGOUT_UNCONFIRMED` restore service, sign in and repeat global sign-out. Cleared cookies alone cannot confirm revocation.
- Reset, confirmed email change, blocking, loss of confirmation and closure invalidate account sessions. `close` requires password and consent, removes login, profile, avatar, rule and pending claims, and revokes links. Orders, payments and audits remain. Re-registration inherits no rights.
- Profile saves are explicit. Buyers can keep a phone and one branch, locker or courier default. Revalidate copied addresses and branches. One-off instructions and another recipient stay on the order. Correct accepted orders individually and recheck tracking and contents. After a conflict, reload before saving again.

### Limits and expiry

Strapi uses fixed 15-minute windows. On HTTP 429 wait for the retry time or next window.

| Operation | Limit |
| --- | --- |
| Mail | 30 per IP, 6 per address |
| Password and code checks | Each 60 per IP, 10 per address |
| Requests and attachments | Combined 60 per IP, 10 requests per customer |
| Avatar uploads, most portal actions | 60 per IP per action |
| Order queries and quotes | 1,200 per IP combined, 120 per session each for guest reads, account reads and quotes |

Next.js limits `/api/sendOrder` to 30 attempts and 5 order slots per IP per instance in 10 minutes. See [order limits](README.md#order-limits).

Outside tests a five-minute job clears expired sessions, rate buckets, quotes and up to 500 expired challenges per pass, plus eligible abandoned registrations. Investigate `Customer credential cleanup deferred`. Business records and backups need a separate retention policy.

## Recover earlier orders

Strapi identifies the buyer by session. Signed-in orders belong to that account. Guests need the original browser or a private single-use transfer code. Save it before logout. It moves one purchase and lasts 30 days. Reissuing replaces it. After expiry or a change notice, refresh and request another code from the browser with access.

A saved buyer phone (`+380`, `380` or `0` plus nine digits) enables private matching without SMS. A match alone grants nothing. With claims on, signed-in buyers can explicitly attach matching purchases accessible in this browser. Attachment ends guest access and transfer codes. Only the original signed-in checkout owner can decide price changes.

1. Without browser proof, ask the buyer to request review. Open **Customers → History requests → Review**. Only orders up to the request time qualify. Use **Find order** by number for indexed legacy orders with missing or unrecognized phones. A number alone proves nothing.
2. Verify original correspondence or matching payment evidence. For cash on delivery, match the parcel receipt and verify the buyer. Review shared or recycled phones, duplicate or differing names, other recipients, old formats, revoked links and active guest rights individually. Use **View owner of order** for conflicts. An assigned order cannot be granted again.
3. Group only unflagged orders with common evidence. **Allow viewing** grants read-only access and ends guest access. **Reject selection** for insufficient or conflicting evidence. If an expected order is missing, [check the index](#check-identities-and-the-order-index) and reopen the review before using **Close request** on an empty list. Keep only the structured reason and system audit. Never upload proof or reveal other matches.
4. For a wrong link choose **Revoke access**, a reason and **Confirm revocation**. Check denial on another device. The sale remains. A phone edit clears pending requests but preserves grants. Request review again if needed. On HTTP 409 refresh and recheck identity and revision before retrying.

## Set personal prices

In **Product eligibility**, compare the store's cleared list with published inventory by exact SKU. Search by name, number or document ID if needed. Page through results. **Reviewed products** omits unreviewed SKUs. Count reviewable, approved, restricted, stale and missing variants separately. In the staff response `canApprove` permits review. Only `eligible` confirms current approval.

- Only `hookah`, `coal`, `accessory` and `bong` can qualify. Exclude restricted goods, tobacco, pods, `pod-systemy` and `kartrydzhi`. Require a unique SKU and one published version per locale with matching document, product number, category, model, colors, brand, type and subtype. Check both names.
- Choose **Allow personal discounts** for each cleared variant and confirm. Recheck catalog changes including renames. **Mark as restricted** or **Withdraw approval** stops new personal pricing. Verify [public promotions](../app/README.md#promocodes-in-the-cart-and-checkout) separately.
- For maximum discounts a missing, zero, invalid, conflicting or excessive `purchasePrice` leaves that line at its ordinary price. Check cost exceptions, correct the source and verify both published values agree to at most two decimals. Quote again. Keep internal costs private.

In **Personal discount**, check current terms. Choose **All approved products** or **Selected categories** with at least one available category. Enter a whole percentage from 1 to 99, zero for off, or **Maximum discount** for purchase price plus actual packing. Maximum clears the percentage. Turning it off leaves zero. Choose **Review changes**, verify the email and **Save discount**. Reopen the card. Verify effective terms in the profile and a fresh quote. Rules saved while disabled apply only after activation.

Check mixed baskets line by line. A personal percentage must beat applicable product and promo prices without stacking. Known cost limits the personal reduction. Missing cost alone permits a percentage. A [purchase-price code](README.md#purchase-price-promo-codes) wins its qualifying lines and keeps its fixed fee where due. Other lines can retain a personal percentage. For maximum versus a purchase-price code, compare personal, code and ordinary totals including packing. Choose one.

## Checkout and lost responses

Signing in preserves the cart. Verify identity and price after any session change. Account quotes last 10 minutes. `TOTAL_CHANGED` reserves nothing. Review goods, packing and the new total before confirming. If account service fails, retry it or explicitly choose guest, review public prices and confirm separately. Repeat after each outage. Never convert an uncertain submission into a new guest order.

For portal keys starting `v2.`, retry unchanged in the original tab with the same cookies, key and authorized identity. A key alone grants no access. The submission window is 30 minutes, followed by 24 hours of unused-attempt evidence. `ATTEMPT_UNUSED` permits a fresh attempt. Elapsed time, an empty lookup or 403 proves nothing. If unsure, reconcile the order, stock and payments first. A replay returns the original receipt. See `/uk/orders` or `/ru/orders` for current terms.

## Pack and settle an order

The packing panel appears for orders with personal at-cost items, recorded parcels, a required contents check or a pending optional item change. If the panel is absent, skip the packing controls and **Confirm contents**. Still verify payments and follow the usual dispatch procedure.

1. Open **Payments and returns → Packing and dispatch**. A reservation can lack a final total. No-call orders start confirmed. **Confirmed** proves neither payment nor approval of a change. `ORDER_REPORT_PACKING_FEE` (default 20 UAH) supplies a Kalyanchik estimate. Zero disables the fixed promo fee and leaves personal packing unknown.
2. **Edit parcels** and **Add parcel** as needed. Split quantities across 1 to 99 nonempty parcels, assigning every unit once. Enter actual packing only, zero for free. Choose **Store** or **Buyer paid the carrier**, then **Save actual packing**. Charge once per store-paid parcel containing personal at-cost goods, including mixed parcels. The shop absorbs ordinary-only packing. Direct carrier payments bypass shop accounts.
3. For goods at 800 UAH with an estimated 20, qualifying parcels at 20 and 15 give a proposed total of 835. A verified 15 alone gives 815. The original buyer must decide in their orders if packing was unknown (even if now free), the total rises or an ordinary option becomes cheaper. Otherwise an equal or lower total can settle directly. **Awaiting buyer approval** preserves the prior agreement. Hold collection and dispatch.
4. Check the latest revision after edits or lost responses. Proposed items replace agreed contents only on acceptance. Resolve shortages. **Withdraw the suggested change** applies to optional item changes. After declining packing the buyer can request changes or cancel an unpaid reserved order before tracking or dispatch. Respect no-call preferences.
5. If the buyer accepted 835, refused 845 and then declined an item change, packing can remain on hold without an open buyer action. Check the actual parcels. If still 20 and 15, save those measurements again to release at 835. Never invent a reduction or assume consent.
6. Verify reserved items and previous payments. If a contents check is required, resolve any holds and choose **Confirm contents** on the current confirmed revision before labeling. Recheck after corrections. Only the original signed-in buyer can request configured bank details for a checked transfer order with a balance. A refund due, hold or tracking blocks this option. The 24-hour unpaid reminder prompts a bank check. Settle transfers and overpayments before dispatch.
7. Follow [tracking](README.md#nova-poshta-tracking) and [settlement](README.md#orders-with-an-agreed-price-snapshot) for partial delivery, reshipment and returns. Use `replace` to correct a label. Identify contents on each shipment. Reconcile receipts without counting reshipments twice. Record actual payment and refund increments in the sidebar. Reverse mistaken refunds before payments. Recheck the balance before collecting.

For cancelled orders with a price snapshot, reopening reserves the agreed variants at their original prices even if catalog prices changed. If a published variant changes, including its color or either localized name, leave the order cancelled. Ask the buyer to confirm a new order with the current items and prices.

### Reconcile the report

Orders and the payment ledger are authoritative. [Procurement drafts](README.md#the-buyers-packing-charge) use agreed charges. Analytics are best effort. A lost response followed by a guest session change can lose an event. Never repeat a sale or bypass access checks for analytics.

Keep `ORDER_REPORT_PRICING_LAYOUT` unset until the owner has [approved the layout and formulas](README.md#approving-a-report-layout-for-agreed-prices) on a private copy. Check both rendered headers and formulas through income AG, positions P and changes K. Verify rejection of the old layout, then reconcile [rows](README.md#order-report-in-google-sheets) by document and revision.

- For an uncollected parcel, enter the shop's total delivery loss in the staff thread with `↩️ 180`. A new amount replaces the total. Use `↩️ ні` to clear it. Check Y and the staff post. Leave the buyer's payments and refunds alone.
- Before the first agreement, a loss can create a row containing only A, B, P and Y. Check that agreement or cancellation fills in the same row. Cancellation without an agreement leaves G and AG blank.
- G includes the agreed packing charge in AG once. Z is the shop's packing expense. For goods at 800 with two charges of 20 and 15, verify G = 835, AG = 35, Z = 35 and AB = 0 before delivery loss. AE minus X is the amount retained from the buyer.
- AB and W show margins before delivery loss. The owner's [N1 formula](README.md#cash-formula-in-income-n1) subtracts Y once after any manual override, even on a cancelled order. With Y = 180 and a paid sale at zero margin, N is −180. Clearing Y restores N to zero.

Removing the last personal at-cost item can restore an ordinary basket and clear the packing charge. Check the ledger and Z. After cancellation, **G / AG / Z / AB** can show **758 / 0 / blank / 0**. If the shop spent 15 and no parcel or expense record covers it, choose **Set packing expense**, enter 15 as **Total packing expense, UAH**, then **Review operation** and **Confirm record**. This replaces the expense total. Verify **758 / 0 / 15 / -15** and unchanged buyer receipts. Preserve manual income I, J and U, position J and all formulas.

## Pause and recover

1. Turn off the affected extension on Strapi and drain. Pausing claims blocks new archive searches, links and requests. **Find order**, **Allow viewing**, **Reject selection** and **Close request** also pause (`CLAIMS_PAUSED`). **Revoke access** remains available. Existing requests, rights and guest proofs survive. Reopen history on resume to trigger deferred search. For individual reversals revoke a link, disable a rule or withdraw SKU approval. Preserve accepted terms and audit history.
2. Before stopping accounts, disable all extensions and **revoke disputed access first**. Turn off accounts on Next.js, drain, then turn them off on Strapi. Staff revocation now returns 404. Switches do not invalidate sessions. Keep both portals running for guests and staff settlement. Restore accounts for pending buyer decisions. A pause never releases a hold. Follow the [packing procedure](#pack-and-settle-an-order) if no buyer action remains.
3. If the portal must stop, disable it on Next.js first. Drain and verify fresh ordinary guest checkout after reload. Resolve outstanding work before disabling Strapi's portal, which also stops staff settlement. Next.js `ORDERS_PAUSED` (`true` or `1`, default off) separately stops sales including guest purchases.
4. Missing Next.js tokens disable their features. If only Next.js has the portal enabled, guest checkout can return 503. Restore Strapi's portal or turn off the Next.js portal and reload for fresh guest checkout. Check token scopes and instance versions. Restore compatible Strapi before Next.js. Preserve tokens, keys, tables and readers for authorized receipt recovery.
5. Fix the affected service while preserving existing orders. Verify the index, access and settlement, then [resume in stages](#open-in-stages). Repeat the failed scenario and guest retry. For missing notifications [recover the delivery](README.md#recover-a-delivery) using saved parts. Reconcile a failed report against the ledger.

## Before widening access

- Check both locales at 390 and 1280 px with a keyboard, a second tab and a second device. Check catalog, age gate, public tracking, reviews, checkout, profile saves, sign-out, recovery, closure and revoked rights. Test competing submissions for the last item, stale approvals, partial receipts and a restore with open and declined proposals.
- In authorized carrier staging check one village by read-only lookup. Verify settlement `Ref`, `DeliveryCity`, full label and branch. Block ambiguous matches and retry outages. Confirm sender ownership and delivery separately from local mail checks.
- Before each expansion compare aggregate 401/403/409/429/503 counts, failed saves, open requests, duplicate orders or notices, stock differences, aging holds and amount discrepancies. Stop expansion on unexplained changes or leaked private data. Keep identifiers, addresses, payment details and codes out of telemetry.
- Obtain owner decisions on enrollment, staff access, unrestricted SKUs, identity disputes, retention, erasure and backups. Confirm report approval, mail, carrier, CI and preview checks separately. A local rehearsal cannot certify a live service.
