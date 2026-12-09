const PREFIX = "supplier-watch.own-stock";

const en = {
  [`${PREFIX}.title`]: "Suppliers",
  [`${PREFIX}.label`]: "Our own stock, we manage it ourselves",
  [`${PREFIX}.on`]: "The supplier watch does not change the price or stock of this product (every locale, draft and published).",
  [`${PREFIX}.off`]: "The supplier watch sets the price and stock if the product is linked to supplier items.",
  [`${PREFIX}.denied`]: "Only someone who can edit supplier items and this product in every locale can change the mark.",
  [`${PREFIX}.loading`]: "Loading…",
  [`${PREFIX}.marked`]: "The product is marked as our own stock",
  [`${PREFIX}.unmarked`]: "The supplier watch manages the product again from its next run",
  [`${PREFIX}.error.load`]: "Could not read the own stock mark.",
  [`${PREFIX}.error.FORBIDDEN`]: "You may not change the own stock mark of this product.",
  [`${PREFIX}.error.NOT_FOUND`]: "The product no longer exists. Reload the page.",
  [`${PREFIX}.error.INVALID`]: "The server refused the mark. Reload the page and try again.",
  [`${PREFIX}.error.save`]: "The mark was not saved. Try again.",
};

const uk = {
  [`${PREFIX}.title`]: "Постачальники",
  [`${PREFIX}.label`]: "Наш склад, контролюємо самі",
  [`${PREFIX}.on`]: "Моніторинг постачальників не змінює ціну й наявність цього товару (усі мови, чернетка й опублікований).",
  [`${PREFIX}.off`]: "Ціну й наявність веде моніторинг постачальників, якщо товар прив'язаний до їхніх товарів.",
  [`${PREFIX}.denied`]: "Змінити позначку може лише той, хто може редагувати товари постачальників і цей товар у всіх мовах.",
  [`${PREFIX}.loading`]: "Завантаження…",
  [`${PREFIX}.marked`]: "Товар позначено як наш склад",
  [`${PREFIX}.unmarked`]: "Товар знову веде моніторинг постачальників з наступного обходу",
  [`${PREFIX}.error.load`]: "Не вдалося прочитати позначку складу.",
  [`${PREFIX}.error.FORBIDDEN`]: "Ви не можете змінити позначку складу цього товару.",
  [`${PREFIX}.error.NOT_FOUND`]: "Товару вже немає. Оновіть сторінку.",
  [`${PREFIX}.error.INVALID`]: "Сервер не прийняв позначку. Оновіть сторінку й спробуйте ще раз.",
  [`${PREFIX}.error.save`]: "Позначку не збережено. Спробуйте ще раз.",
};

export const translations = { en, uk };

export const message = (id) => ({ id: `${PREFIX}.${id}`, defaultMessage: en[`${PREFIX}.${id}`] });

export const errorMessage = (code) => message(en[`${PREFIX}.error.${code}`] ? `error.${code}` : "error.save");
