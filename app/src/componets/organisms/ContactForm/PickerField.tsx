"use client";

import { Icon, Label } from "@/componets/atoms";
import cx from "clsx";
import { useTranslations } from "next-intl";
import { forwardRef, useId } from "react";

interface PickerFieldProps {
  label: string;
  placeholder: string;
  value: string;
  helperText?: string | boolean;
  "aria-describedby"?: string;
  isRequred?: boolean;
  expanded: boolean;
  onOpen: () => void;
  onClear: () => void;
}

const PickerField = forwardRef<HTMLButtonElement, PickerFieldProps>(
  (
    {
      label,
      placeholder,
      value,
      helperText,
      "aria-describedby": describedBy,
      isRequred,
      expanded,
      onOpen,
      onClear
    },
    ref
  ) => {
    const t = useTranslations("A11y");
    const baseId = useId();
    const buttonId = `${baseId}button`;
    const labelId = `${baseId}label`;
    const valueId = `${baseId}value`;
    const helperId = `${baseId}helper`;

    return (
      <div className="relative flex w-full flex-col gap-2">
        <Label
          id={labelId}
          htmlFor={buttonId}
          isRequred={isRequred}
          className={cx({ "!text-accent-content": Boolean(helperText) })}
        >
          {label}
        </Label>
        <div className="relative">
          <button
            ref={ref}
            id={buttonId}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={expanded}
            aria-labelledby={value ? `${labelId} ${valueId}` : labelId}
            aria-describedby={
              [helperText && helperId, describedBy].filter(Boolean).join(" ") ||
              undefined
            }
            onClick={onOpen}
            className={cx(
              "flex h-12 w-full items-center gap-2 rounded-md border border-secondary bg-white pl-4 pr-3 text-left outline-none focus:ring-2 focus:ring-inset focus:ring-primary-text",
              { "!border-accent-content": helperText }
            )}
          >
            <span
              id={valueId}
              className={cx(
                "block min-w-0 flex-1 truncate",
                value ? "mr-11 text-black" : "font-light text-gray-400"
              )}
            >
              {value || placeholder}
            </span>
            <Icon
              type="ChevronDownIcon"
              className="h-4 w-4 shrink-0 fill-secondary"
            />
          </button>
          {value && (
            <button
              type="button"
              aria-label={`${t("clear")}: ${label}`}
              onClick={onClear}
              className="absolute right-9 top-0.5 flex h-11 w-11 items-center justify-center rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-text"
            >
              <Icon type="CloseIcon" className="h-5 w-5 fill-black" />
            </button>
          )}
        </div>
        {helperText && (
          <span
            id={helperId}
            className="absolute top-full text-xs font-light text-accent-content"
          >
            {helperText}
          </span>
        )}
      </div>
    );
  }
);

PickerField.displayName = "PickerField";
export { PickerField };
