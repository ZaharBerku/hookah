"use strict";

const { STATUS, REASON, REFUND } = require("../api/order/utils/order-domain");
const { MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } = require("../api/order/utils/order-limits");
const { ACTION_LABELS, ADMIN_PANEL, PAYMENT_SET, REASON_HEADER } = require("../api/order/utils/order-uk");

const TEXT_MAX = 4096;
const ITEM_LABELS = ["Назва", "Кількість", "Ціна", "Знижка"].map((label) => `<b>${label}:</b>`);

const continuationTitle = (orderId, part) => `🛒 <b>Замовлення № ${orderId} · частина ${part}</b>`;
const FORWARDED_CONTINUATION = /^🛒 Замовлення № (\d+) · частина (\d+)$/u;

const EMOJI_BY_STATUS = {
  [STATUS.processing]: "🔄",
  [STATUS.confirmed]: "👌",
  [STATUS.shipped]: "📦",
  [STATUS.done]: "✅",
  [STATUS.cancelled]: "❌",
};

const STATUS_BY_EMOJI = Object.fromEntries(
  Object.entries(EMOJI_BY_STATUS).map(([status, emoji]) => [emoji, status])
);

const REASON_LABEL = {
  [REASON.clientRefused]: "➖ клієнт відмовився",
  [REASON.supplierOut]: "🚫 немає у постачальника",
};

const retryWarning = (change) =>
  `Не вдалося підтвердити ${change}. Бот може повторити спробу автоматично. Не надсилай команду ще раз. Зачекай і перевір замовлення в адмінці.`;

const ARTICLE_EXAMPLE = "🛒 67001 ✖️ 1, 67002 ✖️ 1";

const REPLIES = {
  dispatchHeld:
    "Перевір пакування, згоду, комплектацію й оплату в картці. До передачі зніми помилкову ТТН. " +
    "Якщо посилку вже передали, звір відправлення з менеджером.\n" +
    "До передачі й без ТТН зв’яжися з покупцем. Помилкову пропозицію він може відхилити в кабінеті. " +
    "Відмова не усуває нестачу. Погодь із покупцем пропозицію без відсутніх позицій.",
  basketTracked: "До замовлення вже додано ТТН. Якщо вона помилкова й посилку ще не передали, зніми ТТН і запропонуй зміну знову.",
  basketDispatched: "Після відправлення склад і залишки не змінюємо. Звір замовлення з менеджером.",
  orderDone: "Замовлення вже виконано. Склад і залишки не змінено. Питання щодо повернення узгодь із менеджером.",
  proposed: "Покупець побачить пропозицію в кабінеті. Склад замовлення зміниться після його згоди.",
  edited: "Команду не виконано, бо коментар відредагували. Надішли потрібну команду новим повідомленням.",
  stale: "Команду не виконано. Є новіше рішення щодо замовлення. Перевір його й за потреби надішли нову команду.",
  notAdmin: "Статус можуть міняти лише адміни групи.",
  outOfStock: "Статус не змінено: бракує товару на складі.",
  failed: retryWarning("зміну статусу"),
  invalid: "Команду не виконано. Перевір дані замовлення в адмінці.",
  exhausted: "Автоматичні спроби завершено. Результат команди невідомий. Перевір замовлення в адмінці, перш ніж діяти далі.",
  headerFailed: "Статус змінено, але шапку поста не оновлено.",
  bodyFailed: "Статус змінено, але склад у пості не оновлено.",
  noPositions:
    "Щоб додати товар, напиши 🛒 67001 або 🛒 67001 ✖️ 2, 67002. Вкажи артикул — перше число в останній частині посилання. " +
    `Якщо список схожий на номер ТТН, вкажи кількість для кожного товару, наприклад ${ARTICLE_EXAMPLE}. ` +
    `За раз можна додати до ${MAX_ORDER_ITEMS} позицій і до ${MAX_ITEM_QUANTITY} одиниць кожного товару. ` +
    "Для конкретного варіанта надішли ➕ і повне посилання. Після посилання вкажи кількість через пробіл, наприклад ✖️ 1. " +
    "Щоб відновити позицію, напиши ➕ 3, щоб прибрати — ➖ 3 або 🚫 2 ✖️ 1. Окремий 🚫 скасовує все замовлення.",
  articleQuantities:
    "Жодного товару не додано. Список схожий на номер ТТН. " +
    `Надішли список новим коментарем. Для кожного товару вкажи кількість через ✖️.\nНаприклад, ${ARTICLE_EXAMPLE}`,
  orderCancelled: "Замовлення скасоване. Спершу поверни статус (🔄), потім міняй склад.",
  itemsEdited: "Склад цього замовлення міняли в адмінці, команди для нього не працюють.",
  itemsFailed: retryWarning("зміну складу замовлення"),
  restoreShortage: "Не повернуто: бракує товару на складі.",
  addShortage: "Не додано: бракує товару на складі.",
  postFailed: "Склад змінено, але пост не оновлено.",
  emptied: "Прибрано все, що лишалось: замовлення скасовано.",
  reasonOnly: "Причину скасування змінено. Залишки не змінювались.",
};

const PAYMENT_UNDO = /^(?:↩[\uFE0E\uFE0F]?|ні)$/iu;
const REFUND_AMOUNT = /^(\d{1,3}(?:[ \u00A0\u202F]\d{3})+|\d+)(?:\s*(?:грн|гривень|гривні|гривня|₴))?$/iu;
const PAYMENT_INPUT = /^(?:ні|грн|гривень|гривні|гривня|[\p{N}\s.,!?+\-/₴↩\uFE0E\uFE0F])+$/iu;

const PAYMENT_EMOJI = { paid: "💳", refund: "💸" };
const PROPOSAL_LABELS = {
  pending: "Чекаємо згоди",
  reconcile: "Звір відправлення",
  declined: "Зміну відхилено",
  changeRequested: "Покупець просить змінити замовлення",
  accepted: "Зміну погоджено",
  superseded: "Пропозиція застаріла",
  unavailable: "Зміна недоступна",
};
for (const [state, label] of Object.entries(PROPOSAL_LABELS)) {
  PROPOSAL_LABELS[state + "Shortage"] = label + " · бракує товару";
}
const proposalLabel = (state, compact = false) => {
  const label = Object.hasOwn(PROPOSAL_LABELS, state) ? PROPOSAL_LABELS[state] : null;
  return compact ? label?.replace(PROPOSAL_LABELS.changeRequested, "Запит на зміну") : label;
};

const AMOUNT_LINE = /💵 <b>Загальна сума:<\/b> (\d+(?:\.\d{1,2})?) грн/g;
const DISCOUNTED_AMOUNT_LINE =
  /💵 <b>Загальна сума зі знижкою:<\/b> (\d+(?:\.\d{1,2})?) грн/g;

const PAYMENT_HEADER = {
  verify: "звір оплату",
  received: (amount) => `💳 ${amount} грн`,
  refundDue: (amount) => `повернути ${amount} грн`,
  due: (amount) => `доплата ${amount} грн`,
  pending: "суму не погоджено",
  packingAction: "перевір пакування в картці",
  noCall: "без дзвінка",
  contents: "перевір комплектацію",
  paid: `${PAYMENT_EMOJI.paid} оплачено`,
  full: `${PAYMENT_EMOJI.refund} гроші повернуто`,
  partial: (amount) => `${PAYMENT_EMOJI.refund} повернено ${amount} грн`,
};

const refundDigits = (token) => BigInt("0x" + token).toString().padStart(20, "0");

const PAYMENT_REPLIES = {
  verify: (amount) => `Звір оплату. Немає підтвердження на ${amount} грн. Якщо отримали всю суму, напиши 💳. Часткове надходження запиши в картці замовлення.`,
  verifyFailed: "Не вдалося звірити оплату. Перевір надходження в картці замовлення.",
  cancelledPayment: "Замовлення скасоване. Оплату не записано.",
  noPayment: "Для цього замовлення немає запису про оплату. Перевір надходження в картці замовлення.",
  abovePayment: (total) => `Отримано ${total} грн. Загальна сума повернень не може бути більшою.`,
  returnBalance: (amount) => `Поверни клієнту решту ${amount} грн. Після повернення напиши 💸.`,
  pricePending: "Суму ще не погоджено. Оплату не записано.",
  undoRefundFirst: "Перевір повернення у картці замовлення. Щоб виправити помилкову позначку повернення, напиши 💸↩️.",
  staleRefund: "Запис не змінено. Надішли суму повернення ще раз у потрібному замовленні й вибери нову команду.",
  personalRefund: "Повернення не записано. З особистого профілю адміністратора повтори початкову команду 💸 із сумою або без неї. Потім із того ж профілю вибери, за що повертаєш гроші.",
  chooseRefund: ({ token, amountKop, dueKop }) => [
    `Повернення ${amountKop / 100} грн ще не записано. Перевізник не підтвердив рух посилки. Надішли одну команду в цьому обговоренні.`,
    `За товар. Залишиться отримати ${dueKop / 100} грн.`,
    `💸🛒 ${refundDigits(token)}`,
    `Повернення авансу. Залишиться отримати ${(dueKop + amountKop) / 100} грн.`,
    `💸💳 ${refundDigits(token)}`,
    "Частину за пакування можна вказати в картці замовлення.",
  ].join("\n"),
  returned: ({ returnedKop, adjustmentKop, packingKop, advance, money, refundKind }) => {
    const goodsKop = returnedKop - adjustmentKop - packingKop;
    const parts = [
      adjustmentKop && `${advance ? "аванс" : "переплата"} ${adjustmentKop / 100} грн`,
      goodsKop && `за товар ${goodsKop / 100} грн`,
      packingKop && `за пакування ${packingKop / 100} грн`,
    ];
    const summary = `Повернено ${returnedKop / 100} грн (${parts.filter(Boolean).join(", ")}). Загалом повернено ${money.refundedKop / 100} грн.`;
    return refundKind ? summary + ` Залишилось отримати ${money.collectibleKop / 100} грн. Для виправлення напиши 💸↩️, щоб скасувати всі записи повернень, і внеси їх знову.` : summary;
  },
  edited: "Оплату й повернення не змінено, бо коментар відредагували. Надішли потрібну команду новим повідомленням.",
  notAdmin: "Оплату можуть відмічати лише адміни групи.",
  invalidPaid: "Для повної оплати надішли 💳, щоб зняти позначку — 💳↩️. Часткової передоплати бот не веде.",
  invalidRefund:
    "Для повного повернення надішли 💸. Для часткового вкажи загальну суму в цілих гривнях, наприклад 💸 200. Щоб зняти позначку повернення, надішли 💸↩️.",
  notPaid: "Замовлення ще не оплачене. Спершу 💳, потім 💸 із сумою.",
  cancelled: "Замовлення скасоване: повернути можна лише всю суму, напиши 💸 без цифр.",
  tooMuch: (total) => `Не записано: сума замовлення ${total} грн, більше повернути не можна.`,
  full: (total) => `Записано повне повернення: ${total} грн.`,
  partial: (amount, total) => `Записано повернення ${amount} грн із ${total} грн.`,
  itemsChanged:
    "Якщо гроші повернули за товар, який уже прибрали через ➖ чи 🚫, сума замовлення вже менша. Тоді зніми повернення командою 💸↩️.",
  returnMoney: "Замовлення було оплачене. Поверни клієнту гроші й напиши 💸.",
  noStatus: "Записано, але в шапці поста позначки не буде: у замовлення немає статусу.",
  unknown: "Не вдалося перевірити оплату: якщо замовлення оплачене, звір повернення грошей вручну.",
  failed: retryWarning("зміну позначки оплати чи повернення"),
  postFailed: "Оплату записано, але пост не оновлено.",
};

const LOSS_EMOJI = "\u21A9";
const LOSS_MARK = `${LOSS_EMOJI}\uFE0F`;
const LOSS_HEADER = (amount, compact = false) =>
  compact ? `${LOSS_MARK} ${amount} грн` : `${LOSS_MARK} доставка назад ${amount} грн`;

const LOSS_REPLIES = {
  edited: "Доставку назад не змінено, бо коментар відредагували. Надішли потрібну команду новим повідомленням.",
  notAdmin: "Доставку назад можуть записувати лише адміни групи.",
  invalid:
    `Не зрозумів команду. Заплатили за доставку неотриманої посилки: ${LOSS_MARK} 180 або ${LOSS_MARK} 180 грн (усе разом, цілі гривні). Щоб зняти позначку, надішли ${LOSS_MARK}${LOSS_MARK}. Примітку напиши окремим коментарем.`,
  tooMuch: (limit) =>
    `Не записано: сума більша за ${limit} грн. Якщо це номер ТТН чи телефону, напиши лише суму за доставку: ${LOSS_MARK} 180.`,
  recorded: (amount) => `Записано: доставка назад ${amount} грн.`,
  remind: `Якщо заплатили за доставку назад, напиши ${LOSS_MARK} і суму.`,
  failed: retryWarning("запис доставки назад"),
  postFailed: "Доставку назад записано, але пост не оновлено.",
  clearFailed: "Позначку про доставку назад знято, але пост не оновлено.",
};

const PROBLEM = {
  unknown: (n) => `позиції ${n} немає в замовленні`,
  gone: (n) => `позицію ${n} вже прибрано`,
  "too-many": (n) => `у позиції ${n} лишилось менше`,
  "nothing-removed": (n) => `з позиції ${n} стільки не прибирали`,
  duplicate: (n) => `позиція ${n} вказана двічі`,
};

const describeProblems = (problems) =>
  `Нічого не змінено: ${problems.map(({ position, code }) => PROBLEM[code](position)).join("; ")}.`;

const PRODUCT_PROBLEM = {
  "too-many": (ids) => `за раз можна додати до ${MAX_ITEM_QUANTITY} одиниць кожного товару (${ids})`,
  missing: (ids, articles) => `не знайдено товар за ${articles ? "артикулом" : "посиланням"} (${ids})`,
  short: (ids) => `недостатньо товару в наявності (${ids})`,
  changed: () => "товар змінився. Запропонуй його як нову позицію",
  catalogChanged: () => "під час перевірки каталог оновився. Звір товари на сайті й повтори команду",
  unpublished: (ids) => `товар не опубліковано (${ids})`,
  sharedKey: (ids) => `у кількох товарів збігається остання частина посилання (${ids}). Перевір дублікати в адмінці`,
  ambiguous: (ids, articles) => articles
    ? `за артикулом (${ids}) є кілька товарів. Надішли ➕ і повне посилання на потрібний варіант`
    : `посилання вказує на кілька товарів (${ids}), дай повне посилання на товар`,
};

const describeProductProblems = (problems) => {
  const articles = problems[0]?.odId !== undefined;
  const descriptions = Object.entries(PRODUCT_PROBLEM).flatMap(([code, describe]) => {
    const ids = problems.filter((problem) => (problem.sharedKey ? "sharedKey" : problem.code) === code)
      .map(({ compositeId, odId }) => compositeId ?? odId);
    return ids.length ? [describe(ids.join(", "), articles)] : [];
  });
  return `Нічого не змінено: ${descriptions.join("; ")}.`;
};

const describeUnmatched = (names) => `Залишок не змінено, поправ вручну: ${names.join(", ")}`;

const describeZeroed = (zeroed) => {
  const listed = zeroed.filter((entry) => entry.stockBefore > 0);
  if (listed.length === 0) return null;
  return `Залишок на сайті обнулено: ${listed.map((entry) => `${entry.name} (було ${entry.stockBefore})`).join(", ")}`;
};

const positionsOf = (applied) => {
  const byPosition = new Map();
  for (const entry of applied) {
    const known = byPosition.get(entry.position);
    if (known) {
      known.quantity += entry.quantity;
      known.unmatched ||= entry.stockEffect === "unmatched";
    } else {
      byPosition.set(entry.position, { ...entry, unmatched: entry.stockEffect === "unmatched" });
    }
  }
  return [...byPosition.values()].sort((a, b) => a.position - b.position);
};

const describeChange = ({ kind, reason, applied, totals, missingPromocode }) => {
  const positions = positionsOf(applied);
  const label = (entry) => `${entry.position}. ${entry.name ?? "без назви"}`;
  const lines = [
    kind === "remove" ? `Прибрано (${REASON_LABEL[reason]}):` : kind === "add" ? "Додано:" : "Повернено:",
    ...positions.map((entry) => {
      const left = kind === "remove" && entry.left > 0 ? `, лишилось ${entry.left}` : "";
      const wiped =
        kind === "remove" && entry.stockEffect === "consumed" && entry.stockBefore > 0
          ? ` (на сайті було ${entry.stockBefore})`
          : "";
      const amount = kind === "add" ? ` — ${entry.amount} грн` : "";
      return `${label(entry)} × ${entry.quantity}${left}${wiped}${amount}`;
    }),
    `Нова сума: ${totals.amountWithDiscount} грн`,
  ];
  const unmatched = positions.filter((entry) => entry.unmatched).map(label);
  if (unmatched.length) lines.push(describeUnmatched(unmatched));
  if (missingPromocode) lines.push(`Промокод ${missingPromocode} не знайдено, знижку промокоду не застосовано.`);
  return lines.join("\n");
};

const splitReply = (text) => {
  const messages = [];
  let current = "";
  for (let line of text.split("\n")) {
    if (current && current.length + line.length + 1 > TEXT_MAX) {
      messages.push(current);
      current = "";
    }
    while (line.length > TEXT_MAX) {
      const end = line.codePointAt(TEXT_MAX - 1) > 0xffff ? TEXT_MAX - 1 : TEXT_MAX;
      messages.push(line.slice(0, end));
      line = line.slice(end);
    }
    current = current ? current + "\n" + line : line;
  }
  if (current) messages.push(current);
  return messages;
};

const ACTIVE_LIST = {
  title: (total) => `📋 <b>Активні замовлення · ${total}</b>`,
  pageTitle: (page) => `📋 <b>Активні замовлення</b> · сторінка ${page}`,
  placeholder: "📋 Список активних замовлень",
  retired: "Ця сторінка порожня. Актуальний список у закріпленому дописі.",
  noPost: "без допису",
  noTracking: "без ТТН",
  delivered: (count, total) => `видано ${count}/${total}`,
  address: (slots) => `Звірити адресу · посилка ${slots.join(", ")}`,
  mismatch: (slots) => `Розбіжність у даних доставки · посилка ${slots.join(", ")}`,
  checking: (slots) => `Чекаємо на перевірку НП · посилка ${slots.join(", ")}`,
  replacement: (slots) => `Потрібна нова ТТН · посилка ${slots.join(", ")} · зареєстровано`,
  problems: {
    refused: "Відмова",
    return: "Повернення",
    redirected: "Переадресування",
    deleted: "ТТН видалено",
    old: "Стара ТТН",
    mismatch: "Дані одержувача не збігаються",
    linked: "Уточнити статус у НП",
    slots: "Бракує ТТН",
    verify: "Перевірити одержувача · після 📦🔍 вкажи номер посилки й ТТН",
    manual: "Пауза · 📦▶️",
    transition: "Не вдалося змінити статус",
    unknown: "Невідомий статус",
    stale: "Застарілі дані",
    retry: "Повтор запиту",
  },
};

module.exports = {
  proposalLabel,
  ACTIVE_LIST,
  TEXT_MAX,
  continuationTitle,
  FORWARDED_CONTINUATION,
  STATUS,
  EMOJI_BY_STATUS,
  STATUS_BY_EMOJI,
  REASON,
  REASON_LABEL,
  REASON_HEADER,
  ACTION_LABELS,
  ITEM_LABELS,
  REPLIES,
  PAYMENT_EMOJI,
  PAYMENT_UNDO,
  REFUND_AMOUNT,
  PAYMENT_INPUT,
  AMOUNT_LINE, DISCOUNTED_AMOUNT_LINE,
  PAYMENT_HEADER,
  PAYMENT_REPLIES,
  PAYMENT_SET,
  LOSS_EMOJI,
  LOSS_HEADER,
  LOSS_REPLIES,
  REFUND,
  PROBLEM,
  describeProblems,
  describeProductProblems,
  describeUnmatched,
  describeZeroed,
  describeChange,
  splitReply,
  ADMIN_PANEL,
};
