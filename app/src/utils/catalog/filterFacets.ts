import {
  BRAND_FIELD,
  FilterBrand,
  FilterGroup,
  FilterOption,
  withBrandOptions
} from "./filterBrands";
import { ListFilters, buildListFilters } from "./filters";
import { SUBTYPE_FILTER, subtypeSlugs } from "./subtypes";

export const TOGGLES = [
  { key: "inStock", field: "numberOf.gt" },
  { key: "onSale", field: "discount.gt" }
] as const;

export const TOGGLE_VALUE = 0;

export const MAX_FACET_GROUPS = 12;
export const MAX_FACET_VALUES = 200;

export type FilterToggle = (typeof TOGGLES)[number];

export interface FilterScope {
  category?: string | null;
  type?: string | null;
  subtype?: string | null;
  brandSlug?: string | null;
  defaultFilter?: ListFilters;
  subtypes?: { slug: string; name: string }[];
}

export interface FacetGroupInput {
  field: string;
  values: unknown[];
}

export type FacetCounts = Record<string, Record<string, number>>;

export interface FacetResult {
  total: number;
  counts: FacetCounts;
}

const valueAt = (source: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (current, key) =>
        current !== null &&
        typeof current === "object" &&
        Object.prototype.hasOwnProperty.call(current, key)
          ? (current as Record<string, unknown>)[key]
          : undefined,
      source
    );

// List filters spread the URL over the preset one top-level field at a time,
// so a toggle on a preset field would replace the preset instead of narrowing it.
export const filterToggles = ({ defaultFilter }: FilterScope) =>
  TOGGLES.filter(
    ({ field }) => valueAt(defaultFilter, field.split(".")[0]) === undefined
  );

const isCheckboxGroup = (group: FilterGroup) =>
  group.generalTypeFields === "Checkbox" && Boolean(group.generalName);

export const pageFilterGroups = (
  stored: FilterGroup[],
  brands: FilterBrand[] | undefined,
  scope: FilterScope,
  brandLabel: string
): FilterGroup[] => {
  if (scope.brandSlug) {
    return stored.filter(({ generalName }) => generalName !== BRAND_FIELD);
  }
  const hasBrandGroup = stored.some(
    ({ generalName }) => generalName === BRAND_FIELD
  );
  if (!scope.type || hasBrandGroup || !brands?.length) {
    return withBrandOptions(stored, brands);
  }
  const brandGroup: FilterGroup = {
    label: brandLabel,
    generalName: BRAND_FIELD,
    generalTypeFields: "Checkbox",
    defaultValueDropdown: true,
    data: []
  };
  const slider = stored.findIndex(
    ({ generalTypeFields }) => generalTypeFields === "Slider"
  );
  const groups = [...stored];
  groups.splice(slider + 1, 0, brandGroup);
  return withBrandOptions(groups, brands);
};

export const withSubtypeGroup = (
  groups: FilterGroup[],
  scope: FilterScope,
  label: string
): FilterGroup[] => {
  const registry = scope.type ? subtypeSlugs(scope.type) : [];
  const options = (scope.subtypes ?? []).filter(({ slug }) =>
    registry.includes(slug)
  );
  if (scope.subtype || !options.length) return groups;
  const subtypeGroup: FilterGroup = {
    label,
    generalName: SUBTYPE_FILTER,
    generalTypeFields: "Checkbox",
    defaultValueDropdown: true,
    keepEmpty: true,
    data: options.map(({ slug, name }) => ({
      type: "Checkbox",
      label: name,
      value: slug
    }))
  };
  const brand = groups.findIndex(
    ({ generalName }) => generalName === BRAND_FIELD
  );
  const anchor =
    brand >= 0
      ? brand
      : groups.findIndex(
          ({ generalTypeFields }) => generalTypeFields === "Slider"
        );
  const result = [...groups];
  result.splice(anchor + 1, 0, subtypeGroup);
  return result;
};

export const facetFilters = (scope: FilterScope, values: ListFilters) =>
  buildListFilters({ ...scope, urlFilters: values });

const optionField = (group: FilterGroup, option: FilterOption) =>
  typeof option.name === "string" && option.name
    ? option.name
    : (group.generalName as string);

export const facetRequestGroups = (
  groups: FilterGroup[],
  toggles: readonly FilterToggle[]
): FacetGroupInput[] => {
  const byField = new Map<string, unknown[]>();
  for (const group of groups) {
    if (!isCheckboxGroup(group)) continue;
    for (const option of group.data ?? []) {
      const field = optionField(group, option);
      const values = byField.get(field) ?? [];
      if (!values.includes(option.value)) values.push(option.value);
      byField.set(field, values);
    }
  }
  const requested: FacetGroupInput[] = [];
  let valueCount = 0;
  for (const group of [
    ...toggles.map(({ field }) => ({
      field,
      values: [TOGGLE_VALUE] as unknown[]
    })),
    ...Array.from(byField, ([field, values]) => ({ field, values }))
  ]) {
    const room = MAX_FACET_VALUES - valueCount;
    if (requested.length >= MAX_FACET_GROUPS || room <= 0) break;
    const values = group.values.slice(0, room);
    requested.push({ field: group.field, values });
    valueCount += values.length;
  }
  return requested;
};

const isSelected = (values: ListFilters, field: string, value: unknown) => {
  const current = valueAt(values, field);
  const list = Array.isArray(current) ? current : [current];
  return list.some(
    (item) => item !== undefined && String(item) === String(value)
  );
};

// Stale counts belong to the previous selection, so they never hide an option.
export const applyFacetCounts = (
  groups: FilterGroup[],
  counts: FacetCounts | null,
  values: ListFilters,
  stale = false
): FilterGroup[] => {
  if (!counts) return groups;
  return groups.flatMap((group) => {
    if (!isCheckboxGroup(group) || !group.data) return [group];
    const data = group.data.flatMap((option) => {
      const field = optionField(group, option);
      const count = counts[field]?.[String(option.value)];
      if (count === undefined) return [option];
      if (stale) return [{ ...option, count, countStale: true }];
      if (
        count === 0 &&
        !group.keepEmpty &&
        !isSelected(values, field, option.value)
      ) {
        return [];
      }
      return [{ ...option, count }];
    });
    return data.length ? [{ ...group, data }] : [];
  });
};
