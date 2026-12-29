"use client";

import {
  type Context,
  type ReactNode,
  createContext,
  createElement,
  useContext,
  useState
} from "react";

type MenuState = [boolean, (open: boolean) => void];
type ProviderProps = { children: ReactNode };

const CatalogOpenContext = createContext<MenuState | null>(null);
const SidebarOpenContext = createContext<MenuState | null>(null);

const CatalogOpenProvider = ({ children }: ProviderProps) =>
  createElement(
    CatalogOpenContext.Provider,
    { value: useState(false) },
    children
  );

const SidebarOpenProvider = ({ children }: ProviderProps) =>
  createElement(
    SidebarOpenContext.Provider,
    { value: useState(false) },
    children
  );

export const MenuOpenProvider = ({ children }: ProviderProps) =>
  createElement(CatalogOpenProvider, {
    children: createElement(SidebarOpenProvider, { children })
  });

const useMenuOpen = (context: Context<MenuState | null>) => {
  const menu = useContext(context);
  if (!menu) throw new Error("Menu controls require MenuOpenProvider");
  return menu;
};

export const useCatalogOpen = () => useMenuOpen(CatalogOpenContext);
export const useSidebarOpen = () => useMenuOpen(SidebarOpenContext);
