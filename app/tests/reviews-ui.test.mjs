import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");

const readMessages = (locale) =>
  JSON.parse(readFileSync(resolve(src, `../messages/${locale}.json`), "utf8"));
const messages = { uk: readMessages("uk"), ru: readMessages("ru") };

const loadFor = (locale = "uk") =>
  createLoader({
    "next-intl": {
      useTranslations: (namespace) =>
        createTranslator({ locale, messages: messages[locale], namespace }),
      useLocale: () => locale
    }
  });

const render = (Component, props) =>
  renderToStaticMarkup(React.createElement(Component, props));

const REVIEW_KEYS = [
  "title",
  "empty",
  "count",
  "more",
  "formTitle",
  "formNote",
  "firstName",
  "lastName",
  "phone",
  "rating",
  "text",
  "submit",
  "consent",
  "thanks",
  "errorInvalid",
  "errorNoOrder",
  "errorDuplicate",
  "errorTooMany",
  "errorFailed"
];

test("both languages have every review text", () => {
  for (const locale of ["uk", "ru"]) {
    assert.deepEqual(
      Object.keys(messages[locale].Reviews ?? {}).sort(),
      [...REVIEW_KEYS].sort(),
      locale
    );
  }
  assert.equal(
    messages.uk.Reviews.errorNoOrder,
    "На цей номер не було замовлення з цим товаром, тому залишити відгук не можна."
  );
  assert.equal(
    messages.ru.Reviews.errorNoOrder,
    "На этот номер не было заказа с этим товаром, поэтому оставить отзыв нельзя."
  );
  const count = (locale, count) =>
    createTranslator({
      locale,
      messages: messages[locale],
      namespace: "Reviews"
    })("count", { count });
  assert.equal(count("uk", 1), "1 відгук");
  assert.equal(count("uk", 2), "2 відгуки");
  assert.equal(count("uk", 5), "5 відгуків");
  assert.equal(count("ru", 2), "2 отзыва");
});

test("a product page shows its rating next to the availability and links to the reviews", () => {
  const { RatingSummary } = loadFor()(
    resolve(src, "componets/molecules/RatingSummary/index.tsx")
  );
  const html = render(RatingSummary, {
    reviews: { total: 2, average: 4.5, reviews: [] }
  });
  assert.match(html, /4\.5/);
  assert.match(html, /2 відгуки/);
  assert.match(html, /href="#reviews"/);
  assert.equal(
    render(RatingSummary, {
      reviews: { total: 0, average: null, reviews: [] }
    }),
    ""
  );
  assert.equal(render(RatingSummary, { reviews: null }), "");
});

test("review text is shown as plain text", () => {
  const { ReviewItem } = loadFor()(
    resolve(src, "componets/organisms/ProductReviews/ReviewItem.tsx")
  );
  const html = render(ReviewItem, {
    review: {
      id: "1",
      rating: 4,
      text: "<b>x</b> https://a.b",
      firstName: "Олена",
      lastName: "Коваль",
      createdAt: "2026-12-17T22:30:00.000Z"
    }
  });
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt; https:\/\/a\.b/);
  assert.doesNotMatch(html, /<a /);
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, /Олена Коваль/);
  assert.match(html, /18\.12\.2026/);
});

test("a card without reviews looks as before", () => {
  const { CardBody } = loadFor()(
    resolve(src, "componets/organisms/Card/CardBody.tsx")
  );
  const base = { name: "Вугілля кокосове", price: 350, discount: 0 };
  const plain = render(CardBody, base);
  assert.equal(render(CardBody, { ...base, rating: null }), plain);
  assert.doesNotMatch(plain, /<svg/);
  const rated = render(CardBody, {
    ...base,
    rating: { average: 4.3, count: 3 }
  });
  assert.notEqual(rated, plain);
  assert.match(rated, /4\.3/);
  assert.match(rated, /3 відгуки/);
});

test("the review form carries the consent line and the trap field", () => {
  const { ReviewForm } = loadFor()(
    resolve(src, "componets/organisms/ProductReviews/ReviewForm.tsx")
  );
  const html = render(ReviewForm, { odId: 101, onSubmitted: () => {} });
  assert.ok(html.includes(messages.uk.Reviews.consent));
  assert.match(html, /name="website"/);
  const trap = html.match(/<input[^>]*name="website"[^>]*>/)?.[0] ?? "";
  assert.match(trap, /tabindex="-1"/);
  assert.match(trap, /autoComplete="off"/i);
  assert.equal((html.match(/type="radio"/g) ?? []).length, 5);
  assert.match(html, /maxLength="1000"|maxlength="1000"/);
});
