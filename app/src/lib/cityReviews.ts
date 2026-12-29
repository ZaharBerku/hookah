import { gql } from "@apollo/client";

import { FIXED_LIST_PAGE_TAGS, markCatalogDegraded } from "@/lib/catalogRead";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import type { CatalogLanding } from "@/utils/catalog/catalogLandings";

const QUERY = gql`
  query GetCityReviews($section: String!, $city: String!, $locale: String!) {
    cityReviews(section: $section, city: $city, locale: $locale) {
      id
      firstName
      text
      rating
      product
    }
  }
`;

type CityReview = {
  id: string;
  firstName: string;
  text: string | null;
  rating: number;
  product: string;
};

export const loadCityReviews = async (
  locale: "uk" | "ru",
  { section, slug }: CatalogLanding
): Promise<CityReview[]> => {
  try {
    const { data } = await withTimeout(
      cachedQuery({
        query: QUERY,
        variables: { locale, section, city: slug },
        pageTags: FIXED_LIST_PAGE_TAGS,
        storeWhen: () => "skip"
      }),
      4000,
      "City reviews timed out"
    );
    return data.cityReviews ?? [];
  } catch {
    markCatalogDegraded();
    return [];
  }
};
