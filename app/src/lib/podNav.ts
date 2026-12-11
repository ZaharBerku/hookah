import { POD_TYPES } from "@/utils/catalog/pod";

type CategoryTypeEntry = { attributes: { slugType: string } };

export const podHubTypes = <T extends CategoryTypeEntry>(types: T[]): T[] =>
  POD_TYPES.flatMap((slug) =>
    types.filter(({ attributes }) => attributes.slugType === slug)
  );
