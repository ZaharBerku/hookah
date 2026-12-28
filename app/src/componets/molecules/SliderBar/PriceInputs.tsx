"use client";

import { useTranslations } from "next-intl";
import { type FC, type FocusEvent, type KeyboardEvent, useState } from "react";

import {
  type PriceRange,
  type PriceText,
  parsePriceText,
  priceDigits,
  priceText
} from "@/utils/catalog/priceRange";

interface PriceInputsProps {
  range: PriceRange;
  min: number;
  max: number;
  disabled?: boolean;
  /** The sheet follows every digit; the sidebar waits until the typing is over. */
  live: boolean;
  onChange: (range: PriceRange) => void;
}

const FIELDS = ["from", "to"] as const;

const sameRange = (a: PriceRange, b: PriceRange) =>
  a[0] === b[0] && a[1] === b[1];

const PriceInputs: FC<PriceInputsProps> = ({
  range,
  min,
  max,
  disabled,
  live,
  onChange
}) => {
  const t = useTranslations("Filter.price");
  const [draft, setDraft] = useState<PriceText | null>(null);
  const typed = draft && parsePriceText(draft, min, max);
  // In the sheet a draft that no longer matches was overtaken by the slider or a reset.
  const text =
    draft && typed && (!live || sameRange(typed, range))
      ? draft
      : priceText(range, min, max);

  const commit = () => {
    if (!live && typed && !sameRange(typed, range)) onChange(typed);
    setDraft(null);
  };

  const handleType = (field: keyof PriceText, raw: string) => {
    const next = { ...text, [field]: priceDigits(raw) };
    setDraft(next);
    if (live) onChange(parsePriceText(next, min, max));
  };

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) commit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (live || event.key !== "Enter") return;
    event.preventDefault();
    commit();
  };

  return (
    <div className="grid grid-cols-2 gap-3 px-0.5 pb-1" onBlur={handleBlur}>
      {FIELDS.map((field) => (
        <label key={field} className="flex min-w-0 flex-col gap-1 text-sm">
          {t(field)}
          <input
            type="text"
            inputMode="numeric"
            enterKeyHint="done"
            autoComplete="off"
            disabled={disabled}
            value={text[field]}
            placeholder={field === "from" ? String(min) : `${max}+`}
            onChange={(event) => handleType(field, event.target.value)}
            onFocus={(event) => event.target.select()}
            onKeyDown={handleKeyDown}
            className="h-11 w-full min-w-0 rounded-xl border border-black border-opacity-20 bg-white px-3 text-base text-black outline-none transition-colors placeholder:text-black placeholder:text-opacity-60 hover:border-opacity-40 focus-visible:border-primary-text focus-visible:ring-1 focus-visible:ring-primary-text"
          />
        </label>
      ))}
    </div>
  );
};

export { PriceInputs };
