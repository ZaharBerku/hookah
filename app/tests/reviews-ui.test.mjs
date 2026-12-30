import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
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
  "errorLoad",
  "sending"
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
  assert.equal(messages.uk.Reviews.sending, "Надсилаємо…");
  assert.equal(messages.ru.Reviews.sending, "Отправляем…");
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

const reviewsBlockStubs = (locale = "uk") => ({
  "next-intl": {
    useTranslations: (namespace) =>
      createTranslator({ locale, messages: messages[locale], namespace }),
    useLocale: () => locale
  },
  "@apollo/client": {
    useLazyQuery: () => [async () => ({}), { loading: false }]
  },
  "@/query/reviews": { GET_PRODUCT_REVIEWS_QUERY: {} },
  "@/utils/navigation": {
    Link: (props) => React.createElement("a", props)
  }
});

const loadReviewsBlock = (stubs = {}, locale = "uk") =>
  createLoader({ ...reviewsBlockStubs(locale), ...stubs })(
    resolve(src, "componets/organisms/ProductReviews/index.tsx")
  );

const renderReviews = (
  ProductReviews,
  props,
  place = ({ list, form }) =>
    React.createElement(React.Fragment, null, list, form)
) => renderToStaticMarkup(React.createElement(ProductReviews, props, place));

const noReviews = { total: 0, average: null, reviews: [] };

const FORM_PLACEHOLDER = /<div[^>]*class="h-\[49rem\][^"]*"[^>]*><\/div>/;

test("a product nobody reviewed shows the empty line and still offers the form", () => {
  const { ProductReviews } = loadReviewsBlock();
  const html = renderReviews(ProductReviews, {
    odId: 101,
    initial: noReviews
  });
  assert.match(html, /id="reviews"/);
  assert.ok(html.includes(messages.uk.Reviews.empty));
  assert.doesNotMatch(html, /Показати ще/);
  assert.match(html, FORM_PLACEHOLDER);
});

test("the review form is not mounted until it is wanted, and its place is a named focus stop", () => {
  const { ProductReviews } = loadReviewsBlock();
  const html = renderReviews(ProductReviews, {
    odId: 101,
    initial: noReviews
  });
  assert.doesNotMatch(html, /<form/);
  const [placeholder] = html.match(FORM_PLACEHOLDER) ?? [];
  assert.ok(placeholder, html);
  assert.match(placeholder, /tabindex="0"/);
  assert.match(placeholder, /role="group"/);
  assert.ok(
    placeholder.includes(`aria-label="${messages.uk.Reviews.formTitle}"`),
    placeholder
  );
  assert.match(placeholder, /aria-busy="true"/);
  assert.doesNotMatch(placeholder, /aria-hidden/);
  assert.match(placeholder, /focus-visible:outline-2/);
  assert.match(placeholder, /focus-visible:outline-primary-text/);
});

class Target {
  listeners = new Map();
  static key(type, options) {
    const capture =
      typeof options === "boolean" ? options : Boolean(options?.capture);
    return `${type}:${capture}`;
  }
  addEventListener(type, listener, options) {
    const key = Target.key(type, options);
    this.listeners.set(key, [...(this.listeners.get(key) ?? []), listener]);
  }
  removeEventListener(type, listener, options) {
    const key = Target.key(type, options);
    this.listeners.set(
      key,
      (this.listeners.get(key) ?? []).filter((item) => item !== listener)
    );
  }
  emit(type, event = {}) {
    for (const capture of [true, false]) {
      for (const listener of this.listeners.get(`${type}:${capture}`) ?? [])
        listener(event);
    }
  }
  count() {
    return [...this.listeners.values()].flat().length;
  }
}

const fakeObserverClass = (observers) =>
  class FakeObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  };

test("the form loads on the first Tab, on focus of its place or near the screen, and only once", () => {
  const { loadWhenWanted } = createLoader({})(
    resolve(src, "componets/organisms/ProductReviews/whenWanted.ts")
  );
  const quiet = { onLoaded: () => {}, onGaveUp: () => {} };
  const whenWanted = (element, onWanted, options) =>
    loadWhenWanted(
      element,
      () => {
        onWanted();
        return Promise.resolve();
      },
      quiet,
      options
    );
  const observers = [];
  const FakeObserver = fakeObserverClass(observers);
  const start = () => {
    const element = new Target();
    const keys = new Target();
    const state = { wanted: 0, element, keys };
    state.stop = whenWanted(element, () => (state.wanted += 1), {
      Observer: FakeObserver,
      keys
    });
    state.observer = observers.at(-1);
    return state;
  };

  const idle = start();
  assert.equal(idle.wanted, 0);
  idle.keys.emit("keydown", { key: "Enter" });
  idle.keys.emit("keydown", { key: "ArrowDown" });
  assert.equal(idle.wanted, 0);
  idle.stop();
  assert.equal(idle.keys.count() + idle.element.count(), 0);
  assert.equal(idle.observer.disconnected, true);

  const tabbed = start();
  tabbed.keys.emit("keydown", { key: "Tab" });
  tabbed.keys.emit("keydown", { key: "Tab", shiftKey: true });
  tabbed.element.emit("focus");
  tabbed.observer.callback([{ isIntersecting: true }]);
  assert.equal(tabbed.wanted, 1);
  assert.equal(tabbed.keys.count() + tabbed.element.count(), 0);
  assert.equal(tabbed.observer.disconnected, true);

  const focused = start();
  focused.element.emit("focus");
  assert.equal(focused.wanted, 1);
  assert.equal(focused.keys.count() + focused.element.count(), 0);

  const near = start();
  near.observer.callback([{ isIntersecting: true }]);
  near.keys.emit("keydown", { key: "Tab" });
  assert.equal(near.wanted, 1);
  assert.equal(near.keys.count() + near.element.count(), 0);

  const element = new Target();
  const keys = new Target();
  let wanted = 0;
  whenWanted(element, () => (wanted += 1), { Observer: undefined, keys });
  assert.equal(wanted, 1);
  assert.equal(keys.count() + element.count(), 0);
});

test("a failed form load is tried again on focus, click or Tab, at most twice, never from the observer", async () => {
  const { loadWhenWanted, LOAD_ATTEMPTS } = createLoader({})(
    resolve(src, "componets/organisms/ProductReviews/whenWanted.ts")
  );
  assert.equal(LOAD_ATTEMPTS, 3);
  const settle = () => new Promise((done) => setImmediate(done));
  const observers = [];
  const FakeObserver = fakeObserverClass(observers);
  const start = (outcomes) => {
    const element = new Target();
    const keys = new Target();
    const state = { element, keys, attempts: 0, loaded: [], gaveUp: [] };
    state.stop = loadWhenWanted(
      element,
      () => {
        const outcome = outcomes[state.attempts];
        state.attempts += 1;
        return outcome === "ok"
          ? Promise.resolve("form")
          : Promise.reject(new Error(`load ${state.attempts}`));
      },
      {
        onLoaded: (value) => state.loaded.push(value),
        onGaveUp: (error) => state.gaveUp.push(error.message)
      },
      { Observer: FakeObserver, keys }
    );
    state.observer = observers.at(-1);
    return state;
  };
  const listening = (state) => state.keys.count() + state.element.count();

  const flaky = start(["fail", "ok"]);
  flaky.observer.callback([{ isIntersecting: true }]);
  assert.equal(flaky.attempts, 1);
  assert.equal(listening(flaky), 0);
  await settle();
  assert.equal(observers.length, 1);
  assert.ok(listening(flaky) > 0);
  flaky.element.emit("click");
  flaky.element.emit("focus");
  assert.equal(flaky.attempts, 2);
  await settle();
  assert.deepEqual(flaky.loaded, ["form"]);
  assert.deepEqual(flaky.gaveUp, []);
  assert.equal(listening(flaky), 0);

  const broken = start(["fail", "fail", "fail", "ok"]);
  broken.keys.emit("keydown", { key: "Tab" });
  await settle();
  broken.keys.emit("keydown", { key: "Enter" });
  assert.equal(broken.attempts, 1);
  broken.keys.emit("keydown", { key: "Tab" });
  await settle();
  broken.element.emit("focus");
  assert.equal(broken.attempts, 3);
  await settle();
  assert.deepEqual(broken.gaveUp, ["load 3"]);
  assert.equal(listening(broken), 0);
  broken.element.emit("click");
  broken.element.emit("focus");
  broken.keys.emit("keydown", { key: "Tab" });
  await settle();
  assert.equal(broken.attempts, LOAD_ATTEMPTS);
  assert.deepEqual(broken.loaded, []);

  const left = start(["fail", "ok"]);
  left.element.emit("focus");
  left.stop();
  await settle();
  assert.equal(listening(left), 0);
  left.element.emit("click");
  assert.equal(left.attempts, 1);
  assert.deepEqual(left.gaveUp, []);
});

test("a form place that gave up loading is neither busy nor a focus stop", () => {
  const { FormPlaceholder } = loadReviewsBlock();
  const waiting = render(FormPlaceholder, {});
  assert.match(waiting, /tabindex="0"/);
  assert.match(waiting, /aria-busy="true"/);
  const failed = render(FormPlaceholder, { failed: true });
  assert.match(failed, FORM_PLACEHOLDER);
  assert.doesNotMatch(failed, /tabindex|aria-busy|role=|aria-label/);
  assert.equal(
    failed.match(/class="[^"]*"/)?.[0],
    waiting.match(/class="[^"]*"/)?.[0]
  );
});

test("a review form opened from its focused place starts on the first field", () => {
  const { ReviewForm } = loadFor()(
    resolve(src, "componets/organisms/ProductReviews/ReviewForm.tsx")
  );
  const firstName = (html) =>
    html.match(/<input[^>]*name="firstName"[^>]*>/)?.[0];
  const focused = render(ReviewForm, {
    odId: 101,
    onSubmitted: () => {},
    autoFocus: true
  });
  assert.match(firstName(focused) ?? "", /autofocus/);
  assert.equal((focused.match(/autofocus/g) ?? []).length, 1);
  const plain = render(ReviewForm, { odId: 101, onSubmitted: () => {} });
  assert.doesNotMatch(plain, /autofocus/);
  assert.doesNotMatch(plain, /aria-busy/);
});

test("the submit button keeps focus while sending and says so", () => {
  const { SubmitButton } = loadFor()(
    resolve(src, "componets/organisms/ProductReviews/ReviewForm.tsx")
  );
  const sending = render(SubmitButton, { sending: true });
  assert.match(sending, /<button[^>]*type="submit"/);
  assert.match(sending, /aria-disabled="true"/);
  assert.doesNotMatch(sending, /\sdisabled=/);
  assert.ok(sending.includes(messages.uk.Reviews.sending), sending);
  assert.match(sending, /\s!bg-gradient-primary-disabled/);
  assert.match(sending, /\s!text-white/);
  const idle = render(SubmitButton, { sending: false });
  assert.doesNotMatch(idle, /aria-disabled|\sdisabled=/);
  assert.doesNotMatch(idle, /\s!bg-gradient-primary-disabled|\s!text-white/);
  assert.ok(idle.includes(messages.uk.Reviews.submit), idle);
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
  const html = renderReviews(ProductReviews, {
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

const reviewed = {
  total: 7,
  average: 4.5,
  reviews: [reviewOf({ id: "1", text: "Тягне легко" })]
};

const toForm = (html) => [
  ...html.matchAll(/<a\b[^>]*href="#review-form"[^>]*>([^<]*)<\/a>/g)
];

test("the reviews block holds no link to the review form, with reviews and without", () => {
  for (const locale of ["uk", "ru"]) {
    const { ProductReviews } = loadReviewsBlock({}, locale);
    const listOnly = ({ list }) => list;

    const empty = renderReviews(
      ProductReviews,
      { odId: 101, initial: noReviews },
      listOnly
    );
    assert.match(empty, /id="reviews"/);
    assert.ok(empty.includes(messages[locale].Reviews.empty), locale);
    assert.equal(toForm(empty).length, 0, `${locale}: ${empty}`);
    assert.doesNotMatch(empty, /review-form|<a\b/);

    const full = renderReviews(
      ProductReviews,
      { odId: 101, initial: reviewed },
      listOnly
    );
    assert.match(full, /id="reviews"/);
    assert.match(full, /<ul/);
    assert.equal(toForm(full).length, 0, `${locale}: ${full}`);
    assert.doesNotMatch(full, /review-form|<a\b/);
  }
});

test("the review form has its own place outside the reviews block", () => {
  const { ProductReviews } = loadReviewsBlock();
  for (const initial of [noReviews, reviewed]) {
    const list = renderReviews(
      ProductReviews,
      { odId: 101, initial },
      ({ list }) => list
    );
    assert.match(list, /id="reviews"/);
    assert.doesNotMatch(list, FORM_PLACEHOLDER);
    assert.doesNotMatch(list, /id="review-form"/);

    const form = renderReviews(
      ProductReviews,
      { odId: 101, initial },
      ({ form }) => form
    );
    const [section] = form.match(/<section[^>]*>/) ?? [];
    assert.match(section ?? "", /id="review-form"/, form);
    for (const name of [
      "scroll-mt-[5.5rem]",
      "select-text",
      "py-2",
      "md:py-10"
    ])
      assert.ok(section.split(/["\s]/).includes(name), name);
    assert.match(form, FORM_PLACEHOLDER);
    assert.doesNotMatch(form, /id="reviews"|<ul|before:bg-primary/);
    assert.ok(!form.includes(messages.uk.Reviews.title), form);
  }
});

const loadProductPage = () => {
  const { ProductReviews } = loadReviewsBlock();
  const { WrapperInfoProduct } = createLoader({})(
    resolve(src, "componets/organisms/WrapperInfoProduct/index.tsx")
  );
  const marker = (name) =>
    function Marker() {
      return React.createElement("i", { "data-part": name });
    };
  return createLoader({
    ...reviewsBlockStubs(),
    "@/componets/atoms": { DescriptionProduct: marker("description") },
    "@/componets/organisms": {
      ProductActionsStickyBar: marker("actions"),
      ProductDetailsSection: marker("details"),
      ProductReviews,
      WrapperInfoProduct
    },
    "@/lib/cartAnalytics": { trackProductView: () => {} }
  })(resolve(src, "componets/organisms/WrapperProduct/index.tsx"));
};

test("a product page shows details and companions, then reviews, then the description, then the form", () => {
  const { WrapperProduct } = loadProductPage();
  const page = (attributes) =>
    renderToStaticMarkup(
      React.createElement(WrapperProduct, {
        data: {
          id: "1",
          attributes: {
            compositeId: "101-blend",
            odId: "101",
            name: "Тютюн",
            details: [{ id: "1" }],
            ...attributes
          }
        },
        compatibleParts: React.createElement("i", { "data-part": "companions" })
      })
    );

  for (const reviews of [noReviews, reviewed]) {
    const html = page({ reviews });
    const at = (text) => {
      const index = html.indexOf(text);
      assert.notEqual(index, -1, text);
      return index;
    };
    const order = [
      at('data-part="details"'),
      at('data-part="companions"'),
      at('id="reviews"'),
      at('data-part="description"'),
      at('id="review-form"')
    ];
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b)
    );
    const reviewsEnd = html.indexOf("</section>", at('id="reviews"'));
    assert.ok(reviewsEnd < at('data-part="description"'));
    assert.ok(reviewsEnd < at('id="review-form"'));
    assert.match(
      html.slice(at('id="review-form"')),
      /^id="review-form"[^>]*>(?:(?!<\/section>)[\s\S])*h-\[49rem\]/
    );
    assert.equal(toForm(html).length, 0, html);
  }

  const plain = page({ reviews: null });
  assert.match(plain, /data-part="description"/);
  assert.doesNotMatch(plain, /id="reviews"|review-form|h-\[49rem\]/);
});

const loadOverview = (locale = "uk") => {
  const load = loadFor(locale);
  const real = (file) => load(resolve(src, file));
  const marker = (name) =>
    function Marker() {
      return React.createElement("i", { "data-part": name });
    };
  const overview = createLoader({
    ...reviewsBlockStubs(locale),
    "@/componets/atoms": {
      Typography: ({ text }) => React.createElement("h1", null, text)
    },
    "@/componets/molecules": {
      ...real("componets/molecules/ProductAvailability/index.tsx"),
      ...real("componets/molecules/RatingSummary/index.tsx"),
      ...real("componets/molecules/ReviewFormLink/index.tsx"),
      Colors: marker("colors"),
      DeliveryInfo: marker("delivery"),
      Price: marker("price"),
      Weights: marker("weights")
    },
    "@/componets/organisms": {
      ProductActions: marker("actions"),
      RangesTaste: marker("tastes")
    },
    "@/utils/helpers": { isInStock: () => true },
    "@/utils/helpers/calculeteAmountWithDiscount": {
      effectiveDiscount: () => 0
    }
  })(resolve(src, "componets/organisms/ProductOverview/index.tsx"));
  const render = (attributes) =>
    renderToStaticMarkup(
      React.createElement(overview.ProductOverview, {
        id: "1",
        data: { name: "Тютюн", numberOf: 10, odId: "101", ...attributes }
      })
    );
  return { render, load };
};

test("the product header links to the review form next to the rating, in both languages", () => {
  for (const locale of ["uk", "ru"]) {
    const { render } = loadOverview(locale);
    const title = messages[locale].Reviews.formTitle;
    const available = messages[locale].Availability.isHave;

    const rated = render({ reviews: reviewed });
    const [link, ...extra] = toForm(rated);
    assert.ok(link, `${locale}: ${rated}`);
    assert.equal(extra.length, 0);
    assert.equal(link[1], title);
    const rating = rated.indexOf('href="#reviews"');
    assert.ok(rated.indexOf(available) < rating, locale);
    assert.ok(rating !== -1 && rating < link.index, `${locale}: after rating`);
    assert.match(rated.slice(rating, link.index), /·/);
    const classes = link[0].match(/class="([^"]*)"/)?.[1].split(" ") ?? [];
    for (const name of [
      "text-sm",
      "underline",
      "min-h-[24px]",
      "focus-visible:outline-2",
      "focus-visible:outline-primary-text"
    ])
      assert.ok(classes.includes(name), `${locale}: ${name}`);
    assert.doesNotMatch(link[0], /target=/i);

    const unrated = render({ reviews: noReviews });
    const [plainLink, ...more] = toForm(unrated);
    assert.ok(plainLink, `${locale}: ${unrated}`);
    assert.equal(more.length, 0);
    assert.equal(plainLink[1], title);
    assert.doesNotMatch(unrated, /href="#reviews"/);
    assert.ok(unrated.indexOf(available) < plainLink.index, locale);
    assert.match(
      unrated.slice(unrated.indexOf(available), plainLink.index),
      /·/
    );

    for (const reviews of [null, undefined]) {
      const none = render({ reviews });
      assert.ok(none.includes(available), locale);
      assert.doesNotMatch(none, /review-form|href="#reviews"/);
    }
  }
});

test("the header link is shown exactly when the page has the review form", () => {
  const { render } = loadOverview();
  const { WrapperProduct } = loadProductPage();
  for (const reviews of [reviewed, noReviews, null, undefined]) {
    const page = renderToStaticMarkup(
      React.createElement(WrapperProduct, {
        data: {
          id: "1",
          attributes: { compositeId: "101-blend", odId: "101", reviews }
        }
      })
    );
    const hasForm = page.includes('id="review-form"');
    const hasLink = toForm(render({ reviews })).length === 1;
    assert.equal(hasLink, hasForm, JSON.stringify(reviews));
  }
});

test("the review form id has one definition shared by the link and the section", () => {
  const { REVIEW_FORM_ID } = createLoader({})(
    resolve(src, "utils/catalog/reviews.ts")
  );
  assert.equal(REVIEW_FORM_ID, "review-form");
  const sourceFiles = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return /\.tsx?$/.test(entry.name) ? [path] : [];
    });
  const defining = sourceFiles(src).filter((file) =>
    readFileSync(file, "utf8").includes('"review-form"')
  );
  assert.deepEqual(defining, [resolve(src, "utils/catalog/reviews.ts")]);
});

const findAnchor = (node) => {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findAnchor(child);
      if (found) return found;
    }
    return null;
  }
  if (node.type === "a") return node;
  return findAnchor(node.props?.children);
};

test("both header links jump with the same smooth-scroll helper", () => {
  const { load } = loadOverview();
  const { jumpSmoothly } = load(resolve(src, "utils/smoothJump.ts"));
  const { RatingSummary } = load(
    resolve(src, "componets/molecules/RatingSummary/index.tsx")
  );
  const { ReviewFormLink } = load(
    resolve(src, "componets/molecules/ReviewFormLink/index.tsx")
  );
  const rating = findAnchor(RatingSummary({ reviews: reviewed }));
  const form = findAnchor(ReviewFormLink({}));
  assert.equal(rating.props.href, "#reviews");
  assert.equal(form.props.href, "#review-form");
  assert.equal(rating.props.onClick, jumpSmoothly);
  assert.equal(form.props.onClick, jumpSmoothly);
});

const plainClick = {
  button: 0,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  defaultPrevented: false
};

const jumpPage = (jumpSmoothly, { reduced = false } = {}) => {
  const view = new Target();
  view.timers = [];
  view.queries = [];
  view.matchMedia = (query) => {
    view.queries.push(query);
    return { matches: reduced };
  };
  view.setTimeout = (callback, delay) => {
    view.timers.push({ callback, delay, cleared: false });
    return view.timers.length;
  };
  view.clearTimeout = (id) => {
    if (view.timers[id - 1]) view.timers[id - 1].cleared = true;
  };
  const style = { scrollBehavior: "" };
  const jump = (overrides = {}) => {
    const result = { prevented: false };
    result.cancel = jumpSmoothly({
      ...plainClick,
      ...overrides,
      currentTarget: {
        ownerDocument: { defaultView: view, documentElement: { style } }
      },
      preventDefault: () => (result.prevented = true)
    });
    return result;
  };
  return { view, style, jump, click: (overrides) => jump(overrides).prevented };
};

test("a smooth jump happens only on a plain click without reduced motion and keeps the native anchor jump", () => {
  const { wantsSmoothJump, jumpSmoothly } = createLoader({})(
    resolve(src, "utils/smoothJump.ts")
  );
  const plain = plainClick;
  assert.equal(wantsSmoothJump(plain, false), true);
  assert.equal(wantsSmoothJump(plain, true), false);
  assert.equal(wantsSmoothJump({ ...plain, button: 1 }, false), false);
  for (const key of [
    "altKey",
    "ctrlKey",
    "metaKey",
    "shiftKey",
    "defaultPrevented"
  ])
    assert.equal(wantsSmoothJump({ ...plain, [key]: true }, false), false, key);

  const page = (options) => jumpPage(jumpSmoothly, options);

  const scrolled = page();
  assert.equal(scrolled.click(), false);
  assert.deepEqual(scrolled.view.queries, ["(prefers-reduced-motion: reduce)"]);
  assert.equal(scrolled.style.scrollBehavior, "smooth");
  assert.equal(scrolled.view.count(), 3);
  scrolled.view.emit("scrollend");
  assert.equal(scrolled.style.scrollBehavior, "");
  assert.equal(scrolled.view.count(), 0);
  assert.equal(scrolled.view.timers[0].cleared, true);

  const stalled = page();
  stalled.click();
  assert.equal(stalled.style.scrollBehavior, "smooth");
  assert.ok(stalled.view.timers[0].delay > 0);
  stalled.view.timers[0].callback();
  assert.equal(stalled.style.scrollBehavior, "");
  assert.equal(stalled.view.count(), 0);

  const interrupted = page();
  interrupted.click();
  interrupted.view.emit("pointerdown");
  assert.equal(interrupted.style.scrollBehavior, "");
  assert.equal(interrupted.view.count(), 0);

  const first = page();
  const second = page();
  first.click();
  second.click();
  assert.equal(first.style.scrollBehavior, "");
  assert.equal(first.view.count(), 0);
  assert.equal(second.style.scrollBehavior, "smooth");
  first.view.emit("scrollend");
  assert.equal(second.style.scrollBehavior, "smooth");
  second.view.emit("scrollend");
  assert.equal(second.style.scrollBehavior, "");

  const reduced = page({ reduced: true });
  assert.equal(reduced.click(), false);
  assert.equal(reduced.style.scrollBehavior, "");
  assert.equal(reduced.view.count() + reduced.view.timers.length, 0);

  const modified = page();
  assert.equal(modified.click({ metaKey: true }), false);
  assert.equal(modified.style.scrollBehavior, "");
  assert.equal(modified.view.count() + modified.view.timers.length, 0);
});

test("the one who started a smooth jump can cancel it, and a late cancel touches nothing", () => {
  const { jumpSmoothly } = createLoader({})(
    resolve(src, "utils/smoothJump.ts")
  );
  const page = (options) => jumpPage(jumpSmoothly, options);

  const left = page();
  const { cancel } = left.jump();
  assert.equal(left.style.scrollBehavior, "smooth");
  assert.equal(left.view.count(), 3);
  cancel();
  assert.equal(left.style.scrollBehavior, "");
  assert.equal(left.view.count(), 0);
  assert.equal(left.view.timers[0].cleared, true);

  const again = left.jump();
  assert.equal(left.style.scrollBehavior, "smooth");
  cancel();
  assert.equal(left.style.scrollBehavior, "smooth");
  assert.equal(left.view.count(), 3);
  assert.equal(left.view.timers[1].cleared, false);
  again.cancel();
  again.cancel();
  assert.equal(left.style.scrollBehavior, "");
  assert.equal(left.view.count(), 0);

  const ended = page();
  const finished = ended.jump();
  ended.view.emit("scrollend");
  ended.style.scrollBehavior = "auto";
  finished.cancel();
  assert.equal(ended.style.scrollBehavior, "auto");

  for (const idle of [
    page({ reduced: true }).jump(),
    page().jump({ metaKey: true })
  ]) {
    assert.equal(typeof idle.cancel, "function");
    idle.cancel();
  }
});
