export const CITY_FORMS = {
  cities: "to",
  citiesOf: "of",
  citiesBuy: "in"
} as const;

export type CityLists = Record<keyof typeof CITY_FORMS, string>;

export const cityListMarkdown = (
  links: readonly { href: string; name: string }[],
  and: string
) => {
  const items = links.map(({ href, name }) => `[${name}](${href})`);
  return items.length > 1
    ? `${items.slice(0, -1).join(", ")} ${and} ${items.at(-1)}`
    : items.join("");
};

// With no cities to name, the whole sentence holding the token goes.
export const fillCityList = (text: string, lists: CityLists) =>
  (Object.keys(CITY_FORMS) as (keyof CityLists)[])
    .reduce(
      (filled, token) =>
        lists[token]
          ? filled.replaceAll(`{${token}}`, lists[token])
          : filled.replace(
              new RegExp(`[^.!?\\s][^.!?]*\\{${token}\\}[^.!?]*[.!?]\\s*`, "g"),
              ""
            ),
      text
    )
    .replace(/\s+$/, "");
