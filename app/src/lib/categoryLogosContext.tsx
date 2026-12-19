"use client";

import { type FC, type ReactNode, createContext, useContext } from "react";

export type CategoryLogos = Record<string, string>;

const CategoryLogosContext = createContext<CategoryLogos>({});

export const CategoryLogosProvider: FC<{
  logos: CategoryLogos;
  children: ReactNode;
}> = ({ logos, children }) => (
  <CategoryLogosContext.Provider value={logos}>
    {children}
  </CategoryLogosContext.Provider>
);

export const useCategoryLogos = () => useContext(CategoryLogosContext);
