"use client";

import { Label, Icon, Button } from "@/componets/atoms";
import cx from "clsx";
import { useTranslations } from "next-intl";
import {
  ChangeEvent,
  KeyboardEvent,
  forwardRef,
  useEffect,
  useId,
  useRef,
  useState
} from "react";

import { OptionsType } from "@/utils/types";

import { Price } from "../Price";
import { AutocompleteProps } from "./index.types";

const Autocomplete = forwardRef<HTMLInputElement, AutocompleteProps>(
  (
    {
      classes,
      label,
      helperText,
      id,
      full,
      isRequred,
      sideElements = {},
      options,
      emptyText,
      emptyContent,
      loadingText,
      handleOptionClick,
      onChange,
      isLoading,
      currentValue,
      setCurrentValue,
      open,
      setOpen,
      onKeyDown,
      onClick,
      ...props
    },
    ref
  ) => {
    const t = useTranslations("A11y");
    const baseId = useId();
    const inputId = id ?? `${baseId}input`;
    const labelId = `${baseId}label`;
    const listId = `${baseId}list`;
    const helperId = `${baseId}helper`;
    const optionId = (index: number) => `${baseId}option${index}`;
    const [activeIndex, setActiveIndex] = useState(-1);
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const [isRenderTop, setIsRenderTop] = useState(false);
    const [value, setValue] = useState("");
    const [isOpen, setIsOpen] = useState(false);
    const { left, right } = sideElements;

    const handleOpenList = () => {
      setIsOpen(true);
      setOpen?.(true);
    };

    const handleCloseList = () => {
      setIsOpen(false);
      setOpen?.(false);
    };

    const handleCloseOnBlur = () => {
      handleCloseList();
      const hasOption = options.some((option) => option.label === value);
      if (!hasOption && value) {
        setValue("");
        setCurrentValue?.("");
      }
    };

    const handleClick = (option: OptionsType) => {
      if (handleOptionClick) {
        handleOptionClick(option);
      }
      setValue(option.label);
      handleCloseList();
    };

    const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
      const value = event.target.value;
      setValue(value);
      setCurrentValue?.(value);
      if (onChange) {
        onChange(event);
      }
    };

    const hasOptions = !isLoading && options?.length > 0;

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!isOpen) handleOpenList();
        if (!hasOptions) return;
        const count = options.length;
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActiveIndex((current) =>
          current < 0
            ? step > 0
              ? 0
              : count - 1
            : (current + step + count) % count
        );
        return;
      }
      if (event.key === "Enter" && isOpen && hasOptions && activeIndex >= 0) {
        event.preventDefault();
        handleClick(options[activeIndex]);
        return;
      }
      if (event.key === "Escape" && isOpen) {
        event.preventDefault();
        handleCloseList();
        return;
      }
      if (event.key === "Tab" && isOpen) {
        handleCloseList();
      }
      onKeyDown?.(event);
    };

    const handleResetValue = () => {
      setValue("");
      setCurrentValue?.("");
      handleCloseList();
    };

    const updatePosition = () => {
      if (!wrapperRef.current) return;
      const rect = wrapperRef.current?.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const neededSpace = 250;

      setIsRenderTop(spaceBelow < neededSpace);
    };

    useEffect(() => {
      window.addEventListener("resize", updatePosition);
      window.addEventListener("scroll", updatePosition, true);
      return () => {
        window.removeEventListener("resize", updatePosition);
        window.removeEventListener("scroll", updatePosition, true);
      };
    }, []);

    useEffect(() => {
      setValue(currentValue || "");
    }, [currentValue]);

    useEffect(() => {
      setIsOpen(Boolean(open));
    }, [open]);

    const firstCustomValue = options[0]?.content ? options[0].value : undefined;
    const previousCustomValue = useRef(firstCustomValue);
    useEffect(() => {
      const keepFirst =
        isOpen &&
        firstCustomValue &&
        firstCustomValue === previousCustomValue.current;
      previousCustomValue.current = firstCustomValue;
      setActiveIndex((index) => (keepFirst && index === 0 ? 0 : -1));
    }, [options, isOpen, firstCustomValue]);

    useEffect(() => {
      if (activeIndex < 0) return;
      document
        .getElementById(`${baseId}option${activeIndex}`)
        ?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, baseId]);

    return (
      <>
        {isOpen && (
          <div
            className="fixed h-full w-full inset-0 z-10"
            onClick={handleCloseOnBlur}
          ></div>
        )}
        <div
          onClick={(event) => event.stopPropagation()}
          ref={wrapperRef}
          className={cx(
            "relative ",
            classes?.wrapper,
            full ? "w-full" : "w-fit",
            { "z-20": isOpen }
          )}
        >
          <div
            className={cx(
              "flex flex-col w-auto gap-2 relative",
              full ? "w-full" : "w-fit",
              classes?.container
            )}
          >
            {label && (
              <Label
                id={labelId}
                isRequred={isRequred}
                className={cx(classes?.label, {
                  "!text-accent-content": Boolean(helperText)
                })}
                htmlFor={inputId}
              >
                {label}
              </Label>
            )}
            <div
              className={cx(
                "rounded-md bg-white border px-4 relative flex items-center focus:shadow-lg border-secondary h-12 focus-within:ring-2 focus-within:ring-inset focus-within:ring-primary-text",
                classes?.containerInput,
                full ? "w-full" : "w-fit",
                { "!border-accent-content": helperText }
              )}
            >
              {left}
              <input
                id={inputId}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={isOpen}
                aria-controls={listId}
                aria-activedescendant={
                  isOpen && hasOptions && activeIndex >= 0
                    ? optionId(activeIndex)
                    : undefined
                }
                aria-required={label && isRequred ? true : undefined}
                aria-invalid={helperText ? true : undefined}
                aria-describedby={helperText ? helperId : undefined}
                {...props}
                ref={ref}
                value={value}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                onFocus={handleOpenList}
                onClick={(event) => {
                  onClick?.(event);
                  if (!isOpen) handleOpenList();
                }}
                className={cx(
                  "text-black outline-none h-full w-full placeholder:text-base placeholder:font-light",
                  props?.className
                )}
              />
              {isOpen && (
                <ul
                  id={listId}
                  role="listbox"
                  aria-labelledby={label ? labelId : undefined}
                  aria-label={
                    label ? undefined : props["aria-label"] ?? props.placeholder
                  }
                  className={cx(
                    "absolute max-h-60 left-0 z-10 w-full bg-white overflow-auto my-1 rounded-md border border-secondary shadow",
                    isRenderTop ? "bottom-full" : "top-full",
                    classes?.list
                  )}
                >
                  {isLoading ? (
                    <li
                      role="option"
                      aria-selected={false}
                      aria-disabled="true"
                      aria-label={loadingText ?? t("loading")}
                      className="px-4 py-2 flex items-center gap-2 text-sm md:text-base text-black"
                    >
                      <Icon
                        type="SpinnerIcon"
                        className="w-5 h-5 shrink-0 animate-spin"
                      />
                      {loadingText}
                    </li>
                  ) : options?.length ? (
                    options?.map((option, index) => {
                      return (
                        <li
                          key={option.value}
                          id={optionId(index)}
                          role="option"
                          aria-selected={index === activeIndex}
                          onClick={() => handleClick(option)}
                          className={cx(
                            "cursor-pointer hover:bg-gray-100",
                            option.content
                              ? "p-2"
                              : "px-4 py-2 flex gap-1 items-center text-sm md:text-base",
                            { "bg-gray-100": index === activeIndex }
                          )}
                        >
                          {option.content ?? (
                            <>
                              {option.image && option.alt && (
                                <div className="min-w-12 h-12 relative">
                                  <img
                                    src={option.image}
                                    loading="lazy"
                                    decoding="async"
                                    alt=""
                                    className="absolute inset-0 h-full w-full"
                                  />
                                </div>
                              )}
                              <span className="flex flex-col">
                                {option.label}
                                {option.price !== undefined && (
                                  <Price
                                    price={option.price}
                                    discount={option.discount ?? 0}
                                    weight={option.weight}
                                    className="!text-lg"
                                  />
                                )}
                              </span>
                            </>
                          )}
                        </li>
                      );
                    })
                  ) : (
                    <li
                      role="option"
                      aria-selected={false}
                      aria-disabled="true"
                      className="px-4 py-2 hover:bg-gray-100 cursor-pointer"
                    >
                      {emptyContent ?? emptyText}
                    </li>
                  )}
                </ul>
              )}
              {value && (
                <Button
                  className="!h-5 !w-5"
                  color="transparent"
                  type="button"
                  aria-label={t("clear")}
                  onClick={handleResetValue}
                >
                  <Icon type="CloseIcon" className="fill-black w-5 h-5" />
                </Button>
              )}
              {right ? (
                right
              ) : (
                <Icon
                  type="ChevronDownIcon"
                  className="fill-secondary w-4 h-4"
                />
              )}
            </div>
            {helperText && (
              <span
                id={helperId}
                className={cx(
                  "text-accent-content text-xs font-light absolute top-full",
                  classes?.helperText
                )}
              >
                {helperText}
              </span>
            )}
          </div>
        </div>
      </>
    );
  }
);

Autocomplete.displayName = "Autocomplete";
export { Autocomplete };
