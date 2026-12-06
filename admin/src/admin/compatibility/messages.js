import { useIntl } from "react-intl";

const messages = {
  parts: ["Compatible parts", "Сумісні деталі"],
  part: ["Part", "Деталь"],
  sets: ["Search sets by name", "Пошук добірок за назвою"],
  products: ["Search by name or exact SKU", "Пошук за назвою або точним артикулом"],
  variant: ["Search variants by name or exact SKU", "Пошук варіантів за назвою або точним артикулом"],
  empty: ["No matches", "Збігів немає"],
  loading: ["Loading…", "Завантаження…"],
  error: ["Could not load entries. Try again.", "Не вдалося завантажити записи. Спробуйте ще раз."],
  missing: ["Entry deleted or unavailable", "Запис видалено або недоступний"],
  clear: ["Clear selection", "Очистити вибір"],
  draft: ["Draft", "Чернетка"],
  modified: ["Modified", "Змінено"],
  published: ["Published", "Опубліковано"],
  create: ["Create set ↗", "Створити добірку ↗"],
  edit: ["Edit set ↗", "Редагувати добірку ↗"],
  copy: ["Copy for an exception ↗", "Скопіювати для винятку ↗"],
  used: ["Published products", "Опубліковані товари"],
  variants: ["Assign to other variants", "Призначити іншим варіантам"],
  review: ["Review assignments", "Перевірити призначення"],
  cancel: ["Cancel", "Скасувати"],
  apply: ["Apply to drafts", "Записати в чернетки"],
  done: ["Variant drafts updated", "Чернетки варіантів оновлено"],
  none: ["No set", "Без добірки"],
  replace: ["Confirm replacement", "Підтвердити заміну"],
  saveFirst: [
    "Save the product to assign this set to other variants.",
    "Збережіть товар, щоб призначити добірку іншим варіантам.",
  ],
  up: ["Move up", "Перемістити вгору"],
  down: ["Move down", "Перемістити вниз"],
  selected: ["Already selected", "Уже вибрано"],
  group: ["Suggested variants", "Запропоновані варіанти"],
  sku: ["SKU", "Артикул"],
  refresh: ["Review the variants again.", "Перевірте варіанти ще раз."],
};
export function useMessage() {
  const { locale } = useIntl();
  return (key) => messages[key]?.[locale.startsWith("uk") ? 1 : 0] ?? key;
}
