import type { City } from "./branchMap";
import recorded from "./popularCities.json";

export const POPULAR_CITIES: City[] = recorded.map(
  ({ label, value, deliveryCity, name, area }) => ({
    label,
    value,
    deliveryCity,
    name,
    area
  })
);
