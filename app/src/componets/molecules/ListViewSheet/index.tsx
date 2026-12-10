"use client";

import { Icon, Modal, Portal } from "@/componets/atoms";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import { type KeyboardEvent, useId, useRef, useState } from "react";

import { useListView } from "@/hooks/useListView";
import { LIST_VIEWS, type ListView, applyListView } from "@/lib/listView";

const Preview = ({ view, small }: { view: ListView; small?: boolean }) => {
  const tile = clsx(
    "bg-current opacity-60",
    small ? "rounded-[1px]" : "rounded-sm"
  );
  const box = small ? "h-4 w-4 gap-0.5" : "h-10 w-10 gap-1";
  if (view === "grid")
    return (
      <span aria-hidden="true" className={clsx("grid grid-cols-2", box)}>
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={tile} />
        ))}
      </span>
    );
  if (view === "large")
    return (
      <span aria-hidden="true" className={clsx("flex flex-col", box)}>
        <span className={clsx(tile, "flex-[3]")} />
        <span className={clsx(tile, small ? "h-0.5 w-2/3" : "h-1.5 w-2/3")} />
      </span>
    );
  return (
    <span aria-hidden="true" className={clsx("flex flex-col", box)}>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={clsx("flex flex-1", small ? "gap-0.5" : "gap-1")}
        >
          <span className={clsx(tile, small ? "w-1" : "w-3")} />
          <span className={clsx(tile, "flex-1")} />
        </span>
      ))}
    </span>
  );
};

const ListViewButton = () => {
  const t = useTranslations("ListView");
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const view = useListView();

  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const choose = (next: ListView) => {
    applyListView(next);
    setOpen(false);
  };

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = optionRefs.current.findIndex(
      (option) => option === document.activeElement
    );
    const last = LIST_VIEWS.length - 1;
    const target = {
      ArrowDown: current + 1,
      ArrowRight: current + 1,
      ArrowUp: current - 1,
      ArrowLeft: current - 1,
      Home: 0,
      End: last
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    optionRefs.current[
      (target + LIST_VIEWS.length) % LIST_VIEWS.length
    ]?.focus();
  };

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t("title")}: ${t(`options.${view}`)}`}
        className="flex items-center gap-1.5 rounded-full bg-light px-2 xxs:px-3 py-1"
        onClick={() => setOpen(true)}
      >
        <Preview view={view} small />
        {t("title")}
      </button>
      <Portal>
        <Modal
          labelledBy={titleId}
          open={open}
          onClose={() => setOpen(false)}
          classes={{ container: "flex flex-col w-full gap-4 max-w-md" }}
        >
          <Modal.Header onClose={() => setOpen(false)}>
            <h2 id={titleId} className="text-black text-xl font-bold">
              {t("title")}
            </h2>
          </Modal.Header>
          <Modal.Body>
            <div
              role="radiogroup"
              aria-labelledby={titleId}
              className="flex flex-col"
              onKeyDown={moveFocus}
            >
              {LIST_VIEWS.map((option, index) => (
                <button
                  key={option}
                  ref={(node) => {
                    optionRefs.current[index] = node;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={view === option}
                  tabIndex={view === option ? 0 : -1}
                  onClick={() => choose(option)}
                  className={clsx(
                    "flex min-h-[56px] items-center gap-4 border-b border-black border-opacity-10 py-3 text-left text-base last:border-none",
                    view === option
                      ? "font-bold text-primary-text"
                      : "text-black"
                  )}
                >
                  <Preview view={option} />
                  <span className="flex flex-1 flex-col">
                    {t(`options.${option}`)}
                    <span className="text-sm font-normal text-black text-opacity-60">
                      {t(`hints.${option}`)}
                    </span>
                  </span>
                  {view === option && (
                    <Icon
                      type="CheckIcon"
                      className="h-4 w-4 fill-primary-text"
                    />
                  )}
                </button>
              ))}
            </div>
          </Modal.Body>
        </Modal>
      </Portal>
    </>
  );
};

export { ListViewButton };
