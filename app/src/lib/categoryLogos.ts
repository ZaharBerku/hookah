import { GET_CATEGORY_LOGOS_QUERY } from "@/query/category";

import { isTextOnly } from "@/lib/catalogNav";
import { fetchCatalogData } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";

const LOGO_TIMEOUT_MS = 1500;
const REFRESH_AFTER_MS = 10 * 60 * 1000;

type Logos = Record<string, string>;

let known: Logos = {};
let checkedAt: number | undefined;
let loading: Promise<Logos> | undefined;

async function load(): Promise<Logos> {
  const controller = new AbortController();
  try {
    const data = await withTimeout(
      fetchCatalogData(GET_CATEGORY_LOGOS_QUERY, {}, controller.signal),
      LOGO_TIMEOUT_MS,
      "Category logos timed out",
      () => controller.abort()
    );
    const logos: Logos = {};
    for (const row of data?.categories?.data ?? []) {
      const name = row?.attributes?.name;
      const url = row?.attributes?.logo?.data?.attributes?.url;
      if (typeof name !== "string" || typeof url !== "string" || !url) continue;
      if (!isTextOnly(`/${name}`)) logos[name] = replaceS3WithCDN(url);
    }
    known = logos;
  } catch {
    return known;
  }
  return known;
}

// Only the first read of a worker waits; later ones get the last good answer while it refreshes.
export function categoryLogos(now = Date.now()): Promise<Logos> {
  const first = checkedAt === undefined;
  if (!loading && (first || now - checkedAt! >= REFRESH_AFTER_MS)) {
    checkedAt = now;
    loading = load().finally(() => {
      loading = undefined;
    });
  }
  return first && loading ? loading : Promise.resolve(known);
}
