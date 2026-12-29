"use strict";

const buttons = { yes: "Так, клієнт змінив адресу", no: "Ні, замінити ТТН" };
const answers = {
  approved: "Зміну адреси підтверджено.",
  rejected: "ТТН відхилено.",
  denied: "Відповідати можуть лише адміністратори групи.",
  stale: "Це запитання вже неактуальне.",
  failed: "Не вдалося підтвердити відповідь. Спробуйте ще раз.",
};
const redirectAdvice = "Перевірте актуальний номер ТТН і пункт отримання. За потреби змініть статус вручну.";
const manualWarnings = {
  identity: "⚠️ Дані одержувача не збігаються. Перевірте ТТН.",
  deleted: "⚠️ Накладну видалено.",
  old: "⚠️ Накладну створено до замовлення.",
  mismatch: "⚠️ Дані доставки не збігаються. Перевірте ТТН.",
  redirected: "⚠️ Після переадресування автоматичну зміну статусу призупинено. " + redirectAdvice,
  address: "⚠️ Зміну адреси ще не підтверджено.",
  replacement: "⚠️ Потрібна нова ТТН.",
};

const point = ({ city, region, kind, branch }, showRegion) => {
  const name = kind === "locker" ? "поштомат" : kind === "warehouse" ? "відділення" : "пункт отримання";
  const number = branch ? " №" + branch : " — немає даних";
  const area = showRegion ? " (" + (region ? region + " обл." : "область — немає даних") + ")" : "";
  return (city ?? "немає даних") + ", " + name + number + area;
};

const question = ({ summary, disputed }) => {
  const { order, carrier, previous, verifyRecipient } = summary;
  const showRegion = disputed.includes("region") || (previous && previous.destination.region !== carrier.region);
  const prior = previous?.phase === "approved" ? "Раніше погоджено" : "Попередній пункт у ТТН";
  return [
    "У замовленні — " + point(order, showRegion) + ".",
    previous && prior + " — " + point(previous.destination, showRegion) + ".",
    "У ТТН — " + point(carrier, showRegion) + ".",
    verifyRecipient ? "Нова пошта не надала всіх даних одержувача. Звірте їх із відправником." :
      "Якщо дані одержувача приховані, звірте їх із відправником перед відповіддю.",
    "Це ТТН цього клієнта й він погодив нову адресу?",
  ].filter(Boolean).join("\n");
};

const notice = ({ phase, disputed }, position) => {
  const replace = "Щоб замінити ТТН, напишіть 📦 replace " + position + " номер";
  if (phase === "identity") {
    const fields = [
      disputed.includes("phone") && "телефон",
      (disputed.includes("name") || disputed.includes("nameEW")) && "ім’я або прізвище",
    ].filter(Boolean);
    return "Розбіжність у даних одержувача — " + fields.join(", ") + ".\n" +
      "Якщо помилка в замовленні, виправте дані в Strapi й дочекайтеся перевірки Нової пошти.\n" + replace;
  }
  if (phase === "mismatch") {
    return "Дані доставки не збігаються. Перевірте ТТН. Для підтвердження зміни адреси бракує точних даних.";
  }
  if (phase === "redirected") {
    return "Переадресовано. Автоматичну зміну статусу призупинено. " + redirectAdvice;
  }
  const reason = phase === "deleted" ? "Накладну видалено." : "Накладну створено до замовлення.";
  return reason + "\n" + replace;
};

const reviewText = (job) => {
  const { kind, orderId, slot, total, suffix, current } = job;
  const position = slot + "/" + total;
  const reference = "№" + orderId + " · посилка " + position + " · ТТН …" + suffix;
  if (kind === "notice") return "⚠️ " + reference + "\n" + notice(job, position);
  if (kind === "approved") {
    return reference + "\nЗміну адреси підтверджено. Чекаю на перевірку Нової пошти.";
  }
  if (kind === "rejected") {
    const command = "📦 " + (total > 1 ? position + " " : "") + "номер";
    return reference + "\nТТН відхилено." + (current ? " Потрібна нова ТТН. Напишіть " + command : "");
  }
  if (kind === "retired") return reference + "\n" + answers.stale;
  return "⚠️ Адреси не збігаються · " + reference + "\n" + question(job);
};

module.exports = { answers, buttons, manualWarnings, reviewText };
