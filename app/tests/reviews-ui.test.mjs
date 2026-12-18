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
  "errorFailed",
  "errorTimeout",
  "errorLoad"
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
  assert.equal(
    messages.uk.Reviews.errorTimeout,
    "Відповідь затримується. Можливо, відгук уже опубліковано: оновіть сторінку за хвилину й перевірте, перш ніж надсилати ще раз."
  );
  assert.equal(
    messages.ru.Reviews.errorTimeout,
    "Ответ задерживается. Возможно, отзыв уже опубликован: обновите страницу через минуту и проверьте, прежде чем отправлять ещё раз."
  );
});

test("a product page shows its rating next to the availability and links to the reviews", () => {
  const { RatingSummary } = loadFor()(
    resolve(src, "componets/molecules/RatingSummary/index.tsx")
  );
  const html = render(RatingSummary, {
    reviews: { total: 2, average: 4.5, reviews: [reviewOf()] }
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
  assert.equal(
    render(RatingSummary, { reviews: { total: 2, average: 4.5, reviews: [] } }),
    ""
  );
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
  assert.doesNotMatch(html, /name="website"/);
  assert.match(html, /name="topic"/);
  const trap = html.match(/<input[^>]*name="topic"[^>]*>/)?.[0] ?? "";
  assert.match(trap, /tabindex="-1"/);
  assert.match(trap, /autoComplete="off"/i);
  assert.equal((html.match(/type="radio"/g) ?? []).length, 5);
  assert.match(html, /maxLength="1000"|maxlength="1000"/);
});

const themeColors = () => {
  const config = readFileSync(resolve(src, "../tailwind.config.ts"), "utf8");
  return Object.fromEntries(
    [...config.matchAll(/"?([\w-]+)"?: "(#[0-9A-Fa-f]{6})"/g)].map(
      ([, name, hex]) => [name, hex]
    )
  );
};

const contrastOnWhite = (hex) => {
  const channel = (index) => {
    const value = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  return 1.05 / (luminance + 0.05);
};

test("a chosen rating star differs by shape, not only by colour", () => {
  const { ReviewForm, RatingStar } = loadFor()(
    resolve(src, "componets/organisms/ProductReviews/ReviewForm.tsx")
  );
  const form = render(ReviewForm, { odId: 101, onSubmitted: () => {} });
  const stars = form.match(/<svg[^>]*>/g) ?? [];
  assert.equal(stars.length, 5);
  for (const star of stars) assert.match(star, /fill="none"/);

  const colors = themeColors();
  const edgeColors = (svg) =>
    [...svg.matchAll(/\b(?:text|stroke)-([\w-]+)/g)].map(([, name]) => name);
  const filled = render(RatingStar, { filled: true, invalid: false });
  const empty = render(RatingStar, { filled: false, invalid: false });
  const invalid = render(RatingStar, { filled: false, invalid: true });
  assert.match(filled, /fill="currentColor"/);
  assert.match(empty, /fill="none"/);
  assert.match(invalid, /fill="none"/);
  assert.notEqual(empty, invalid);

  const edge = (svg) =>
    edgeColors(svg)
      .filter((name) => colors[name])
      .at(-1);
  for (const svg of [filled, empty, invalid]) {
    const name = edge(svg);
    assert.ok(name, svg);
    assert.ok(contrastOnWhite(colors[name]) >= 3, `${name} on white`);
  }
});

const reviewOf = (overrides) => ({
  id: "1",
  rating: 5,
  text: null,
  firstName: "Олена",
  lastName: "Коваль",
  createdAt: "2026-12-20T22:30:00.000Z",
  ...overrides
});

test("a review date is the Kyiv day and survives an engine without the time zone", () => {
  const path = resolve(
    src,
    "componets/organisms/ProductReviews/ReviewItem.tsx"
  );
  const { ReviewItem } = loadFor()(path);
  assert.match(render(ReviewItem, { review: reviewOf() }), /21\.12\.2026/);

  const { DateTimeFormat } = Intl;
  Intl.DateTimeFormat = function () {
    throw new RangeError("Invalid time zone specified");
  };
  try {
    const { ReviewItem: Fallback } = loadFor()(path);
    const html = render(Fallback, { review: reviewOf() });
    assert.match(html, /20\.12\.2026/);
    assert.match(html, /Олена Коваль/);
  } finally {
    Intl.DateTimeFormat = DateTimeFormat;
  }
});

test("long runs of empty lines in a review are collapsed when shown", () => {
  const { ReviewItem } = loadFor()(
    resolve(src, "componets/organisms/ProductReviews/ReviewItem.tsx")
  );
  const html = render(ReviewItem, {
    review: reviewOf({
      text: "Добрий\n\n\n\n\n\n\nтовар\r\n \r\n\r\n\r\nдякую\n\nок"
    })
  });
  assert.ok(html.includes("Добрий\n\nтовар\n\nдякую\n\nок"), html);
});

test("the rating check lives with the pure review helpers", () => {
  const { hasRating } = createLoader({})(
    resolve(src, "utils/catalog/reviews.ts")
  );
  const shown = [{ id: "1", rating: 5 }];
  assert.equal(hasRating({ total: 2, average: 4.5, reviews: shown }), true);
  assert.equal(hasRating({ total: 2, average: 4.5, reviews: [] }), false);
  assert.equal(hasRating({ total: 0, average: null, reviews: shown }), false);
  assert.equal(hasRating({ total: 0, average: null, reviews: [] }), false);
  assert.equal(hasRating({ total: 1, average: null, reviews: [] }), false);
  assert.equal(hasRating(null), false);
  for (const file of [
    "componets/molecules/RatingSummary/index.tsx",
    "componets/organisms/ProductOverview/index.tsx",
    "componets/organisms/ProductReviews/index.tsx"
  ]) {
    const source = readFileSync(resolve(src, file), "utf8");
    assert.doesNotMatch(source, /export const hasRating/, file);
    assert.doesNotMatch(source, /hasRating[^\n]*from "@\/componets/, file);
  }
  const jsonLd = readFileSync(
    resolve(src, "utils/seo/productJsonLd.ts"),
    "utf8"
  );
  assert.match(jsonLd, /hasRating\(reviews\)/);
});

test("each answer of the review route maps to its message", () => {
  const { reviewErrorKey } = createLoader({})(
    resolve(src, "utils/catalog/reviews.ts")
  );
  assert.equal(reviewErrorKey("INVALID"), "errorInvalid");
  assert.equal(reviewErrorKey("NO_ORDER"), "errorNoOrder");
  assert.equal(reviewErrorKey("DUPLICATE"), "errorDuplicate");
  assert.equal(reviewErrorKey("TOO_MANY"), "errorTooMany");
  assert.equal(reviewErrorKey("TIMEOUT"), "errorTimeout");
  assert.equal(reviewErrorKey(undefined, 504), "errorTimeout");
  assert.equal(reviewErrorKey("FAILED", 502), "errorFailed");
  for (const other of [
    "PRODUCT_NOT_FOUND",
    "FAILED",
    "constructor",
    "toString",
    undefined,
    null,
    42
  ]) {
    assert.equal(reviewErrorKey(other), "errorFailed", String(other));
  }
});

const loadReviewsBlock = (stubs = {}) =>
  createLoader({
    "next-intl": {
      useTranslations: (namespace) =>
        createTranslator({ locale: "uk", messages: messages.uk, namespace }),
      useLocale: () => "uk"
    },
    "@apollo/client": {
      useLazyQuery: () => [async () => ({}), { loading: false }]
    },
    "@/query/reviews": { GET_PRODUCT_REVIEWS_QUERY: {} },
    "next/dynamic": (_load, { loading: Loading }) => Loading,
    "@/utils/navigation": {
      Link: (props) => React.createElement("a", props)
    },
    ...stubs
  })(resolve(src, "componets/organisms/ProductReviews/index.tsx"));

const FORM_PLACEHOLDER =
  /<div aria-hidden="true" class="h-\[49rem\][^"]*md:h-\[36rem\]"><\/div>/;

test("a product nobody reviewed shows the empty line and still offers the form", () => {
  const { ProductReviews } = loadReviewsBlock();
  const html = render(ProductReviews, {
    odId: 101,
    initial: { total: 0, average: null, reviews: [] }
  });
  assert.match(html, /id="reviews"/);
  assert.ok(html.includes(messages.uk.Reviews.empty));
  assert.doesNotMatch(html, /Показати ще/);
  assert.match(html, FORM_PLACEHOLDER);
});

test("the review form is not mounted until its place nears the screen", () => {
  const { ProductReviews } = loadReviewsBlock({
    "next/dynamic": () => () => React.createElement("form", { id: "loaded" })
  });
  const html = render(ProductReviews, {
    odId: 101,
    initial: { total: 0, average: null, reviews: [] }
  });
  assert.doesNotMatch(html, /id="loaded"/);
  assert.match(html, FORM_PLACEHOLDER);
});

test("the form mounts once its place comes within the margin, or at once without an observer", () => {
  const { whenNear } = createLoader({})(
    resolve(src, "componets/organisms/ProductReviews/whenNear.ts")
  );
  const element = {};
  let mounted = 0;
  whenNear(element, () => (mounted += 1), undefined);
  assert.equal(mounted, 1);

  const observers = [];
  class FakeObserver {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;
      this.watched = [];
      this.disconnected = false;
      observers.push(this);
    }
    observe(target) {
      this.watched.push(target);
    }
    disconnect() {
      this.disconnected = true;
    }
  }
  mounted = 0;
  const stop = whenNear(element, () => (mounted += 1), FakeObserver);
  const [observer] = observers;
  assert.deepEqual(observer.watched, [element]);
  assert.match(observer.options.rootMargin, /^\d{3,}px/);
  observer.callback([{ isIntersecting: false }]);
  assert.equal(mounted, 0);
  observer.callback([{ isIntersecting: true }]);
  assert.equal(mounted, 1);
  assert.equal(observer.disconnected, true);
  stop();
});

test("a failed page of reviews keeps the button and says so", () => {
  const { ShowMoreReviews } = loadFor()(
    resolve(src, "componets/organisms/ProductReviews/ShowMoreReviews.tsx")
  );
  const ok = render(ShowMoreReviews, {
    loading: false,
    failed: false,
    onClick: () => {}
  });
  assert.match(ok, /Показати ще/);
  assert.doesNotMatch(ok, /role="alert"/);
  const failed = render(ShowMoreReviews, {
    loading: false,
    failed: true,
    onClick: () => {}
  });
  assert.match(failed, /Показати ще/);
  assert.match(failed, /role="alert"/);
  assert.ok(failed.includes(messages.uk.Reviews.errorLoad));

  const { readReviewsPage } = createLoader({})(
    resolve(src, "componets/organisms/ProductReviews/paging.ts")
  );
  const page = { total: 3, average: 4, reviews: [reviewOf({ id: "9" })] };
  assert.equal(readReviewsPage(null), null);
  assert.equal(readReviewsPage({ data: undefined }), null);
  assert.equal(
    readReviewsPage({ data: { productReviews: { total: 3 } } }),
    null
  );
  assert.equal(
    readReviewsPage({ data: { productReviews: page }, error: new Error("x") }),
    null
  );
  assert.equal(readReviewsPage({ data: { productReviews: page } }), page);
});

test("the server HTML of the reviews block holds the first reviews and the rating", () => {
  const { ProductReviews } = loadReviewsBlock();
  const html = render(ProductReviews, {
    odId: 101,
    initial: {
      total: 7,
      average: 4.5,
      reviews: [
        reviewOf({
          id: "1",
          text: "Тягне легко",
          phone: "+380501234567"
        }),
        reviewOf({
          id: "2",
          rating: 4,
          firstName: "Іван",
          lastName: "Мельник",
          text: "Дим густий",
          phone: "0671112233"
        })
      ]
    }
  });
  assert.match(html, /id="reviews"/);
  assert.match(html, /Олена Коваль/);
  assert.match(html, /Іван Мельник/);
  assert.match(html, /Тягне легко/);
  assert.match(html, /Дим густий/);
  assert.match(html, /4\.5/);
  assert.match(html, /7 відгуків/);
  assert.match(html, /Показати ще/);
  assert.doesNotMatch(html, /\+?3?8?0\d{9}|\d{3}[ -]\d{3}[ -]\d{2}[ -]\d{2}/);
  assert.match(html, FORM_PLACEHOLDER);
});

test("a phone field keeps the described-by ids it is given", () => {
  const { FieldFormat } = createLoader({})(
    resolve(src, "componets/atoms/FieldFormat/index.tsx")
  );
  const base = { name: "phone", format: "+38 (###) ### ## ##", value: "" };
  const describedBy = (html) =>
    html.match(/<input[^>]*aria-describedby="([^"]*)"/)?.[1] ?? null;
  assert.equal(describedBy(render(FieldFormat, base)), null);
  assert.equal(
    describedBy(render(FieldFormat, { ...base, "aria-describedby": "err" })),
    "err"
  );
  const both = describedBy(
    render(FieldFormat, {
      ...base,
      "aria-describedby": "err",
      helperText: "Wrong"
    })
  );
  assert.match(both ?? "", /^err \S+helper$/);
  const helperOnly = describedBy(
    render(FieldFormat, { ...base, helperText: "Wrong" })
  );
  assert.match(helperOnly ?? "", /^\S+helper$/);
});

test("the review form posts and never sends the phone through the URL", () => {
  const { ReviewForm } = loadFor()(
    resolve(src, "componets/organisms/ProductReviews/ReviewForm.tsx")
  );
  const html = render(ReviewForm, { odId: 101, onSubmitted: () => {} });
  assert.match(html, /<form[^>]*method="post"/);
});
