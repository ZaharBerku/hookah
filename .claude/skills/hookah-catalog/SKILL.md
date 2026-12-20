---
name: hookah-catalog
description: Add products (single items or color variants) and new brands to the hookah store's Strapi catalog — hookahs/shafts, tobacco, coal, accessories. Use whenever the user asks to add, import or prepare products or a brand for Strapi, hands over a supplier table or product links, or asks why a new product/brand page is missing or broken.
---

# Hookah store catalog: products and brands

Prod Strapi is `https://hookah-v5.onrender.com` (Strapi 5, admin at `/admin`), reached through the
`hookah-store` MCP server. The storefront is `app/` (Next.js), deployed on Vercel from `main`.

## Filter each incoming supplier list before import

Use the supplied list and supplier links. Check whether each item or color variant already has a
catalog entry, including drafts. Skip existing entries without editing them. Apply the rules below
only to new items, before preparing media, creating brands or creating products.

- **Exclude these brands at any stock level** (match brand spelling variants, including case,
  spaces and hyphens): Hi-tech, T-Hookah, Oduman, Koress, Mamay Custom, Hoob,
  Khalil Mamoon, Maklaud, Khmara, Alpha Hookah, Sky Hookah, Amy (including AMY Deluxe), Cascade,
  Kaya, Dud, Nube, Easy Blow, Soft Smoke, Snake, Paradise, Sunpipe, Blade (not Gorilla Blade).
- **Exclude the entire category** «Накладки для кальяну», regardless of brand or stock.
- **Require confirmed supplier stock** for Yahya products and for these accessory types:
  колби, чаші, мундштуки, шланги, тарілки, фільтри та дифузори, ущільнювачі, регулятори жару,
  корзини для вугілля, розпалювачі для вугілля, охолоджувачі, щітки та очищувачі,
  сумки для кальяну, щипці. Check availability for the specific variant being added.
  Skip it if the supplier lists it as sold out or its availability is unclear.

The brand and category exclusions take precedence even when the item is in stock.
If an item's eligibility is otherwise uncertain, require confirmed supplier stock for that
specific item or variant before adding it.

## Data model (read before creating anything)

- Every product row = `product` (localized `uk` + `ru`) + one category entity linked through the
  `product` dynamic zone **and** `currentProduct`: `hookah`, `tobacco`, `coal` or `accessory`.
- Category documentIds: hookah `niocdq9rpuru1q0hy8jcokd8`, tobacco `bw8lnloyvmi0uw1azkynxyq1`,
  coal `sxsjebp46z4ox6swrcycjygl`, accessory `bwhf0cwyummfigyoe25qf6bz`.
- Coal and accessory products also need `type` (Strapi `type` collection: kalaudi, kolbi, chasha,
  shhipczi, personalni-mundshtuki, kokosove, gorihove, …).
- **Color variants** (hookahs/shafts sold in several colors, see Gramm ECO mini): one category entity per
  model with `color` = one `style.colors` component per color (`color` → Color doc, `gallery` → that
  color's photo), and **one `product` per color**, each with `additionalInfo` =
  `[{"__component":"additional.color","colors":[<Color doc>]}]`. The color switcher on the product page
  groups products by `productOdId`; one product per model shows no switcher.
- **Single product** (tobacco flavor, coal pack, accessory): one entity + one product, no `additionalInfo`.
- `admin/src/api/product/content-types/product/lifecycles.js` sets `odId`, `compositeId`
  (`<odId>-<slug>`) and `productOdId` (row id of the linked entity) on create. Values you send for these are
  overwritten; do not try to manage them.
- `numberOf` is stock: 0 disables the Buy button and hides the item from new/top/discount lists. Set
  `numberOf` and `stockBase` to the same value (supplier in stock → 10 unless the user says otherwise).
- `previewImage` is required to publish. Product page shows `previewImage` + `gallery`.
- **Description = `descriptionMarkdown` only** (uk and ru, every product). The page renders it as HTML;
  leave `descriptions` empty. A product without `descriptionMarkdown` shows no description block.
- Product URL: `/<locale>/<category>[/<type>]/<brand slug>/<compositeId>`.

## A. New brand checklist

A brand missing any of these shows a generic title, no FAQ and no sitemap entry.

1. **Strapi** — `create_brand` (`name` as the brand writes it, e.g. `AROMA`; `slug` lowercase latin),
   connect `categories` (and for coal/accessory the `types` it sells), then `publish_brand`. Logo is
   optional (`logo` media id).
2. **Texts** in `app/messages/uk.json` and `ru.json`, same shape as existing brands:
   - hookah `Hookah.Brands.<slug>`, tobacco `Tobacco.Brands.<slug>`, coal `Coal.Brands.<slug>`,
     accessory `Accessory.Types.<type>.Brands.<slug>`;
   - keys: `Metadata.title`, `title`, `faq` (3–4 `{title, subtitle}` items, facts from the supplier only).
   - Russian text must not contain і/ї/є/ґ (`tests/locale-texts.test.mjs`).
3. **Header menu** — the catalog menu is static: add `{name, link}` to `Nav.menu[<category>].list` in both
   messages files and bump the link count in `tests/catalog-menu.test.mjs`.
4. **Logo** — ask the user for the brand logo (suppliers rarely have one); attach it as `logo` and publish
   again. Without it the brand list on the category page shows the name only.
5. **Sitemap** — hookah/tobacco: `app/src/app/sitemapBrands.ts`; coal/accessory: the type's `brands` list
   in `app/src/app/sitemapTypes.ts`. `tests/brand-texts.test.mjs` fails if a sitemap brand lacks texts.
6. Run `cd app && npm test && npx tsc --noEmit -p .`, push a branch, open a PR (owner merges), then check
   the live brand page answers 200 and shows the FAQ.

Listing filters are `filter` records in Strapi keyed by page (`/hookah`, `/hookah/*`, `/tobacco/*`, `/coal/*`,
`/accessory/*`, `/category`, …). The «Виробник» options fill themselves from brands that have products in the
category, so a new brand needs no filter edit; a new kind of listing page needs its own `filter` record.

Brand pages read texts through `app/src/lib/brandTexts.ts`; without texts they fall back to
`BrandFallback.title` and skip the FAQ instead of failing.

## B. Adding products

1. **Collect** for every model: name, supplier URL, price (RRP in UAH), specs, kit contents, colors, stock.
   From supplier pages take the full gallery and the colors actually in stock (on opt.kalyanchik.ua the
   «Вид» swatches = in stock, the «Колір» attribute = full range). Original photos: drop `/cache/` and the
   `-<W>x<H>` suffix from the cached URL.
2. **Photos per color** — suppliers rarely tie photos to colors. Build a contact sheet of each model's photos
   (PIL in a venv) and assign every photo by looking at it: one main photo per color, the rest are shared
   detail shots that go to every color's gallery. Compare with supplier swatches; never guess from file order.
   **Previews must be square**: catalog cards show `previewImage` with `object-cover` in a square box, so a
   portrait photo (e.g. 1612×2592) loses its top and bottom. Pad every preview to a square on a white
   background (PIL: paste centered on `Image.new("RGB", (side, side), "white")`, ≤1500 px) before upload.
3. **Colors** — map each color to a Color document (`list_color`, 67+ exist: black, white, blue, red,
   yellow, green, gold, silver, gray, Pink, violet, brown, Original = natural light wood, turquoise, lime,
   coyote, cranberry, cherry, olive, black red, black blue, white turquoise, …). Create missing ones with
   `create_color` (`name`, `slug`, hex `color`) + `publish_color`. The site shows only the hex/image, not
   the name.
4. **Write `descriptionMarkdown`** for every product in uk and ru (format below), then **write the spec**, naming images `<product-slug>.jpg` for color photos and
   `<model-slug>-NN.png` for shared ones; file names must be unique in the Media Library.
5. **Upload photos** — the MCP cannot upload files and its token is MCP-only (REST answers 401). Either the
   user drags the folder into Admin → Media Library (a folder named after the brand), or ask for the admin
   login through a secret card (delivery `file`) and run
   `python3 -I scripts/upload_media.py <email-file> <password-file> <dir> <Folder>`.
6. **Check, create, publish**:
   ```
   python3 -I .claude/skills/hookah-catalog/scripts/import_products.py spec.json --check
   python3 -I .claude/skills/hookah-catalog/scripts/import_products.py spec.json
   python3 -I .claude/skills/hookah-catalog/scripts/import_products.py spec.json --publish
   ```
   Publish only after the user agreed and every product has a photo.
7. **Verify** — count published products per locale, distinct `productOdId` per model, no duplicate `odId`;
   open two live product pages and the brand page (`curl -sL`, expect 200 and the product name). The
   storefront caches catalog data for about 5 minutes.

## Supplier watch: new items

The supplier watch (see `admin/README.md`) records supplier products it has not seen before as
`supplier-item` entries in state `new`. To turn them into drafts:

1. `list_supplier-item` with a filter on `state` = `new` (and the supplier). Each item has `name`, `brand`,
   `price`, `inStock`, `options` (colours in stock), `url`, and its `watch`. Relations come back only as
   `{documentId}`: call `get_supplier-watch` with the watch's documentId to read its `category`, `type`
   and `subtype`, which say where the product belongs.
   Before drafting an item, search our catalog for a product of that model, including the own stock marks:
   `list_supplier-own-stock` is paginated, so read every page (or filter on `productName`). A product
   marked as our own stock without a link to this supplier item does not stop the item from being `new`.
   When the item is a model we keep as our own stock, never draft it: link it to that product with
   `supplier_watch_link` (it changes nothing while the mark stays), and the next run sets the item to
   `linked`, so it is never offered as new again.
2. Import them as drafts with the usual workflow (section B: photos, colours, `descriptionMarkdown`, spec,
   `import_products.py` without `--publish`). Do not publish; the owner reviews and publishes.
3. For every created product call `supplier_watch_link` with `product` (its documentId) and `supplierItem`
   (the item's documentId); for a colour variant of a supplier whose items list colours as options
   (Kalyanchik) also pass `supplierOption`, the colour exactly as the item's `options` writes it. Storm
   Hookah lists every colour as a separate item: link the item of that colour and pass no `supplierOption`
   (the tool refuses one). A colour the item does not list is still linked, but the tool returns a warning with
   the listed colours: fix a typo at once, since an unlisted colour counts as out of stock. One call links
   every locale, draft and published, and publishes nothing. The product fields `supplierItem` and
   `supplierOption` are the old links, read-only and ignored; links live in `supplier-link`
   (`list_supplier-link` to read them).
   - A model sold by several suppliers (for example Kalyanchik and Storm Hookah) gets one
     `supplier_watch_link` call per supplier item; each call adds or updates that one link and keeps the
     others. Pass the colour name only where that supplier has colour options. Before linking, check the
     item really is the same model and colour.
   - Only suppliers that are enabled and in `apply` mode decide: our stock is 10 while any of them has it
     (by fresh data) and 0 only when all of them have fresh data and none has it. The price is the RRP of
     the in-stock supplier with the lowest `priority` number (`update_supplier` to set it; Kalyanchik 1 keeps
     it the main source); while nobody has it, the RRP of the best-ranked supplier that still lists it. A
     supplier in `report` mode (a new one on trial) changes nothing for products linked to an `apply`
     supplier, and neither does an item ignored by a person (`/ignore` in Telegram or `state: ignored`):
     its link stays but is left out, and a product with no other usable link is not changed at all.
   - To remove one link call `supplier_watch_unlink` with `product` and `supplierItem`; other links stay. A
     product with no link left is not touched by the watch.
4. Set the item to `drafted` with `update_supplier-item` (`data: { state: "drafted" }`). An item you decide
   not to import goes to `ignored` instead; the watch then keeps it ignored (`ignoredBy: person`).
   The owner may also ignore items from Telegram (`/ignore <URL>`); never draft an item ignored by a person.

### Our own stock

Products we added ourselves and keep in our own warehouse, checking and updating them by hand, are marked
as our own stock: `supplier_watch_own_stock` with `product` (its documentId), `ownStock: true` and an
optional `note` (why; `null` clears it, leaving it out keeps it). One call covers every locale, draft and
published, and publishes nothing; it needs the same rights as `supplier_watch_link`. The owner can also
tick «Наш склад, контролюємо самі» in the «Постачальники» panel of the product's edit screen. Read the
marks with `list_supplier-own-stock` (each has `product` and `productName`).

- The supplier watch never changes the price or stock of a marked product, whatever its links say. The
  links stay and are ignored, so do not unlink it. The product is left out of the safety valve, the
  changes and the warnings; the report only says «N товарів на нашому складі — не перевіряються».
- A supplier item linked only to our own stock is never `new`, so it is never offered for drafting. The
  mark alone does not do that: an unlinked item of the same model stays `new` until you link it (step 1
  of «Supplier watch: new items»).
- `ownStock: false` returns the product to supplier control: nothing is written at once, the next run of a
  linked supplier sets its price and stock again.
- Mark a product only when the owner says we keep it ourselves; a product without supplier links needs no
  mark to stay untouched, but the mark still tells the drafting step that we have the model.

Scheduled runs happen only at night (each supplier's `runHour`, Kyiv time); a manual `supplier_watch_run`, or
`/check` from a group administrator in the Telegram report chat, runs now without moving that schedule.

The watch owns the stock of linked products: a stock set to 0 by hand is restocked on the next run while
any linked supplier has the product, so take a linked product off sale by unpublishing it or unlinking it
from every supplier, or mark it as our own stock to manage its stock by hand. An order
cancelled after the watch zeroed a product returns its units to stock until the next run.

## Naming and fields

- `name` uk: `Шахта кальяну <Brand> <Model> <Колір>`; ru: `Шахта кальяна <Brand> <Model> <Цвет>`.
  Entity name = the product name without the color. Two-tone colors: `Чорно-червоний` / `Черно-красный`.
- `slug` (uk, reused for ru): Ukrainian transliteration as in existing products — х→h, и→i, й→j, ц→cz,
  щ→shh, ж→zh, ч→ch, ш→sh, є→ye, ї→yi, ю→yu, я→ya, ь dropped; e.g. `shahta-kalyanu-gramm-eco-mini-chornij`.
- `details` = list of `{key, value}` in each locale. Hookah keys: Матеріал, Упаковка, Комплектація, Висота
  шахти/кальяну, Країна виробник, Тип з'єднання з колбою, Діаметр внутрішньої трубки, Колір (ru: Материал,
  Упаковка, Комплектация, Высота шахты/кальяна, Страна производитель, Тип соединения с колбой, Диаметр
  внутренней трубки, Цвет). Tobacco (Swipe): Смак, Кислість, Пряність, Свіжість, Солодкість, Міцність,
  Димність, Жаростійкість, Країна виробник. Coal: Кількість вугілля в упаковці, Вага, Розмір кубика,
  Країна виробник.
- Hookah entity enums: `height` to30 / from30-to55 / from55 (cm of the shaft), `diameterOfInner` m9–m18,
  `connectionType` click / thread / seal (ущільнювач = seal), `material` subset of stainless-steel,
  anodized-aluminum, polyacetal, plastic, wood, `diffuser` true if the kit has a diffuser.
- Tobacco entity: `strength` light/medium/heavy, `tasteChart` `{sour, spicy, freshness, sweetness}`,
  `tastes` and `weights` relations. Coal entity: `type`, `size`, `weight`, `quantity` enums.
- `country` enum: Ukraine, China, USA, Germany, Turkey, Indonesia. `discount` "0".
- `likes`: every new product gets a random 1–40, the same number in uk and ru. Most land in single digits
  and 40 is very rare (well under 1%). `import_products.py` draws it as `min(40, 1 + int(expovariate(1/8)))`
  unless the variant sets `likes`. When adding products by hand or with another script, use the same rule,
  never 0.

## descriptionMarkdown format

Same shape as the existing hookahs (e.g. GRAMM SOLO); facts only from the supplier, nothing invented:

```markdown
## <Full product name> — <one-line positioning>

**<Full product name>** — <what it is, brand, height, material, tube diameter, connection>.

### Основні характеристики <шахти|кальяну> <Brand Model>:

- **Матеріал:** …
- **Висота шахти:** … см
- **Колір:** …

### Комплектація:

- **Тарілка** — …

### Переваги <шахти|кальяну> <Brand Model>:

- **…:** …

### Де купити?

**<Full product name>** можна замовити в інтернет-магазині **Hookah Store** з доставкою по всій Україні.
```

Linking and city mentions in descriptions follow the "E-commerce SEO Texts" section of the `copywriting` skill (brand/category links are
added by code; in «Де купити?» link the delivery page and name cities we ship to).

Russian: Основные характеристики / Комплектация / Преимущества / Где купить?; product name in Russian
(`Шахта кальяна … Черный`), no і/ї/є/ґ. For tobacco and coal use the same sections with their own facts.

## Spec file

```json
{
  "category": "hookah",
  "brand": "<brand documentId>",
  "type": null,
  "models": [
    {
      "entity": {
        "uk": {"name": "Шахта кальяну Aroma Classic", "diffuser": true, "diameterOfInner": "m16",
               "height": "from30-to55", "connectionType": "seal", "backlighting": false,
               "material": ["stainless-steel", "polyacetal"]},
        "ru": {"name": "Шахта кальяна Aroma Classic", "diffuser": true, "diameterOfInner": "m16",
               "height": "from30-to55", "connectionType": "seal", "backlighting": false,
               "material": ["stainless-steel", "polyacetal"]}
      },
      "variants": [
        {
          "color": "nqgodtl6zxurqzwylu8xk625",
          "price": 2300, "stock": 10, "country": "Ukraine",
          "previewImage": "shahta-kalyanu-aroma-classic-chornij.jpg",
          "gallery": ["shahta-kalyanu-aroma-classic-03.png"],
          "uk": {"name": "Шахта кальяну Aroma Classic Чорний", "slug": "shahta-kalyanu-aroma-classic-chornij",
                 "details": [{"key": "Колір", "value": "чорний"}], "descriptionMarkdown": "## …"},
          "ru": {"name": "Шахта кальяна Aroma Classic Черный",
                 "details": [{"key": "Цвет", "value": "черный"}], "descriptionMarkdown": "## …"}
        }
      ]
    }
  ]
}
```

A single product is the same with one variant and `"color": null`. For coal/accessory set `"type"`.

## Pitfalls seen before

- MCP create/update replies print relations inside components as `null` even when saved — check with a
  `get_*` call before "fixing" anything.
- There is no delete tool in the MCP: test on real data only with entities you will keep, or ask the user
  to delete leftovers in the admin.
- A brand published without texts used to return 500 on its page; keep step A complete.
- Product drafts can be created without photos, but cannot be published until `previewImage` is set.
- `descriptionMarkdown` was forgotten more than once: the import script refuses a spec without it.
- Portrait previews were cropped in catalog cards (Aroma, 2026-12-02). Do not fix an uploaded image with
  `POST /upload?id=<media id>`: it keeps the same URL, and CloudFront and browsers keep showing the old
  picture. Upload the fixed file under a new name and relink `previewImage` and the entity's color gallery.
- An update only changes the draft; publish again (`publish_product` for uk and ru) to make it live.

## Pod systems and cartridges

- Category `pod` (documentId `jc2sklf7x484em65f7xw7brb`, set in `CATEGORIES` of `scripts/import_products.py`;
  types `pod-systemy` `l8h0z0f3iulovdam8crr7hp4`, `kartrydzhi` `wse1gjpxak9cv7r4f1nyxb3s`). Entity and component: `pod`
  (`products.pod` / `currentProduct.pod`). Spec `type` (documentId) is required: `pod-systemy` (devices) or `kartrydzhi`
  (cartridges). One spec per type: also set `typeSlug` to `pod-systemy` or `kartrydzhi`; `--check` rejects a spec whose
  entities do not match it, or an invalid enum value or discount.
- Brands: `elf-bar`, `lost-vape`, `vaporesso`. Create a missing brand by checklist A and connect it to the `pod`
  category AND to the `pod-systemy` / `kartrydzhi` types it sells, otherwise its brand page returns 404. Brand texts
  come from the `Pod.Types.<type>.Brands` template, so no per-brand message keys are needed.
- Device entity fields: `series` (`elfx`, `s360`, `t360`, `ecoNano2`, `ecoNanoPro`), `batteryMah`, `powerW`,
  `cartridgeMl`,
  and as known `activation` (`draw`/`button`/`both`), `screen`, `airflow`, `drawType` (`mtl`/`rdl`/`dtl`), `charging`
  (`typeC`/`microUsb`), `supportedOhm`, `kit` (localized). Required: `batteryMah`, `powerW`, `cartridgeMl`.
  `battery` and `power` ranges are derived by the CMS from the numbers; do not send them.
- Cartridge entity fields: `compatibleSeries` (same enum as `series`), `resistanceOhm`, `cartridgeMl`.
  All three required.
  The script treats an entity with `resistanceOhm` or `compatibleSeries` as a cartridge, everything else as a device.
- Specs come only from the manufacturer and are checked against the box. Leave unknown optional fields out; never copy
  numbers from a reseller.
- Names: `Под-система <Brand> <Model> <колір>`, cartridge `Картридж Elf Bar ELFX 0,8 Ом, <N> мл` with the batch's
  actual volume. The title template appends « | Hookah Store» (uk) or «в Hookah Store» (ru), so keep the name at most
  50 characters in uk and 51 in ru. Transliteration (`pod`, `pod-sistema`) goes in the text and the slug only.
- Color variants work as for hookahs: one entity per model, one product per color with `additionalInfo.color`.
  A cartridge has a single variant, `"color": null`.
- **Discount is always 0.** The script rejects `discount` ≠ 0 for `pod` and writes `"0"`. Pods are never added to
  promocodes, banners or «Разом купують».
- Photos go on a square canvas (same as other catalog images),
  uploaded under a new name per fix, as in the pitfalls
  above.
- `descriptionMarkdown` is technical and neutral: no calls to buy, no "best"/"hit", no discounts or promos, no health or
  harm claims, no flavours. Ukrainian law bans promoting e-cigarettes.
- After import check that no `pod` product has `discount ≠ 0`, then `refresh_storefront`.
