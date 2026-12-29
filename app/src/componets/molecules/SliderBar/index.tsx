"use client";

import { useFormikContext } from "formik";
import { useTranslations } from "next-intl";
import Slider from "rc-slider";
import React, {
  FC,
  FocusEvent,
  KeyboardEvent,
  KeyboardEventHandler,
  ReactElement,
  TouchEvent,
  cloneElement,
  useRef,
  useState
} from "react";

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
  const moved = useRef<PriceRange | null>(null);
  // What began the change still going on: rc-slider reports a key and a drag alike.
  const began = useRef<"key" | "drag" | null>(null);
  const keying = useRef(false);
  // A slider mounted anew drops what the old one still listens for.
  const [mounted, setMounted] = useState(0);
  const priceRange = shownPriceRange(currentValue, min, max);
  const shown = isPrice ? priceRange : currentValue;
  const marks = isPrice ? typedPriceMarks(priceRange, min, max) : undefined;
  // Handles that share a price move apart freely. Otherwise one pushes the other on, with no gap
  // that would shift a typed price.
  const pushable = isPrice && priceRange[0] === priceRange[1] ? false : 1;
  // rc-slider measures a drag from its start, so the marks and the pushing it began with stay to its end.
  const [dragStart, setDragStart] = useState<{
    marks: typeof marks;
    pushable: typeof pushable;
  }>();
  const drag = dragStart ?? { marks, pushable };
  const byKey = (handle?: KeyboardEventHandler) => (event: KeyboardEvent) => {
    // rc-slider steps a key from the prices in order, and a dragged handle can stand across the other.
    if (began.current === "drag") return;
    keying.current = true;
    try {
      handle?.(event);
    } finally {
      keying.current = false;
    }
  };
  // rc-slider keeps the order of the handles while one is dragged across the other, so each is
  // labelled by the price it holds.
  const renderHandle = (
    node: ReactElement<any>,
    { index, value }: { index: number; value: number }
  ) => {
    const upper =
      value > priceRange[0] || (index === 1 && value === priceRange[1]);
    const open = isPrice && upper && value >= max;
    const label = isPrice && !open ? String(value) : formatPrice(value);
    return cloneElement(node, {
      ...(isPrice && {
        "aria-label": t(upper ? "priceTo" : "priceFrom"),
        onKeyDown: byKey(node.props.onKeyDown),
        onKeyUp: byKey(node.props.onKeyUp),
        // rc-slider follows one touch: a second drag would leave it listening after a cancelled one.
        onTouchStart: (event: TouchEvent) => {
          if (began.current !== "drag") node.props.onTouchStart?.(event);
        }
      }),
      "aria-valuetext": `${value}${open ? "+" : ""}`,
      style: {
        ...node.props.style,
        [`--before-text-${index + 1}`]: `"${label}${open ? "+" : ""}"`
      }
    });
  };
  const setPrice = (range: PriceRange) => {
    const { between, gte } = priceRangeFilter(range, min, max);
    setFieldValue(PRICE_BETWEEN, between);
    setFieldValue(PRICE_FROM, gte);
  };
  const setPriceInUrl = (range: PriceRange, scroll = true) => {
    const { between, gte } = priceRangeFilter(range, min, max);
    updateURLParamsMany(
      { [PRICE_BETWEEN]: between, [PRICE_FROM]: gte },
      scroll
    );
  };
  const handleChange = (data: number | number[]) => {
    if (!name) return;
    if (!isPrice || !Array.isArray(data)) return setFieldValue(name, data);
    moved.current = shownPriceRange(data, min, max);
    setPrice(moved.current);
  };
  const handleBeforeChange = () => {
    // Keys pressed together are one change, with the marks of the first.
    if (began.current === "key" && keying.current) return;
    began.current = keying.current ? "key" : "drag";
    setDragStart({ marks, pushable });
  };
  const finishPrice = (scroll = true) => {
    began.current = null;
    setDragStart(undefined);
    // rc-slider ends a drag with the callback from its start, so only the ref knows the last range.
    if (syncUrl && moved.current) setPriceInUrl(moved.current, scroll);
    moved.current = null;
  };
  const handleChangeComplete = (data: number | number[]) => {
    if (isPrice) return finishPrice();
    setDragStart(undefined);
    if (name && syncUrl) updateURLParams(name, data);
  };
  // rc-slider ends a change made with a key only when the key is released on a handle. A press may
  // have taken the focus, and a page that jumped to its top would move that press off what it aimed at.
  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    const left = !event.currentTarget.contains(event.relatedTarget);
    if (began.current === "key" && left) finishPrice(false);
  };
  // Nor does rc-slider end a drag whose touch is cancelled, or one a typed price comes into.
  const dropDrag = () => setMounted((count) => count + 1);
  const handleTouchCancel = () => {
    if (!isPrice || began.current !== "drag") return;
    dropDrag();
    finishPrice();
  };
  const handleTyped = (range: PriceRange, entered = false) => {
    // A change the slider never ended does not outlive a typed price.
    if (began.current === "drag") dropDrag();
    began.current = null;
    setDragStart(undefined);
    moved.current = null;
    setPrice(range);
    // A price left in its field lands when the focus goes, and that too must not move the page.
    if (syncUrl) setPriceInUrl(range, entered);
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
      onBlur={handleBlur}
      onTouchCancel={handleTouchCancel}
      className="flex pt-12 pb-1 px-2 justify-start items-center"
    >
      <Slider
        key={mounted}
        range
        ariaLabelForHandle={[t("priceFrom"), t("priceTo")]}
        handleRender={renderHandle}
        tabIndex={tabIndex}
        onChange={handleChange}
        onChangeComplete={handleChangeComplete}
        value={shown}
        disabled={disabled}
        pushable={drag.pushable}
        step={isPrice ? priceStep(min, max) : undefined}
        marks={drag.marks}
        onBeforeChange={handleBeforeChange}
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
