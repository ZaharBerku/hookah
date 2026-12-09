import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { LIST_CAP, MESSAGE_LIMIT, formatRunReport, splitMessages } = require("../src/supplier-watch/report.js");

const counts = (listed) => ({ listed, listingPages: 1, productPages: 0, productPageErrors: 0, created: 0, updated: 0, unchanged: listed, missed: 0, gone: 0, writeErrors: 0 });

const watch = (fields = {}) => ({
  watch: { documentId: "w1", title: "Кальяни Hornet", listingUrl: "https://opt.example/kaljany/" },
  status: "ok",
  reason: null,
  counts: counts(24),
  newItems: [],
  changedItems: [],
  ignoredItems: [],
  returnedItems: [],
  missedItems: [],
  goneItems: [],
  linkedItems: [],
  errors: [],
  ...fields,
});

const result = (fields = {}) => ({
  supplier: { documentId: "s1", name: "Kalyanchik", adapter: "kalyanchik-opt" },
  mode: "apply",
  requestedMode: null,
  status: "ok",
  reason: null,
  startedAt: "2026-12-09T03:00:00.000Z",
  finishedAt: "2026-12-09T03:05:00.000Z",
  crawl: { status: "ok", reason: null, partialRun: false, missesCounted: true, bannedListings: [], watches: [watch()] },
  apply: { linkedProducts: 10, changedProducts: 0, maxChangeShare: 0.3, blocked: null, written: 0, changes: [], warnings: [], heldBack: [], excluded: [] },
  refresh: null,
  ...fields,
});

const change = (fields) => ({
  productDocumentId: "p1",
  productName: "Кальян Hornet Wing",
  productPublished: true,
  supplierItemDocumentId: "i1",
  itemName: "Кальян Hornet Wing",
  itemUrl: "https://opt.example/10277_kalyan_hornet_wing/",
  option: null,
  status: "applied",
  ...fields,
});

const sampleResult = () =>
  result({
    apply: {
      linkedProducts: 40,
      changedProducts: 3,
      maxChangeShare: 0.3,
      blocked: null,
      written: 3,
      changes: [
        change({ field: "price", from: 3200, to: 3450, reason: "price-changed" }),
        change({ productDocumentId: "p2", productName: "Кальян Hornet Flash", field: "numberOf", from: 4, to: 0, reason: "supplier-out-of-stock" }),
        change({ productDocumentId: "p3", productName: "Кальян Hornet Wing", option: "Червоний", field: "numberOf", from: 0, to: 10, reason: "option-in-stock" }),
      ],
      warnings: [{ productDocumentId: "p4", productName: "Кальян Hornet Mini", code: "options-missing", option: "Синій" }],
      heldBack: [],
      excluded: [],
    },
    crawl: {
      status: "ok",
      reason: null,
      partialRun: false,
      missesCounted: true,
      bannedListings: [],
      watches: [
        watch({
          newItems: [{ documentId: "i9", externalId: "10301", name: "Кальян Hornet Nova", price: 4100, url: "https://opt.example/10301_kalyan_hornet_nova/" }],
          goneItems: [{ documentId: "i8", externalId: "10100", name: "Кальян Hornet Old", url: "https://opt.example/10100_kalyan_hornet_old/" }],
          linkedItems: [{ documentId: "i7", externalId: "10200", name: "Кальян Hornet Stale", url: "https://opt.example/10200/", stale: true }],
          errors: [{ code: "product-page", url: "https://opt.example/10200/", message: "HTTP 500" }],
        }),
      ],
    },
  });

describe("supplier watch report", () => {
  test("a run without changes is one short line", () => {
    assert.deepEqual(formatRunReport(result()), ["Kalyanchik: змін немає, переглянуто 24 товарів постачальника."]);
  });

  test("lists applied prices and stock, new and gone items, warnings and errors", () => {
    const text = formatRunReport(sampleResult()).join("\n");
    assert.match(text, /^Моніторинг постачальника: Kalyanchik\nРежим: застосування змін\nОбхід: успішно/);
    assert.match(text, /Змінено ціни \(1\):\n• Кальян Hornet Wing: 3200 → 3450 грн/);
    assert.match(text, /Змінено наявність \(2\):\n• Кальян Hornet Flash: 4 → 0 шт\., немає в постачальника\n• Кальян Hornet Wing \(Червоний\): 0 → 10 шт\., колір є в постачальника/);
    assert.match(text, /Нові товари \(1\):\n• Кальян Hornet Nova — 4100 грн — https:\/\/opt\.example\/10301_kalyan_hornet_nova\//);
    assert.match(text, /Зникли в постачальника \(1\):\n• Кальян Hornet Old — https:\/\/opt\.example\/10100_kalyan_hornet_old\//);
    assert.match(text, /Попередження \(2\):\n• Кальян Hornet Mini: постачальник не показав жодного кольору, наявність кольору «Синій» не змінено/);
    assert.match(text, /• Кальян Hornet Stale: картку постачальника не вдалося відкрити/);
    assert.match(text, /Помилки \(1\):\n• Кальяни Hornet: https:\/\/opt\.example\/10200\/ — HTTP 500/);
    assert.match(text, /• Кальяни Hornet: у лістингу 24, нових 1, зникло 1, помилок 1/);
  });

  test("report mode and a blocked run say what would change", () => {
    const report = sampleResult();
    report.mode = "report";
    for (const item of report.apply.changes) item.status = "planned";
    const text = formatRunReport(report).join("\n");
    assert.match(text, /Режим: лише звіт, у каталозі нічого не змінено/);
    assert.match(text, /Ціни, які було б змінено \(1\)/);
    assert.match(text, /Наявність, яку було б змінено \(2\)/);
    assert.doesNotMatch(text, /Змінено ціни/);

    const blocked = sampleResult();
    blocked.status = "blocked";
    blocked.reason = { code: "max-change-share", message: "x" };
    blocked.apply.blocked = { code: "max-change-share", changedProducts: 30, linkedProducts: 40, maxChangeShare: 0.3 };
    const blockedText = formatRunReport(blocked).join("\n");
    assert.match(blockedText, /Зміни не застосовано, спрацював запобіжник: змінилось би 30 з 40 прив'язаних товарів, ліміт 30%/);
    assert.match(blockedText, /Ціни, які було б змінено/);
  });

  test("explains skipped, failed and partial runs and uncounted misses", () => {
    assert.match(
      formatRunReport(result({ status: "skipped", reason: { code: "already-running" }, crawl: null })).join("\n"),
      /Обхід пропущено: інший обхід цього постачальника ще триває/
    );
    assert.match(
      formatRunReport(result({ status: "failed", reason: { code: "unexpected-error", message: "boom" } })).join("\n"),
      /Обхід: помилка — неочікувана помилка: boom/
    );
    const partial = result({
      status: "partial",
      crawl: {
        status: "partial",
        reason: null,
        partialRun: false,
        missesCounted: false,
        bannedListings: [{ url: "https://opt.example/nakladki/", status: "failed" }],
        watches: [watch(), watch({ watch: { documentId: "w2", title: "Чаші" }, status: "failed", reason: { code: "listing-error", message: "HTTP 503" } })],
      },
    });
    const text = formatRunReport(partial).join("\n");
    assert.match(text, /Обхід: частково, не вдалося обійти 1 з 2 правил/);
    assert.match(text, /Зниклі товари цього разу не рахувались: не всі правила обійдено успішно/);
    assert.match(text, /• Чаші: не вдалося обійти — HTTP 503/);
    assert.match(text, /заборонену категорію https:\/\/opt\.example\/nakladki\/ не вдалося прочитати/);

    const subset = result({ crawl: { ...result().crawl, partialRun: true, missesCounted: false } });
    assert.match(formatRunReport(subset).join("\n"), /обійдено лише частину правил/);
  });

  test("long lists are capped", () => {
    const report = result();
    report.crawl.watches[0].newItems = Array.from({ length: LIST_CAP + 5 }, (_, index) => ({ name: `Item ${index}`, price: 100, url: `https://x/${index}` }));
    const lines = formatRunReport(report);
    assert.equal(lines.filter((line) => line.startsWith("• Item ")).length, LIST_CAP);
    assert.ok(lines.includes("… і ще 5"));
    assert.ok(lines.includes(`Нові товари (${LIST_CAP + 5}):`));
  });

  test("messages split between lines and stay within the limit", () => {
    const lines = Array.from({ length: 300 }, (_, index) => `• line ${index} ${"x".repeat(40)}`);
    const messages = splitMessages(lines);
    assert.ok(messages.length > 1);
    for (const message of messages) assert.ok(message.length <= MESSAGE_LIMIT);
    assert.deepEqual(messages.join("\n").split("\n"), lines, "no line is cut or lost");

    const long = splitMessages(["short", "y".repeat(MESSAGE_LIMIT + 10)]);
    assert.deepEqual(long.map((message) => message.length), [5, MESSAGE_LIMIT, 10]);
    assert.deepEqual(splitMessages(["a", "", "b"], 3), ["a", "b"], "blank lines at a message edge are dropped");
  });
});
