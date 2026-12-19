"use client";

import { useFormikContext } from "formik";
import { useTranslations } from "next-intl";
import Slider from "rc-slider";
import React, { FC } from "react";

import { useURLParams } from "@/hooks";
import { useFilterUrlSync } from "@/hooks/useFilterUrlSync";
import {
  PRICE_BETWEEN,
  PRICE_FROM,
  priceRangeFilter,
  priceRangeValue
} from "@/utils/catalog/filters";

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
  const topLabel = (price: number) =>
    openTop(price) ? `${formatPrice(price)}+` : formatPrice(price);
  const handleChange = (data: number | number[]) => {
    if (!name) return;
    if (!isPrice || !Array.isArray(data)) return setFieldValue(name, data);
    const { between, gte } = priceRangeFilter(data, min, max);
    setFieldValue(PRICE_BETWEEN, between);
    setFieldValue(PRICE_FROM, gte);
  };
  const handleChangeComplete = (data: number | number[]) => {
    if (!name || !syncUrl) return;
    if (!isPrice || !Array.isArray(data)) return updateURLParams(name, data);
    const { between, gte } = priceRangeFilter(data, min, max);
    updateURLParamsMany({ [PRICE_BETWEEN]: between, [PRICE_FROM]: gte });
  };

  return (
    <div className="flex pt-12 pb-1 px-2 justify-start items-center">
      <Slider
        range
        ariaLabelForHandle={[t("priceFrom"), t("priceTo")]}
        ariaValueTextFormatterForHandle={[
          String,
          (price) => (openTop(price) ? `${price}+` : String(price))
        ]}
        tabIndex={tabIndex}
        onChange={handleChange}
        onChangeComplete={handleChangeComplete}
        value={currentValue}
        disabled={disabled}
        pushable={true}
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
            ["--before-text-1"]: `"${formatPrice(currentValue?.at(0) ?? min)}"`,
            ["--before-text-2"]: `"${topLabel(currentValue?.at(1) ?? max)}"`
          } as any
        }
        dotStyle={{ border: "none", backgroundColor: "transparent" }}
      />
    </div>
  );
};

export { SliderBar };
