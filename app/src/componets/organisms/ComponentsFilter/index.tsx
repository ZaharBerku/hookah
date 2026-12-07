import { Checkbox } from "@/componets/atoms/Checkbox";
import { FacetCount } from "@/componets/atoms/FacetCount";
import { SliderBar } from "@/componets/molecules/SliderBar";
import clsx from "clsx";
import { useFormikContext } from "formik";
import { useTranslations } from "next-intl";
import { FC } from "react";

import { useURLParams } from "@/hooks";
import { useFilterUrlSync } from "@/hooks/useFilterUrlSync";
import { TOGGLE_VALUE } from "@/utils/catalog/filterFacets";
import { isOptionChecked, toggleOption } from "@/utils/catalog/filters";

const asUrlValue = (value: unknown) => (Array.isArray(value) ? value : [value]);

interface ToggleProps {
  name: string;
  label: string;
  count?: number;
  countStale?: boolean;
}

interface ComponentsFilterType {
  Slider: FC<any>;
  Checkbox: FC<any>;
  Toggle: FC<ToggleProps>;
}

export type ComponentsFilterKeys = Exclude<
  keyof ComponentsFilterType,
  "Toggle"
>;

const isSet = (value: unknown) =>
  value !== undefined && value !== null && value !== "";

const ComponentsFilter: ComponentsFilterType = {
  Slider: (props) => {
    return <SliderBar {...props} />;
  },
  Checkbox: (props) => {
    const t = useTranslations("Filter");
    const { updateURLParams } = useURLParams();
    const syncUrl = useFilterUrlSync();
    const { getFieldProps, setFieldValue } = useFormikContext();
    const field = getFieldProps(props.name);

    const handleChange = () => {
      const next = toggleOption(props.name, field.value, props.value);
      if (syncUrl) {
        updateURLParams(
          props.name,
          next === undefined ? undefined : asUrlValue(next)
        );
      }
      setFieldValue(props.name, next);
    };

    return (
      <Checkbox
        {...props}
        countLabel={
          props.count === undefined
            ? undefined
            : t("count", { count: props.count })
        }
        onChange={handleChange}
        checked={isOptionChecked(props.name, field.value, props.value)}
      />
    );
  },
  Toggle: ({ name, label, count, countStale }) => {
    const t = useTranslations("Filter");
    const { updateURLParams } = useURLParams();
    const syncUrl = useFilterUrlSync();
    const { getFieldProps, setFieldValue } = useFormikContext();
    const checked = isSet(getFieldProps(name).value);
    const disabled = !checked && !countStale && count === 0;

    const handleClick = () => {
      const next = checked ? undefined : TOGGLE_VALUE;
      if (syncUrl) {
        updateURLParams(name, next === undefined ? undefined : [next]);
      }
      setFieldValue(name, next);
    };

    return (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={handleClick}
        className="flex items-center justify-between gap-3 w-full min-h-11 text-start text-base text-black rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-primary-text focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:text-opacity-40"
      >
        <span className="flex items-center gap-2">
          {label}
          {count !== undefined && (
            <FacetCount
              count={count}
              label={t("count", { count })}
              stale={countStale}
            />
          )}
        </span>
        <span
          aria-hidden="true"
          className={clsx(
            "relative shrink-0 w-11 h-6 rounded-full transition-colors motion-reduce:transition-none",
            checked ? "bg-black" : "bg-primary-base",
            { "opacity-40": disabled }
          )}
        >
          <span
            className={clsx(
              "absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform motion-reduce:transition-none",
              { "translate-x-5": checked }
            )}
          />
        </span>
      </button>
    );
  }
};

export { ComponentsFilter };
