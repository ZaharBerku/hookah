import { GET_CATEGORY_LOGOS_QUERY } from "@/query/category";

import { isTextOnly } from "@/lib/catalogNav";
import { fetchCatalogData } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";

const LOGO_TIMEOUT_MS = 3000;
const REFRESH_AFTER_MS = 10 * 60 * 1000;

type Logos = Record<string, string>;

let loaded: { at: number; logos: Promise<Logos> } | undefined;

async function load(): Promise<Logos> {
  const logos: Logos = {};
  const controller = new AbortController();
  try {
    const data = await withTimeout(
      fetchCatalogData(GET_CATEGORY_LOGOS_QUERY, {}, controller.signal),
      LOGO_TIMEOUT_MS,
      "Category logos timed out",
      () => controller.abort()
    );
    for (const row of data?.categories?.data ?? []) {
      const name = row?.attributes?.name;
      const url = row?.attributes?.logo?.data?.attributes?.url;
      if (typeof name !== "string" || typeof url !== "string" || !url) continue;
      if (!isTextOnly(`/${name}`)) logos[name] = replaceS3WithCDN(url);
    }
  } catch {
    return logos;
  }
  return logos;
}

// The bundled icons stand in whenever the CMS has no logo or does not answer.
export function categoryLogos(now = Date.now()): Promise<Logos> {
  if (!loaded || now - loaded.at >= REFRESH_AFTER_MS) {
    loaded = { at: now, logos: load() };
  }
  return loaded.logos;
}
