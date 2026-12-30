import { Label } from "@/componets/atoms/Label";
import cx from "clsx";
import { FC, useId } from "react";
import { NumberFormatBase, usePatternFormat } from "react-number-format";

import { resolvePatternChange } from "@/lib/patternChange";

import { FieldFormatProps } from "./index.types";

const FieldFormat: FC<FieldFormatProps> = ({
  classes,
  label,
  helperText,
  id,
  full,
  isRequred,
  sideElements = {},
  isError = Boolean(helperText),
  normalizeDigits,
  ...props
}) => {
  const patternProps = usePatternFormat(props);
  const removeFormatting: typeof patternProps.removeFormatting = (
    value,
    caretMeta
  ) => {
    const changeMeta = caretMeta && resolvePatternChange(value, caretMeta);
    const digits = patternProps.removeFormatting!(value, changeMeta);
    if (!normalizeDigits) return digits;
    const firstSlot = props.format.indexOf(props.patternChar ?? "#");
    const insertedAtStart =
      !!changeMeta &&
      changeMeta.to.end > changeMeta.to.start &&
      changeMeta.to.start <= firstSlot;
    return normalizeDigits(digits, insertedAtStart);
  };
  const { left, right } = sideElements;
  const baseId = useId();
  const inputId = id ?? `${baseId}input`;
  const helperId = `${baseId}helper`;
  const describedBy =
    cx(props["aria-describedby"], helperText && helperId) || undefined;
  return (
    <div className={cx(classes?.wrapper, full ? "w-full" : "w-fit")}>
      <div
        className={cx(
          "flex flex-col w-auto gap-2 relative",
          full ? "w-full" : "w-fit",
          classes?.container
        )}
      >
        {label && (
          <Label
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
            "rounded-md overflow-hidden px-4 bg-white border flex items-center focus:shadow-lg border-secondary h-12 focus-within:ring-2 focus-within:ring-inset focus-within:ring-primary-text",
            classes?.containerInput,
            full ? "w-full" : "w-fit",
            { "border-accent-content": helperText }
          )}
        >
          {left}
          <NumberFormatBase
            {...patternProps}
            removeFormatting={removeFormatting}
            id={inputId}
            aria-required={label && isRequred ? true : undefined}
            aria-invalid={isError ? true : undefined}
            aria-describedby={describedBy}
            className={cx(
              "text-black outline-none h-full w-full placeholder:text-base placeholder:font-light",
              props?.className
            )}
          />
          {right}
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
  );
};

export { FieldFormat };
