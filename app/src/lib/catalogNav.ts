import type { NavListType } from "@/utils/types";

const CMS_MEDIA = "https://d2l5za98n7intq.cloudfront.net";

export const BUNDLED_CATEGORY_ICONS: Record<string, string> = {
  hookah: "/icons/categories/hookah.svg",
  coal: "/icons/categories/coal.svg",
  accessory: "/icons/categories/accessory.svg",
  bong: `${CMS_MEDIA}/bonhy_v2_bd6d59d315.webp`
};

export const NEW_PRODUCTS_ICON = "/icons/categories/new.svg";

export const TYPE_ICONS: Record<string, string> = {
  "/accessory/chasha": `${CMS_MEDIA}/bowl_6a578b9502.svg`,
  "/accessory/kalaudi": `${CMS_MEDIA}/calaud_68491473dd.svg`,
  "/accessory/kolbi": `${CMS_MEDIA}/flask_ac5fd2e257.svg`,
  "/accessory/shlangi": `${CMS_MEDIA}/hose_6d79c43f26.svg`
};

// Sections that may be linked only as plain text: no tiles, icons or promo blocks.
export const TEXT_ONLY_SECTIONS: readonly string[] = ["/tobacco", "/pod"];

export const QUICK_LINKS = [
  "/accessory/chasha",
  "/accessory/kalaudi",
  "/accessory/kolbi",
  "/accessory/shlangi"
] as const;

export const HOME_TILES = [
  "/hookah",
  "/coal",
  "/accessory/chasha",
  "/accessory/kalaudi",
  "/accessory",
  "/new-products",
  "/bong"
] as const;

export const COLLECTION_LINKS = [
  { key: "new", link: "/new-products" },
  { key: "top", link: "/top-products" },
  { key: "discount", link: "/discount-products" }
] as const;

export type AccessoryGroup = "hookah" | "coal" | "care";

const ACCESSORY_GROUPS: Record<Exclude<AccessoryGroup, "care">, string[]> = {
  hookah: [
    "chasha",
    "kolbi",
    "kalaudi",
    "shlangi",
    "mundshtuki",
    "personalni-mundshtuki",
    "ushhilnyuvachi",
    "tarilki"
  ],
  coal: ["shhipczi", "koshyky-dlia-vuhillia", "rozpaliuvachi-dlia-vuhillia"]
};

export interface NavGroup {
  key: AccessoryGroup | null;
  items: NavListType[];
}

const slugOf = (link: string) => link.split("/").pop() ?? "";

export const sectionKey = (link: string) => link.split("/")[1] ?? "";

export const isTextOnly = (link: string) =>
  TEXT_ONLY_SECTIONS.includes(`/${sectionKey(link)}`);

export const navGroups = (section: NavListType): NavGroup[] => {
  const items = section.list ?? [];
  if (section.link !== "/accessory") return [{ key: null, items }];
  const pick = (slugs: string[]) =>
    slugs.flatMap((slug) => items.filter((item) => slugOf(item.link) === slug));
  const hookah = pick(ACCESSORY_GROUPS.hookah);
  const coal = pick(ACCESSORY_GROUPS.coal);
  const care = items.filter(
    (item) => !hookah.includes(item) && !coal.includes(item)
  );
  const groups: NavGroup[] = [
    { key: "hookah", items: hookah },
    { key: "coal", items: coal },
    { key: "care", items: care }
  ];
  return groups.filter((group) => group.items.length > 0);
};

export const findNavItem = (
  menu: NavListType[],
  link: string
): NavListType | undefined => {
  for (const item of menu) {
    if (item.link === link) return item;
    const found = item.list && findNavItem(item.list, link);
    if (found) return found;
  }
};

export interface NavMatch {
  item: NavListType;
  section: NavListType;
}

const normalize = (text: string) => text.trim().toLocaleLowerCase();

export const searchNav = (menu: NavListType[], query: string): NavMatch[] => {
  const needle = normalize(query);
  if (!needle) return [];
  return menu.flatMap((section) =>
    [section, ...(section.list ?? [])]
      .filter((item) => normalize(item.name).includes(needle))
      .map((item) => ({ item, section }))
  );
};

export interface SiblingRow {
  section: NavListType;
  items: NavListType[];
}

export const siblingRow = (
  menu: NavListType[],
  category: string,
  slug: string
): SiblingRow | null => {
  const section = menu.find((item) => item.link === `/${category}`);
  const items = section?.list ?? [];
  if (!section || !items.some((item) => item.link === `/${category}/${slug}`))
    return null;
  return { section, items };
};

export type NavBlock =
  | "home_tiles"
  | "menu_quick"
  | "menu_list"
  | "menu_sub"
  | "mega_menu"
  | "mega_popular"
  | "sibling_row";

export const navClickTarget = (link: string) => {
  const [, category = "", subcategory] = link.split("/");
  return { category, subcategory: subcategory ?? null };
};
