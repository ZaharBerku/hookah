"use client";

import { useFormikContext } from "formik";
import { useTranslations } from "next-intl";
import Slider from "rc-slider";
import React, { FC, useRef, useState } from "react";

import { useURLParams } from "@/hooks";
import { useFilterUrlSync } from "@/hooks/useFilterUrlSync";
import {
  PRICE_BETWEEN,
  PRICE_FROM,
  priceRangeFilter,
  priceRangeValue
} from "@/utils/catalog/filters";
import {
  type PriceRange,
  priceStep,
  shownPriceRange,
  typedPriceMarks
} from "@/utils/catalog/priceRange";

import { PriceInputs } from "./PriceInputs";

type SliderBarProps = {
  min: number;
  max: number;
  value?: number[];
  classes?: any;
  tabIndex?: number;
  disabled?: boolean;
  name?: string;
};

const formatPrice = (num: number) => {
  if (num >= 1000000) {
    return (num / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
  }
  if (num >= 1000) {
    return (num / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  }
  return num.toString();
};

const SliderBar: FC<SliderBarProps> = ({
  classes = {},
  min,
  max,
  value,
  disabled,
  tabIndex,
  name
}) => {
  const t = useTranslations("A11y");
  const { updateURLParams, updateURLParamsMany } = useURLParams();
  const syncUrl = useFilterUrlSync();
  const { setFieldValue, values }: any = useFormikContext();
  const currentValue = priceRangeValue(values?.price, max) ?? value;
  const isPrice = name === PRICE_BETWEEN;
  const openTop = (price: number) => isPrice && price >= max;
  const handleLabel = (price: number) =>
    isPrice ? String(price) : formatPrice(price);
  const topLabel = (price: number) =>
    openTop(price) ? `${formatPrice(price)}+` : handleLabel(price);
  const moved = useRef<PriceRange | null>(null);
  const priceRange = shownPriceRange(currentValue, min, max);
  const shown = isPrice ? priceRange : currentValue;
  const marks = isPrice ? typedPriceMarks(priceRange, min, max) : undefined;
  // rc-slider measures a drag from its start, so the start price stays a mark until the end.
  const [dragMarks, setDragMarks] = useState<typeof marks>();
  const setPrice = (range: PriceRange) => {
    const { between, gte } = priceRangeFilter(range, min, max);
    setFieldValue(PRICE_BETWEEN, between);
    setFieldValue(PRICE_FROM, gte);
  };
  const setPriceInUrl = (range: PriceRange) => {
    const { between, gte } = priceRangeFilter(range, min, max);
    updateURLParamsMany({ [PRICE_BETWEEN]: between, [PRICE_FROM]: gte });
  };
  const handleChange = (data: number | number[]) => {
    if (!name) return;
    if (!isPrice || !Array.isArray(data)) return setFieldValue(name, data);
    moved.current = shownPriceRange(data, min, max);
    setPrice(moved.current);
  };
  const handleChangeComplete = (data: number | number[]) => {
    setDragMarks(undefined);
    if (!name || !syncUrl) return;
    if (!isPrice) return updateURLParams(name, data);
    // rc-slider ends a drag with the callback from its start, so only the ref knows the last range.
    if (moved.current) setPriceInUrl(moved.current);
    moved.current = null;
  };
  const handleTyped = (range: PriceRange) => {
    setPrice(range);
    if (syncUrl) setPriceInUrl(range);
  };

  // The slider reads its values on mousedown, so a price still being typed has to land before it.
  const finishTyping = () => {
    if (document.activeElement instanceof HTMLInputElement) {
      document.activeElement.blur();
    }
  };

  const slider = (
    <div
      onPointerDownCapture={finishTyping}
      className="flex pt-12 pb-1 px-2 justify-start items-center"
    >
      <Slider
        range
        ariaLabelForHandle={[t("priceFrom"), t("priceTo")]}
        ariaValueTextFormatterForHandle={[
          () => String(priceRange[0]),
          () => `${priceRange[1]}${openTop(priceRange[1]) ? "+" : ""}`
        ]}
        tabIndex={tabIndex}
        onChange={handleChange}
        onChangeComplete={handleChangeComplete}
        value={shown}
        disabled={disabled}
        // `true` keeps the handles a whole step apart, which pushes a typed price off its value.
        pushable={1}
        step={isPrice ? priceStep(min, max) : undefined}
        marks={dragMarks ?? marks}
        onBeforeChange={() => setDragMarks(marks)}
        min={min}
        max={max}
        defaultValue={value}
        className={"p-0"}
        railStyle={{
          backgroundColor: "#E6EAF0",
          height: "3px",
          borderRadius: "5px"
        }}
        trackStyle={{
          backgroundColor: "#243656",
          height: "3px",
          borderRadius: "0px"
        }}
        handleStyle={
          {
            ["--before-text-1"]: `"${handleLabel(shown?.at(0) ?? min)}"`,
            ["--before-text-2"]: `"${topLabel(shown?.at(1) ?? max)}"`
          } as any
        }
        dotStyle={{ border: "none", backgroundColor: "transparent" }}
      />
    </div>
  );

  if (!isPrice) return slider;
  return (
    <div className="flex flex-col gap-5">
      {slider}
      <PriceInputs
        range={priceRange}
        min={min}
        max={max}
        disabled={disabled}
        live={!syncUrl}
        onChange={handleTyped}
      />
    </div>
  );
};

export { SliderBar };
