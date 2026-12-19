import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { LIST_CAP, MESSAGE_LIMIT, formatRunReport, splitMessages } = require("../src/supplier-watch/report.js");
const { formatMcpRunReport } = require("../src/supplier-watch/mcp-report.js");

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

describe("supplier watch Telegram report", () => {
  test("a run without changes is one short line", () => {
    assert.deepEqual(formatRunReport(result()), ["Kalyanchik: без змін"]);
    assert.deepEqual(formatRunReport(result({ mode: "report" })), ["Kalyanchik: без змін"]);
  });

  test("the header uses Ukrainian plurals and includes every change", () => {
    for (const [count, word] of [[1, "зміна"], [2, "зміни"], [4, "зміни"], [5, "змін"], [11, "змін"], [12, "змін"], [14, "змін"], [21, "зміна"], [22, "зміни"], [25, "змін"]]) {
      const changes = Array.from({ length: count }, (_, index) =>
        change({ productName: `Product ${index}`, field: "price", from: 1, to: 2 })
      );
      const lines = formatRunReport(result({ apply: { changes } }));
      assert.equal(lines[0], `Kalyanchik: ${count} ${word}`);
      assert.equal(lines.length, count + 1);
      assert.equal(lines.at(-1), `• Product ${count - 1}: 1 → 2 грн`);
    }
  });

  test("prints every kind of change as a plain arrow line", () => {
    const changes = [
      change({ productName: "Шланг Hornet Carbon", field: "purchasePrice", from: 125, to: 130 }),
      change({ productName: "Чаша Oblako M", field: "price", from: 540, to: 570, reason: "min-margin", priceRule: { kind: "fixed" } }),
      change({ productName: "Колба Craft", option: "Червона", field: "numberOf", from: 3, to: 0, reason: "all-suppliers-out", linkCount: 2, sources: [{ supplierName: "Storm", reason: "supplier-gone" }] }),
      change({ productName: "Кальян Hornet", field: "price", from: 900, to: 950, reason: "price-rule", priceRule: { kind: "fixed" } }),
      change({ productName: "Чаша", field: "purchasePrice", from: null, to: 36.5 }),
    ];
    assert.deepEqual(formatRunReport(result({ apply: { changes } })), [
      "Kalyanchik: 5 змін",
      "• Шланг Hornet Carbon: закупка 125 → 130 грн",
      "• Чаша Oblako M: 540 → 570 грн",
      "• Колба Craft (Червона): 3 → 0 шт.",
      "• Кальян Hornet: 900 → 950 грн",
      "• Чаша: закупка — → 36.50 грн",
    ]);
  });

  test("keeps the short new, gone, returned and errors sections", () => {
    const report = sampleResult();
    report.crawl.watches[0].returnedItems = [{ name: "Кальян Hornet Back" }];
    assert.deepEqual(formatRunReport(report), [
      "Kalyanchik: 3 зміни, помилок обходу: 1",
      "• Кальян Hornet Wing: 3200 → 3450 грн",
      "• Кальян Hornet Flash: 4 → 0 шт.",
      "• Кальян Hornet Wing (Червоний): 0 → 10 шт.",
      "",
      "Нові товари (1):",
      "• Кальян Hornet Nova — https://opt.example/10301_kalyan_hornet_nova/",
      "",
      "Зникли в постачальника (1):",
      "• Кальян Hornet Old — https://opt.example/10100_kalyan_hornet_old/",
      "",
      "Знову з'явились у постачальника (1):",
      "• Кальян Hornet Back",
      "",
      "Помилки (1):",
      "• Кальяни Hornet: HTTP 500 — https://opt.example/10200/",
    ]);
    report.crawl.watches[0].newItems = Array.from({ length: LIST_CAP + 5 }, (_, index) => ({ name: `Item ${index}` }));
    const capped = formatRunReport(report);
    assert.ok(capped.includes(`Нові товари (${LIST_CAP + 5}):`));
    assert.equal(capped.filter((line) => line.startsWith("• Item ")).length, LIST_CAP);
    assert.ok(capped.includes("… і ще 5"));
  });

  test("warnings, counters and missed listings alone stay quiet", () => {
    const report = result({
      apply: {
        warnings: [{ productName: "Aroma", code: "price-missing" }],
        unusedSuppliers: [{ supplierName: "Storm", reason: "supplier-report-mode", products: 2 }],
        ownStockProducts: 3,
        ruleProducts: 15,
      },
      crawl: {
        missesCounted: false,
        warnings: [
          { code: "kalyanchik-retail-price-rejected", count: 242, names: ["Hornet A"], dealerRrpRejected: true },
          { code: "kalyanchik-dealer-listing-incomplete", detail: "https://opt.example/unread/" },
        ],
        watches: [watch({ linkedItems: [{ name: "Kaya Groove", stale: true, retailInvalid: true }] })],
      },
    });
    assert.deepEqual(formatRunReport(report), ["Kalyanchik: без змін"]);
    assert.match(formatMcpRunReport(report).join("\n"), /Попередження.*\n• у Kalyanchik дилерські ціни для 242 товарів/);
  });

  test("a failed dealer login is visible in an otherwise successful run", () => {
    const report = result({
      crawl: { ...result().crawl, warnings: [{ code: "dealer-login-failed", message: "the dealer account did not accept the login" }] },
    });
    assert.deepEqual(formatRunReport(report), [
      "Kalyanchik: 0 змін, збоїв читання закупки: 1",
      "Закупку не прочитано: не вдалося увійти в дилерський кабінет",
    ]);
  });

  test("dealer step failures each use one short line and unread listing URLs are counted", () => {
    const report = result({
      crawl: {
        ...result().crawl,
        warnings: [
          { code: "dealer-credentials-missing", message: "credentials missing" },
          { code: "dealer-costs-failed", message: "network or listing error" },
          { code: "dealer-listing-failed", detail: "https://opt.example/a/, https://opt.example/b/" },
          { code: "kalyanchik-dealer-listing-incomplete", detail: "https://opt.example/unread/" },
        ],
      },
    });
    assert.deepEqual(formatRunReport(report), [
      "Kalyanchik: 0 змін, збоїв читання закупки: 3",
      "Закупку не прочитано: не задано дані для входу в дилерський кабінет",
      "Закупку не прочитано: помилка під час читання дилерських цін",
      "Закупку не прочитано: збій у лістингах (2)",
    ]);
  });

  test("report-only and fully blocked changes are labelled as unapplied", () => {
    const planned = change({ field: "price", from: 1, to: 2, status: "planned" });
    const blocked = { changedProducts: 1, linkedProducts: 2, maxChangeShare: 0.3 };
    assert.deepEqual(formatRunReport(result({ mode: "report", apply: { changes: [planned] } })), [
      "Kalyanchik: 1 зміна (лише звіт, не застосовано)",
      "• Кальян Hornet Wing: 1 → 2 грн",
    ]);
    assert.deepEqual(formatRunReport(result({ status: "blocked", reason: { code: "max-change-share" }, apply: { changes: [planned], written: 0, blocked } })), [
      "Kalyanchik: 1 зміну не застосовано (запобіжник)",
      "Спрацював запобіжник: змінилось би 1 з 2 прив'язаних товарів, ліміт 30%",
      "• Кальян Hornet Wing: 1 → 2 грн",
    ]);
  });

  test("a block after some writes shows how many changes applied and how many stopped", () => {
    const changes = [
      change({ field: "price", from: 1, to: 2 }),
      change({ productName: "Чаша", field: "numberOf", from: 1, to: 0, status: "skipped", skipCode: "max-change-share" }),
    ];
    const blocked = { changedProducts: 2, linkedProducts: 3, maxChangeShare: 0.3 };
    assert.deepEqual(formatRunReport(result({
      status: "blocked", reason: { code: "max-change-share" }, apply: { changes, written: 1, blocked },
    })), [
      "Kalyanchik: 1 зміна, 1 не застосовано (запобіжник)",
      "Спрацював запобіжник: змінилось би 2 з 3 прив'язаних товарів, ліміт 30%",
      "• Кальян Hornet Wing: 1 → 2 грн",
      "",
      "Не змінено (1):",
      "• Чаша: 1 → 0 шт. — спрацював запобіжник",
    ]);
  });

  test("a successful run with every write skipped identifies unwritten changes in its header", () => {
    const changes = [change({ field: "price", from: 1, to: 2, status: "skipped", skipCode: "product-busy" })];
    assert.deepEqual(formatRunReport(result({ apply: { changes, written: 0 } })), [
      "Kalyanchik: 0 змін, 1 не записано",
      "",
      "Не змінено (1):",
      "• Кальян Hornet Wing: 1 → 2 грн — товар зайнятий",
    ]);
  });

  test("a failed write lists applied and unwritten changes and a failed refresh", () => {
    const changes = [
      change({ field: "price", from: 1, to: 2 }),
      change({ productName: "Чаша", field: "numberOf", from: 1, to: 0, status: "not-applied" }),
    ];
    assert.deepEqual(formatRunReport(result({
      status: "failed",
      reason: { code: "apply-error", message: "write\nfailed" },
      apply: { changes, written: 1 },
      refresh: { ok: false },
    })), [
      "Kalyanchik: обхід не вдався",
      "Обхід: помилка — помилка під час запису змін: write failed",
      "Сайт не оновлено: оновіть вітрину в адмінці",
      "• Кальян Hornet Wing: 1 → 2 грн",
      "",
      "Не змінено (1):",
      "• Чаша: 1 → 0 шт. — помилка запису",
    ]);
    assert.deepEqual(formatRunReport(result({ refresh: { ok: false } })), [
      "Kalyanchik: 0 змін, сайт не оновлено",
      "Сайт не оновлено: оновіть вітрину в адмінці",
    ]);
  });

  test("failed, partial and skipped runs have one status line", () => {
    const failedWatch = watch({ status: "failed", reason: { code: "listing-error", status: 503, message: "the category could not be read" } });
    assert.deepEqual(formatRunReport(result({ status: "failed", crawl: { watches: [failedWatch] } })), [
      "Kalyanchik: обхід не вдався",
      "Обхід: помилка — не вдалося прочитати лістинг (HTTP 503)",
    ]);
    assert.deepEqual(formatRunReport(result({ status: "partial", crawl: { watches: [watch(), failedWatch] } })), [
      "Kalyanchik: 0 змін, обхід частковий",
      "Обхід: частково, не вдалося обійти 1 з 2 правил",
    ]);
    assert.deepEqual(formatRunReport(result({ status: "skipped", reason: { code: "no-watches" } })), [
      "Kalyanchik: обхід пропущено",
      "Обхід пропущено: немає увімкнених правил",
    ]);
  });

  test("shows a failed watch's listing shrink in Ukrainian", () => {
    const reason = { code: "listing-shrank", listed: 12, previous: 40, runsLeft: 2, message: "listing has 12 items" };
    const report = result({ status: "failed", crawl: { watches: [watch({ status: "failed", reason })] } });
    const [header, failure] = formatRunReport(report);
    assert.equal(header, "Kalyanchik: обхід не вдався");
    assert.match(failure, /у лістингу 12 товарів, минулого разу було 40/);
  });

  test("all failed migrations list the product to link manually", () => {
    const linkMigrationProblems = Array.from({ length: LIST_CAP + 1 }, (_, index) => ({
      product: `p${index}`, code: "different-items",
    }));
    const lines = formatRunReport(result({ linkMigrationProblems }));
    assert.equal(lines[0], `Kalyanchik: 0 змін, не перенесено прив'язок: ${LIST_CAP + 1}`);
    assert.ok(lines.includes(`Прив'язки, які не вдалося перенести (${LIST_CAP + 1}):`));
    assert.equal(lines.at(-1), `• p${LIST_CAP}: різні товари постачальника у версіях товару — прив'яжіть вручну`);
  });
});

describe("supplier watch MCP report", () => {
  test("a run without changes is one short line", () => {
    assert.deepEqual(formatMcpRunReport(result()), ["Kalyanchik: змін немає, переглянуто 24 товарів постачальника."]);
  });

  test("lists applied prices and stock, new and gone items, warnings and errors", () => {
    const text = formatMcpRunReport(sampleResult()).join("\n");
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
    const text = formatMcpRunReport(report).join("\n");
    assert.match(text, /Режим: лише звіт, у каталозі нічого не змінено/);
    assert.match(text, /Ціни, які було б змінено \(1\)/);
    assert.match(text, /Наявність, яку було б змінено \(2\)/);
    assert.doesNotMatch(text, /Змінено ціни/);

    const blocked = sampleResult();
    blocked.status = "blocked";
    blocked.reason = { code: "max-change-share", message: "x" };
    blocked.apply.written = 0;
    for (const item of blocked.apply.changes) item.status = "planned";
    blocked.apply.blocked = { code: "max-change-share", changedProducts: 30, linkedProducts: 40, maxChangeShare: 0.3 };
    const blockedText = formatMcpRunReport(blocked).join("\n");
    assert.match(blockedText, /Зміни не застосовано, спрацював запобіжник: змінилось би 30 з 40 прив'язаних товарів, ліміт 30%/);
    assert.match(blockedText, /Ціни, які було б змінено/);
  });

  test("explains skipped, failed and partial runs and uncounted misses", () => {
    assert.match(
      formatMcpRunReport(result({ status: "skipped", reason: { code: "already-running" }, crawl: null })).join("\n"),
      /Обхід пропущено: інший обхід цього постачальника ще триває/
    );
    assert.match(
      formatMcpRunReport(result({ status: "failed", reason: { code: "unexpected-error", message: "boom" } })).join("\n"),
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
    const text = formatMcpRunReport(partial).join("\n");
    assert.match(text, /Обхід: частково, не вдалося обійти 1 з 2 правил/);
    assert.match(text, /Зниклі товари цього разу не рахувались: не всі правила обійдено успішно/);
    assert.match(text, /• Чаші: не вдалося обійти — HTTP 503/);
    assert.match(text, /заборонену категорію https:\/\/opt\.example\/nakladki\/ не вдалося прочитати/);

    const subset = result({ crawl: { ...result().crawl, partialRun: true, missesCounted: false } });
    assert.match(formatMcpRunReport(subset).join("\n"), /обійдено лише частину правил/);
  });

  test("the safety valve message names the limit with its floor", () => {
    const blocked = sampleResult();
    blocked.status = "blocked";
    blocked.reason = { code: "max-change-share", message: "x" };
    blocked.apply.blocked = { code: "max-change-share", changedProducts: 7, linkedProducts: 8, maxChangeShare: 0.3, minChangeFloor: 5, allowedChanges: 5 };
    assert.match(formatMcpRunReport(blocked).join("\n"), /змінилось би 7 з 8 прив'язаних товарів, ліміт 5 \(30%, але не менше 5\)/);
  });

  test("a changed supplier link is reported with the same apostrophe as other warnings", () => {
    const report = result({
      apply: {
        ...result().apply,
        warnings: [{ productDocumentId: "p1", productName: "Кальян Hornet Wing", code: "supplier-item-changed" }],
      },
    });
    assert.match(formatMcpRunReport(report).join("\n"), /Кальян Hornet Wing: прив'язка або ідентифікатор позиції постачальника змінилися/);
  });

  test("a restock hold is reported with the Kyiv date it ends", () => {
    const report = result({
      apply: {
        ...result().apply,
        warnings: [{ productDocumentId: "p5", productName: "Вугілля Cocoyaya", code: "restock-held", option: null, until: "2026-12-22T22:30:00.000Z" }],
      },
    });
    assert.match(
      formatMcpRunReport(report).join("\n"),
      /• Вугілля Cocoyaya: товар знято з продажу командою 🚫 у замовленні, наявність не повертається до 23\.12/
    );
  });

  test("a restock hold without a valid date still renders", () => {
    for (const until of [undefined, null, "not a date"]) {
      const report = result({
        apply: { ...result().apply, warnings: [{ productDocumentId: "p5", productName: "Вугілля Cocoyaya", code: "restock-held", option: null, until }] },
      });
      assert.match(formatMcpRunReport(report).join("\n"), /наявність не повертається до \?/);
    }
  });

  test("items left out of the work list are reported by why they were left out", () => {
    const report = result({
      status: "partial",
      apply: {
        ...result().apply,
        warnings: [{ productDocumentId: "p5", productName: "Кальян Hornet Duo", code: "stock-rows-differ", option: null }],
        excluded: [
          { documentId: "i1", externalId: "1", name: "Кальян Hornet Missed", url: "https://opt.example/1/", watchDocumentId: "w1", reason: "not-seen-this-run" },
          { documentId: "i2", externalId: "2", name: "Чаша з невдалого правила", url: null, watchDocumentId: "w2", reason: "not-seen-this-run" },
          { documentId: "i3", externalId: "3", name: "Чаша без власника", url: null, watchDocumentId: null, reason: "not-seen-this-run" },
          { documentId: "i4", externalId: "4", name: "Кальян Hornet Broken", url: null, watchDocumentId: "w1", reason: "page-error" },
        ],
      },
      crawl: {
        ...result().crawl,
        status: "partial",
        missesCounted: false,
        bannedListings: [{ url: "https://opt.example/uk/nakladki/", status: "failed", reason: { code: "banned-url-invalid" } }],
        watches: [watch(), watch({ watch: { documentId: "w2", title: "Чаші" }, status: "failed", reason: { code: "banned-url-invalid", url: "https://opt.example/uk/nakladki/" } })],
      },
    });
    const text = formatMcpRunReport(report).join("\n");
    assert.match(text, /• Кальян Hornet Missed: цього разу немає в лістингу постачальника, ціну й наявність не змінено — https:\/\/opt\.example\/1\//);
    assert.match(text, /• Кальян Hornet Broken: картку постачальника не вдалося відкрити/);
    assert.match(text, /• 2 прив'язаних товарів постачальника не перевірено: їхні правила не обійдено/);
    assert.doesNotMatch(text, /невдалого правила: /);
    assert.match(text, /• Кальян Hornet Duo: версії товару .* мають різну наявність, наявність не змінено/);
    assert.match(text, /заборонену категорію https:\/\/opt\.example\/uk\/nakladki\/ не вдалося розібрати адаптером/);
    assert.match(text, /• Чаші: не вдалося обійти — заборонену категорію https:\/\/opt\.example\/uk\/nakladki\/ не вдалося розібрати/);
  });

  test("an apply run that threw midway lists only written changes as changed", () => {
    const report = result({
      status: "failed",
      reason: { code: "apply-error", message: "connection terminated" },
      apply: {
        ...result().apply,
        written: 1,
        changes: [
          change({ productName: "Written", field: "price", from: 100, to: 200, reason: "price-changed", status: "applied" }),
          change({ productDocumentId: "p2", productName: "Skipped", field: "price", from: 100, to: 200, reason: "price-changed", status: "skipped" }),
          change({ productDocumentId: "p3", productName: "Never written", field: "numberOf", from: 4, to: 0, reason: "supplier-out-of-stock", status: "not-applied" }),
        ],
        warnings: [{ productDocumentId: "p2", productName: "Skipped", code: "product-busy", option: null }],
      },
      refresh: { ok: false, status: null, error: "UNREACHABLE" },
    });
    const text = formatMcpRunReport(report).join("\n");
    assert.match(text, /Обхід: помилка — помилка під час запису змін: connection terminated/);
    assert.match(text, /До помилки записано зміни 1 товарів; решту не записано/);
    assert.match(text, /Сайт не оновлено: вітрина показує старі ціни й наявність/);
    assert.match(text, /Змінено ціни \(1\):\n• Written: 100 → 200 грн\n/);
    assert.doesNotMatch(text, /Змінено наявність/);
    assert.match(
      text,
      /Не змінено \(2\):\n• ціна, Skipped: 100 → 200 грн — пропущено, див\. попередження\n• наявність, Never written: 4 → 0 шт\., немає в постачальника — не записано через помилку/
    );
    assert.match(text, /• Skipped: товар був зайнятий замовленням/);
  });

  test("a failed storefront refresh is reported even when every change was written", () => {
    const report = sampleResult();
    report.refresh = { ok: false, status: 500 };
    assert.match(formatMcpRunReport(report).join("\n"), /Обхід: успішно\nСайт не оновлено/);
    report.refresh = { ok: true, status: 200 };
    assert.doesNotMatch(formatMcpRunReport(report).join("\n"), /Сайт не оновлено/);
  });

  test("gone items say whether our products were zeroed", () => {
    const gone = (fields) => ({ documentId: fields.documentId, externalId: fields.documentId, name: fields.name, url: null, linkedProducts: [], previousState: "new", ...fields });
    const report = (mode, status) =>
      result({
        mode,
        crawl: {
          ...result().crawl,
          watches: [
            watch({
              goneItems: [
                gone({ documentId: "g1", name: "Zeroed", linkedProducts: ["p1"], previousState: "linked" }),
                gone({ documentId: "g2", name: "Already empty", linkedProducts: ["p2"], previousState: "linked" }),
                gone({ documentId: "g3", name: "Ignored", previousState: "ignored" }),
                gone({ documentId: "g4", name: "Unlinked" }),
              ],
            }),
          ],
        },
        apply: {
          ...result().apply,
          changes: [
            change({
              supplierItemDocumentId: "g1",
              productName: "Ours",
              field: "numberOf",
              from: 3,
              to: 0,
              reason: "supplier-gone",
              sources: [{ supplierItemDocumentId: "g1", reason: "supplier-gone" }],
              status,
            }),
          ],
        },
      });
    const applied = formatMcpRunReport(report("apply", "applied")).join("\n");
    assert.match(applied, /• Zeroed — наявність наших товарів обнулено/);
    assert.match(applied, /• Already empty — прив'язаний до наших товарів, наявність не змінено/);
    assert.match(applied, /• Ignored — був у проігнорованих, наших товарів не стосується/);
    assert.match(applied, /• Unlinked — не прив'язаний до наших товарів/);
    assert.match(formatMcpRunReport(report("report", "planned")).join("\n"), /• Zeroed — наявність наших товарів було б обнулено/);
    assert.match(formatMcpRunReport(report("apply", "skipped")).join("\n"), /• Zeroed — наявність наших товарів не обнулено, див\. попередження/);
  });

  test("a supplier left out of the decision is listed once without breaking a quiet report", () => {
    const unusedSuppliers = [
      { supplierDocumentId: "s2", supplierName: "Storm Hookah", reason: "supplier-report-mode", products: 3 },
      { supplierDocumentId: "s3", supplierName: "Old", reason: "supplier-disabled", products: 1 },
      { supplierDocumentId: "s1", supplierName: "Kalyanchik", reason: "item-ignored", products: 2 },
    ];
    assert.deepEqual(formatMcpRunReport(result({ apply: { ...result().apply, unusedSuppliers } })), ["Kalyanchik: змін немає, переглянуто 24 товарів постачальника."]);
    const text = formatMcpRunReport(
      result({ apply: { ...result().apply, unusedSuppliers, warnings: [{ productName: "Aroma", code: "price-missing", supplierName: "Kalyanchik" }] } })
    ).join("\n");
    assert.match(text, /• Aroma: у Kalyanchik товар є в наявності, але без ціни, тож ціну не змінено/);
    assert.match(
      text,
      /Не враховано \(3\):\n• Storm Hookah: постачальник у режимі звіту, його дані не враховано для 3 прив'язаних товарів\n• Old: постачальника вимкнено, його дані не враховано для 1 прив'язаних товарів\n• Kalyanchik: товари в ручному ігнорі не враховано для 2 прив'язаних товарів/
    );
  });

  test("a dealer price problem of the crawl is one warning line, so the report is not quiet", () => {
    const warned = (warnings) => formatMcpRunReport(result({ crawl: { ...result().crawl, warnings } })).join("\n");
    const missing = warned([{ code: "dealer-credentials-missing", message: "not set" }]);
    assert.match(missing, /Попередження \(1\):\n• ціни закупки не прочитано: не задано STORM_DEALER_EMAIL або STORM_DEALER_PASSWORD, закупка лишається попередня/);
    const refused = warned([{ code: "dealer-login-failed", message: "the dealer account did not accept the login" }]);
    assert.match(refused, /не вдалося увійти в дилерський кабінет постачальника \(кабінет не прийняв вхід\)/);
    assert.doesNotMatch(refused, /did not accept/);
    assert.match(warned([{ code: "dealer-login-failed", message: "the dealer login request failed: HTTP 503", detail: "HTTP 503" }]), /кабінет постачальника \(HTTP 503\), закупка/);
    const listing = warned([{ code: "dealer-listing-failed", message: "dealer prices were not read from https://x/a: HTTP 404", detail: "https://x/a" }]);
    assert.match(listing, /прочитано не з усіх лістингів \(https:\/\/x\/a\), для решти/);
    assert.match(warned([{ code: "something-new", message: "plain message" }]), /• plain message/);
    assert.deepEqual(formatMcpRunReport(result({ crawl: { ...result().crawl, warnings: [] } })), formatMcpRunReport(result()));
  });

  test("dealer warnings appear first even when product warnings fill the section", () => {
    const warnings = Array.from({ length: 15 }, (_, index) => ({
      code: "price-missing", productName: `Product ${index}`,
    }));
    const text = formatMcpRunReport(result({
      crawl: { ...result().crawl, warnings: [{ code: "kalyanchik-retail-price-rejected", count: 5, names: ["Hornet A", "Hornet B", "Hornet C"] }] },
      apply: { ...result().apply, warnings },
    })).join("\n");
    assert.match(text, /Попередження \(16\):\n• у Kalyanchik дилерська ціна збігається з РРЦ для 5 товарів \(Hornet A, Hornet B, Hornet C\)[^\n]+\n• Product 0:/);
    assert.match(text, /… і ще 1/);
    assert.doesNotMatch(text, /Product 14:/);
  });

  test("own stock products are only counted, in one line", () => {
    const own = (fields = {}) => result({ ...fields, apply: { ...result().apply, ownStockProducts: 3, ...fields.apply } });
    assert.deepEqual(formatMcpRunReport(own()), [
      "Kalyanchik: змін немає, переглянуто 24 товарів постачальника.",
      "3 товарів на нашому складі — не перевіряються",
    ]);
    const lines = formatMcpRunReport(own({ apply: { changedProducts: 1, written: 1, changes: [change({ field: "price", from: 1, to: 2, reason: "price-changed" })] } }));
    assert.equal(lines.filter((line) => line.includes("на нашому складі")).length, 1);
    assert.equal(lines[3], "3 товарів на нашому складі — не перевіряються");
    assert.deepEqual(formatMcpRunReport(result({ apply: { ...result().apply, ownStockProducts: 0 } })), formatMcpRunReport(result()));
  });

  test("a gone item linked only to our own stock says it is not checked", () => {
    const goneItems = [{ documentId: "g5", externalId: "g5", name: "Own", url: null, linkedProducts: ["p9"], ownStockOnly: true, previousState: "linked" }];
    const text = formatMcpRunReport(result({ crawl: { ...result().crawl, watches: [watch({ goneItems })] } })).join("\n");
    assert.match(text, /• Own — прив'язаний лише до товарів нашого складу, їх не перевіряємо/);
  });

  test("products the links migration could not link are named", () => {
    const text = formatMcpRunReport(
      result({
        linkMigrationProblems: [
          { product: "p1", productName: "Aroma", code: "different-items" },
          { product: "p2", productName: null, code: "migration-error", message: "deadlock" },
        ],
      })
    ).join("\n");
    assert.match(text, /Прив'язки, які не вдалося перенести \(2\):/);
    assert.match(text, /• Aroma: не вдалося перенести прив'язку до постачальника \(версії товару .* прив'язані до різних товарів постачальника\) — прив'яжіть вручну через supplier_watch_link/);
    assert.match(text, /• p2: не вдалося перенести прив'язку до постачальника \(помилка: deadlock\)/);
  });

  test("broken links and items whose page this run did not read are explained", () => {
    const text = formatMcpRunReport(
      result({
        apply: {
          ...result().apply,
          warnings: [{ productDocumentId: "p6", productName: "Кальян Half", code: "broken-link", option: null }],
          excluded: [{ documentId: "i5", externalId: "5", name: "Кальян Late", url: "https://opt.example/5/", watchDocumentId: "w1", reason: "page-not-read-this-run" }],
        },
      })
    ).join("\n");
    assert.match(text, /• Кальян Half: одна з прив'язок товару вказує на товар постачальника чи постачальника, якого вже немає в базі, тож наявність не обнулюється; видаліть цю прив'язку/);
    assert.match(text, /• Кальян Late: дані постачальника цього разу не оновлено .* перевірю наступного обходу — https:\/\/opt\.example\/5\//);
  });

  test("a product linked to several suppliers names the supplier that decided, and stale data of another supplier is explained", () => {
    const kalyanchik = { supplierDocumentId: "s1", supplierName: "Kalyanchik", supplierItemDocumentId: "i1" };
    const storm = { supplierDocumentId: "s2", supplierName: "Storm Hookah", supplierItemDocumentId: "i9" };
    const text = formatMcpRunReport(
      result({
        apply: {
          ...result().apply,
          changes: [
            change({ productName: "Aroma", field: "price", from: 1000, to: 1200, reason: "price-changed", linkCount: 2, sources: [storm] }),
            change({ productName: "Aroma", field: "numberOf", from: 0, to: 10, reason: "supplier-in-stock", linkCount: 2, sources: [storm] }),
            change({
              productName: "Totem",
              field: "numberOf",
              from: 4,
              to: 0,
              reason: "all-suppliers-out",
              linkCount: 2,
              sources: [
                { ...kalyanchik, reason: "supplier-out-of-stock" },
                { ...storm, reason: "supplier-gone" },
              ],
            }),
            change({ productName: "Single", field: "price", from: 1, to: 2, reason: "price-changed", linkCount: 1, sources: [kalyanchik] }),
          ],
          warnings: [
            {
              productDocumentId: "p7",
              productName: "Gramm",
              code: "other-supplier-stale",
              held: { stock: true, price: false },
              staleSources: [{ ...storm, reason: "no-successful-full-run" }],
            },
          ],
        },
      })
    ).join("\n");
    assert.match(text, /• Aroma: 1000 → 1200 грн, за даними Storm Hookah/);
    assert.match(text, /• Aroma: 0 → 10 шт\., є в постачальника, за даними Storm Hookah/);
    assert.match(text, /• Totem: 4 → 0 шт\., немає в жодного прив'язаного постачальника \(Kalyanchik: немає; Storm Hookah: зник\)/);
    assert.match(text, /• Single: 1 → 2 грн\n/);
    assert.match(text, /• Gramm: немає свіжих даних іншого прив'язаного постачальника \(Storm Hookah — останній повний обхід не вдався\), тож наявність не змінено/);
  });

  test("a shrunk listing explains how its new count becomes the baseline", () => {
    const shrunk = (listed, runsLeft) =>
      formatMcpRunReport(
        result({
          status: "failed",
          crawl: {
            ...result().crawl,
            status: "failed",
            watches: [watch({ status: "failed", reason: { code: "listing-shrank", message: "x", listed, previous: 40, runsLeft } })],
          },
        })
      ).join("\n");
    assert.match(shrunk(12, 2), /у лістингу 12 товарів, минулого разу було 40\. Якщо стільки ж буде у 2 наступних обходах поспіль, це число стане новою базою; щоб прийняти його одразу, очистіть lastListedCount у правилі/);
    assert.match(shrunk(0, 1), /лістинг порожній, минулого разу було 40\. Якщо стільки ж буде на наступному обході/);
  });

  test("long lists are capped", () => {
    const report = result();
    report.crawl.watches[0].newItems = Array.from({ length: LIST_CAP + 5 }, (_, index) => ({ name: `Item ${index}`, price: 100, url: `https://x/${index}` }));
    const lines = formatMcpRunReport(report);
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
