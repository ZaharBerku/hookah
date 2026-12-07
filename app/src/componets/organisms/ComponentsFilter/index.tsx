import { Checkbox } from "@/componets/atoms/Checkbox";
import { SliderBar } from "@/componets/molecules/SliderBar";
import { useFormikContext } from "formik";
import { FC } from "react";

import { useURLParams } from "@/hooks";
import { useFilterUrlSync } from "@/hooks/useFilterUrlSync";
import { isOptionChecked, toggleOption } from "@/utils/catalog/filters";

const asUrlValue = (value: unknown) => (Array.isArray(value) ? value : [value]);

interface ComponentsFilterType {
  Slider: FC<any>;
  Checkbox: FC<any>;
}

export type ComponentsFilterKeys = keyof ComponentsFilterType;

const ComponentsFilter: ComponentsFilterType = {
  Slider: (props) => {
    return <SliderBar {...props} />;
  },
  Checkbox: (props) => {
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
        onChange={handleChange}
        checked={isOptionChecked(props.name, field.value, props.value)}
      />
    );
  }
};

export { ComponentsFilter };
