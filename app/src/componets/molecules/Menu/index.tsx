"use client";

import { List, Icon } from "@/componets/atoms";
import cx from "clsx";
import { useTranslations } from "next-intl";
import {
  CSSProperties,
  FC,
  FocusEvent,
  KeyboardEvent,
  KeyboardEventHandler,
  MouseEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from "react";

import { Link, usePathname } from "@/utils/navigation";
import { NavListType } from "@/utils/types";

const MENU_CHILD_LIMIT = 4;

const SWITCH_DELAY = 120;
const CLOSE_DELAY = 200;
const VIEWPORT_GUTTER = 16;
const MAX_COLUMNS = 5;
const COLUMN_WIDTH = 164;
const COLUMN_GAP = 24;
const PANEL_PADDING_X = 40;
const MIN_PANEL_HEIGHT = 240;
const MIN_LINES_PER_COLUMN = 4;
const COLUMN_RULE = "1px solid rgba(0, 0, 0, 0.08)";
const HEADER_GAP = 8;
const SCROLL_END_SLACK = 4;

const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

interface MenuProps {
  closed?: boolean;
  handleClose?: () => void;
  onEscape?: () => void;
  classes?: {
    wrapper?: string;
    list?: string;
  };
}

interface Room {
  width: number;
  height: number;
  offset: number;
}

interface RoomInput {
  navTop: number;
  navRight: number;
  headerBottom: number;
  viewportWidth: number;
  viewportHeight: number;
}

export const panelRoom = ({
  navTop,
  navRight,
  headerBottom,
  viewportWidth,
  viewportHeight
}: RoomInput): Room => {
  const top = Math.max(navTop, headerBottom, 0);
  return {
    width: viewportWidth - navRight - VIEWPORT_GUTTER,
    height: viewportHeight - top - VIEWPORT_GUTTER,
    offset: top - navTop
  };
};

const sameRoom = (a: Room | null, b: Room) =>
  a !== null &&
  a.width === b.width &&
  a.height === b.height &&
  a.offset === b.offset;

interface TapInput {
  canHover: boolean;
  hasPanel: boolean;
  wasOpen: boolean;
  fromPointer: boolean;
}

export const firstTapOpens = ({
  canHover,
  hasPanel,
  wasOpen,
  fromPointer
}: TapInput) => !canHover && hasPanel && !wasOpen && fromPointer;

export const childClassName = (index: number) =>
  index === MENU_CHILD_LIMIT - 1
    ? "[@media(max-height:760px)]:hidden"
    : undefined;

const focusRing =
  "rounded-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text";

const hasChildren = (type: NavListType) => Boolean(type.list?.length);

export const panelTypes = (category: NavListType) => {
  const types = category.list ?? [];
  return [
    ...types.filter((type) => !hasChildren(type)),
    ...types.filter(hasChildren)
  ];
};

export const panelLayout = (category: NavListType, room: Room | null) => {
  const lines = (category.list ?? []).reduce(
    (sum, type) =>
      sum +
      1 +
      (type.list ? Math.min(type.list.length, MENU_CHILD_LIMIT) + 1 : 0),
    0
  );
  let columns = Math.max(
    1,
    Math.min(
      MAX_COLUMNS,
      category.list?.length ?? 0,
      Math.ceil(lines / MIN_LINES_PER_COLUMN)
    )
  );
  if (room) {
    const fit = Math.floor(
      (room.width - PANEL_PADDING_X + COLUMN_GAP) / (COLUMN_WIDTH + COLUMN_GAP)
    );
    columns = Math.max(1, Math.min(columns, fit));
  }
  const width =
    columns * COLUMN_WIDTH + (columns - 1) * COLUMN_GAP + PANEL_PADDING_X;
  const panel: CSSProperties = {
    width: room ? Math.min(width, room.width) : width
  };
  if (room) {
    panel.maxHeight = Math.max(MIN_PANEL_HEIGHT, room.height);
    panel.top = room.offset - 1;
    panel.minHeight = `calc(100% + 2px - ${room.offset}px)`;
  }
  const list: CSSProperties = {
    columnCount: columns,
    columnGap: COLUMN_GAP,
    columnRule: COLUMN_RULE
  };
  return { columns, panel, list };
};

const linksIn = (element: Element | null | undefined) =>
  Array.from(
    element?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []
  ).filter((link) => link.getClientRects().length > 0);

const moveFocus = (links: HTMLElement[], current: Element, step: number) => {
  const index = links.indexOf(current as HTMLElement);
  const next = links[(index + step + links.length) % links.length];
  next?.focus();
};

interface PanelProps {
  id: string;
  category: NavListType;
  hidden: boolean;
  room: Room | null;
  allLabel: string;
  handleClose: () => void;
  onMouseEnter: () => void;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
}

const Panel: FC<PanelProps> = ({
  id,
  category,
  hidden,
  room,
  allLabel,
  handleClose,
  onMouseEnter,
  onKeyDown
}) => {
  const types = panelTypes(category);
  const grouped = types.some((type) => type.list?.length);
  const layout = panelLayout(category, room);
  const ref = useRef<HTMLDivElement>(null);
  const [hasMore, setHasMore] = useState(false);

  const updateMore = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    setHasMore(
      element.scrollTop + element.clientHeight <
        element.scrollHeight - SCROLL_END_SLACK
    );
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (!hidden) updateMore();
  }, [hidden, room, updateMore]);

  return (
    <div
      ref={ref}
      id={id}
      hidden={hidden}
      onMouseEnter={onMouseEnter}
      onKeyDown={onKeyDown}
      onScroll={updateMore}
      style={layout.panel}
      className={cx(
        "absolute -top-px left-[calc(100%+1px)] min-h-[calc(100%+2px)] max-h-[calc(100dvh-8rem)]",
        "bg-white border border-l-0 border-black border-opacity-10 rounded-r-2xl",
        "shadow-3xl shadow-card-shadow-color overflow-y-auto overscroll-contain",
        "py-4 px-5"
      )}
    >
      <List style={layout.list}>
        {types.map((type) => {
          const children = type.list ?? [];
          return (
            <List.Item
              key={type.link}
              className={cx("break-inside-avoid", grouped ? "pb-4" : "pb-1")}
            >
              <Link
                href={type.link}
                onClick={handleClose}
                className={cx(
                  "block w-fit text-black hover:text-primary",
                  grouped
                    ? "text-[15px] leading-5 font-semibold"
                    : "text-[15px] leading-5 py-0.5",
                  focusRing
                )}
              >
                {type.name}
              </Link>
              {children.length > 0 && (
                <List className="mt-1 ml-px pl-3 border-l border-black border-opacity-10">
                  {children.slice(0, MENU_CHILD_LIMIT).map((child, index) => (
                    <List.Item
                      key={child.link}
                      className={childClassName(index)}
                    >
                      <Link
                        href={child.link}
                        onClick={handleClose}
                        className={cx(
                          "block w-fit text-sm leading-5 py-0.5 text-secondary-base hover:text-primary",
                          focusRing
                        )}
                      >
                        {child.name}
                      </Link>
                    </List.Item>
                  ))}
                  <List.Item>
                    <Link
                      href={type.link}
                      onClick={handleClose}
                      className={cx(
                        "group flex w-fit items-center gap-1 text-sm leading-5 py-0.5 text-primary-text hover:text-primary",
                        focusRing
                      )}
                    >
                      {allLabel}
                      <span className="sr-only">: {type.name}</span>
                      <Icon
                        type="ChevronRightIcon"
                        className="w-4 h-4 stroke-2 stroke-primary-text group-hover:stroke-primary"
                      />
                    </Link>
                  </List.Item>
                </List>
              )}
            </List.Item>
          );
        })}
      </List>
      {hasMore && (
        <div
          aria-hidden="true"
          className="sticky bottom-0 -mx-5 -mt-12 h-12 bg-gradient-to-t from-white pointer-events-none"
        />
      )}
    </div>
  );
};

const Menu: FC<MenuProps> = ({ classes, closed, handleClose, onEscape }) => {
  const t = useTranslations();
  const menu: NavListType[] = t.raw("Nav.menu");
  const allLabel = t("Nav.menuAll");
  const pathname = usePathname();
  const baseId = useId();
  const navRef = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tap = useRef<{ link: string; wasOpen: boolean } | null>(null);
  const backTab = useRef(false);
  const [active, setActive] = useState<string | null>(null);
  const [room, setRoom] = useState<Room | null>(null);

  const clearTimer = useCallback(() => clearTimeout(timer.current), []);

  const open = (link: string) => {
    clearTimer();
    setActive(link);
  };

  const close = useCallback(() => {
    clearTimer();
    setActive(null);
  }, [clearTimer]);

  const openWithIntent = (link: string) => {
    clearTimer();
    if (active === null) {
      setActive(link);
      return;
    }
    timer.current = setTimeout(() => setActive(link), SWITCH_DELAY);
  };

  const scheduleClose = () => {
    clearTimer();
    timer.current = setTimeout(() => setActive(null), CLOSE_DELAY);
  };

  const finish = () => {
    close();
    handleClose?.();
  };

  useEffect(() => {
    if (closed) close();
  }, [closed, close]);

  useEffect(() => {
    close();
  }, [pathname, close]);

  useEffect(() => clearTimer, [clearTimer]);

  useEffect(() => {
    if (!active) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!navRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [active, close]);

  useIsomorphicLayoutEffect(() => {
    if (!active) return;
    const measure = () => {
      const rect = navRef.current?.getBoundingClientRect();
      if (!rect) return;
      const header = document.querySelector("[data-store-header]");
      const next = panelRoom({
        navTop: rect.top,
        navRight: rect.right,
        headerBottom:
          header && !header.contains(navRef.current)
            ? header.getBoundingClientRect().bottom + HEADER_GAP
            : 0,
        viewportWidth: document.documentElement.clientWidth,
        viewportHeight: window.innerHeight
      });
      setRoom((current) => (sameRoom(current, next) ? current : next));
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, { passive: true });
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure);
    };
  }, [active]);

  useEffect(() => {
    const handleKeyDown = (event: { key: string; shiftKey: boolean }) => {
      backTab.current = event.key === "Tab" && event.shiftKey;
    };
    const handlePointerDown = () => {
      backTab.current = false;
    };
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, []);

  const focusPanelEdge = (panelId: string, edge: "first" | "last") =>
    requestAnimationFrame(() => {
      const links = linksIn(document.getElementById(panelId));
      (edge === "first" ? links[0] : links[links.length - 1])?.focus();
    });

  const handleCategoryFocus =
    (item: NavListType, panelId: string) =>
    (event: FocusEvent<HTMLAnchorElement>) => {
      if (!item.list) {
        close();
        return;
      }
      open(item.link);
      const from = event.relatedTarget as Node | null;
      const cameBack =
        backTab.current &&
        from &&
        !document.getElementById(panelId)?.contains(from) &&
        event.currentTarget.compareDocumentPosition(from) &
          Node.DOCUMENT_POSITION_FOLLOWING;
      if (cameBack) focusPanelEdge(panelId, "last");
    };

  const handleCategoryPointerDown = (item: NavListType) => () => {
    tap.current = { link: item.link, wasOpen: active === item.link };
  };

  const handleCategoryClick =
    (item: NavListType) => (event: MouseEvent<HTMLAnchorElement>) => {
      const pressed = tap.current?.link === item.link ? tap.current : null;
      tap.current = null;
      if (
        firstTapOpens({
          canHover: !window.matchMedia("(hover: none)").matches,
          hasPanel: Boolean(item.list),
          wasOpen: pressed?.wasOpen ?? false,
          fromPointer: Boolean(pressed)
        })
      ) {
        event.preventDefault();
        open(item.link);
        return;
      }
      finish();
    };

  const categoryLinks = () =>
    Array.from(
      navRef.current?.querySelectorAll<HTMLElement>("[data-category]") ?? []
    );

  const handleCategoryKeyDown =
    (item: NavListType, panelId: string) =>
    (event: KeyboardEvent<HTMLAnchorElement>) => {
      const links = categoryLinks();
      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          moveFocus(links, event.currentTarget, 1);
          break;
        case "ArrowUp":
          event.preventDefault();
          moveFocus(links, event.currentTarget, -1);
          break;
        case "Home":
          event.preventDefault();
          links[0]?.focus();
          break;
        case "End":
          event.preventDefault();
          links[links.length - 1]?.focus();
          break;
        case "ArrowRight":
          if (!item.list) break;
          event.preventDefault();
          open(item.link);
          focusPanelEdge(panelId, "first");
          break;
        case "Escape":
          event.preventDefault();
          if (active) close();
          else onEscape?.();
          break;
      }
    };

  const handlePanelKeyDown =
    (trigger: () => HTMLElement | null) =>
    (event: KeyboardEvent<HTMLDivElement>) => {
      const links = linksIn(event.currentTarget);
      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          moveFocus(links, event.target as Element, 1);
          break;
        case "ArrowUp":
          event.preventDefault();
          moveFocus(links, event.target as Element, -1);
          break;
        case "ArrowLeft":
          event.preventDefault();
          trigger()?.focus();
          break;
        case "Escape":
          event.preventDefault();
          event.stopPropagation();
          trigger()?.focus();
          close();
          break;
      }
    };

  const handleBlur = (event: FocusEvent<HTMLElement>) => {
    const nav = navRef.current;
    if (!nav || nav.contains(event.relatedTarget as Node | null)) return;
    if (!event.relatedTarget && nav.matches(":hover")) return;
    close();
  };

  return (
    <nav
      ref={navRef}
      onMouseLeave={scheduleClose}
      onMouseEnter={clearTimer}
      onBlur={handleBlur}
      className={cx(
        "bg-white flex w-fit rounded-2xl border py-2 border-black border-opacity-10 shadow-3xl shadow-card-shadow-color",
        { "rounded-r-none": active },
        classes?.wrapper
      )}
    >
      <List className={cx("w-full py-4 px-6", classes?.list)}>
        {menu.map((item, index) => {
          const isActive = active === item.link;
          const panelId = `${baseId}-${index}`;
          const triggerId = `${panelId}-trigger`;
          return (
            <List.Item
              key={item.link}
              className="flex flex-col border-b border-black border-opacity-5 last:border-none py-4 first:pt-0 last:pb-0"
            >
              <Link
                id={triggerId}
                href={item.link}
                data-category=""
                onPointerDown={handleCategoryPointerDown(item)}
                onClick={handleCategoryClick(item)}
                onMouseEnter={() => item.list && openWithIntent(item.link)}
                onFocus={handleCategoryFocus(item, panelId)}
                onKeyDown={handleCategoryKeyDown(item, panelId)}
                aria-expanded={item.list ? isActive : undefined}
                aria-controls={item.list ? panelId : undefined}
                className={cx(
                  "text-black text-base leading-5 group whitespace-nowrap w-full flex gap-3 justify-between items-center hover:text-primary",
                  focusRing,
                  { "text-primary": isActive }
                )}
              >
                {item.name}
                {item.list && (
                  <Icon
                    type="ChevronRightIcon"
                    className={cx(
                      "w-5 h-5 stroke-black group-hover:stroke-primary stroke-2",
                      { "stroke-primary": isActive }
                    )}
                  />
                )}
              </Link>
              {item.list && (
                <Panel
                  id={panelId}
                  category={item}
                  hidden={!isActive}
                  room={room}
                  allLabel={allLabel}
                  handleClose={finish}
                  onMouseEnter={clearTimer}
                  onKeyDown={handlePanelKeyDown(() =>
                    document.getElementById(triggerId)
                  )}
                />
              )}
            </List.Item>
          );
        })}
      </List>
    </nav>
  );
};

export { Menu };
