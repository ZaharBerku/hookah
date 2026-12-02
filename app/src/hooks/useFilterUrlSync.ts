import { createContext, useContext } from "react";

export const FilterUrlSyncContext = createContext(true);

export const useFilterUrlSync = () => useContext(FilterUrlSyncContext);
