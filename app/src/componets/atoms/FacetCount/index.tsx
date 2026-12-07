import clsx from "clsx";
import { FC } from "react";

interface FacetCountProps {
  count: number;
  label?: string;
  stale?: boolean;
}

const FacetCount: FC<FacetCountProps> = ({ count, label, stale }) => (
  <>
    <span
      aria-hidden="true"
      className={clsx(
        "text-sm text-black tabular-nums transition-colors animate-fade-in motion-reduce:animate-none",
        stale ? "text-opacity-25" : "text-opacity-40"
      )}
    >
      {count}
    </span>
    {label && <span className="sr-only">, {label}</span>}
  </>
);

export { FacetCount };
