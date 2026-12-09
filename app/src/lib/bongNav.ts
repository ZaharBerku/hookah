import { BONG_TYPES } from "@/utils/catalog/bong";

type CategoryTypeEntry = { attributes: { slugType: string } };

export const bongHubTypes = <T extends CategoryTypeEntry>(types: T[]): T[] =>
  BONG_TYPES.flatMap((slug) =>
    types.filter(({ attributes }) => attributes.slugType === slug)
  );
