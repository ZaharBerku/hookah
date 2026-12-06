import { forwardRef, useEffect, useState } from "react";
import { Field, SingleSelect, SingleSelectOption } from "@strapi/design-system";
import { useFetchClient } from "@strapi/strapi/admin";

export default forwardRef(function CompanionKindInput(
  { label, labelAction, hint, error, required, name, value, onChange, disabled },
  ref
) {
  const { get } = useFetchClient();
  const [options, setOptions] = useState([]);
  useEffect(() => {
    let active = true;
    get("/companions/kinds").then(
      ({ data }) => active && setOptions(data.data),
      () => active && setOptions([])
    );
    return () => {
      active = false;
    };
  }, [get]);
  const known = options.some((option) => option.value === value);
  return (
    <Field.Root name={name} hint={hint} error={error} required={required}>
      <Field.Label action={labelAction}>{label}</Field.Label>
      <SingleSelect
        ref={ref}
        value={value ?? undefined}
        onChange={(next) => onChange(name, next)}
        disabled={disabled}
        placeholder="—"
      >
        {!known && value && <SingleSelectOption value={value}>{value}</SingleSelectOption>}
        {options.map((option) => (
          <SingleSelectOption key={option.value} value={option.value}>
            {option.label}
          </SingleSelectOption>
        ))}
      </SingleSelect>
      <Field.Hint />
      <Field.Error />
    </Field.Root>
  );
});
