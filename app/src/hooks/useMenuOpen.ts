"use client";

import {
  type ReactNode,
  createContext,
  createElement,
  useContext,
  useState
} from "react";

type MenuState = [boolean, (open: boolean) => void];

const MenuOpenContext = createContext<{
  catalog: MenuState;
  sidebar: MenuState;
} | null>(null);

export const MenuOpenProvider = ({ children }: { children: ReactNode }) => {
  const catalog = useState(false);
  const sidebar = useState(false);
  return createElement(
    MenuOpenContext.Provider,
    { value: { catalog, sidebar } },
    children
  );
};

const useMenuOpen = () => {
  const menus = useContext(MenuOpenContext);
  if (!menus) throw new Error("Menu controls require MenuOpenProvider");
  return menus;
};

export const useCatalogOpen = () => useMenuOpen().catalog;
export const useSidebarOpen = () => useMenuOpen().sidebar;
