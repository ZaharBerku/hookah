import { FacetCount } from "@/componets/atoms/FacetCount";
import clsx from "clsx";
import { ComponentProps, FC } from "react";

interface CheckboxProps extends ComponentProps<"input"> {
  label?: string;
  count?: number;
  countLabel?: string;
  countStale?: boolean;
}

const Checkbox: FC<CheckboxProps> = ({
  label,
  count,
  countLabel,
  countStale,
  className,
  ...props
}) => {
  return (
    <div className="flex gap-2 items-center">
      <label className="cursor-pointer flex gap-2 items-center text-base text-black text-opacity-60">
        <input
          type="checkbox"
          className={clsx("sr-only peer", className)}
          {...props}
        />
        <span
          aria-hidden="true"
          className={clsx(
            "h-8 w-8 border border-light-dark-accent rounded flex justify-center items-center relative peer-focus-visible:ring-2 peer-focus-visible:ring-primary-text peer-focus-visible:ring-offset-2",
            {
              "before:block before:bg-black before:w-2.5 before:h-2.5 before:rounded-full":
                props.checked
            }
          )}
        ></span>
        {label}
        {count !== undefined && (
          <FacetCount count={count} label={countLabel} stale={countStale} />
        )}
      </label>
    </div>
  );
};

export { Checkbox };
