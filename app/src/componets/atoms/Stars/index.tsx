import clsx from "clsx";
import type { FC, SVGProps } from "react";

const STAR_PATH =
  "M12 2.5l2.94 5.96 6.58.96-4.76 4.64 1.12 6.55L12 17.52l-5.88 3.09 1.12-6.55L2.48 9.42l6.58-.96z";

export const formatRating = (value: number) =>
  String(Math.round(value * 10) / 10);

export const StarIcon: FC<SVGProps<SVGSVGElement> & { size?: number }> = ({
  size = 16,
  ...props
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
    {...props}
  >
    <path d={STAR_PATH} />
  </svg>
);

interface StarsProps {
  value: number;
  size?: number;
  className?: string;
}

const Stars: FC<StarsProps> = ({ value, size = 16, className }) => {
  const filled = Math.min(Math.max(value, 0), 5) * 20;
  const row = Array.from({ length: 5 }, (_, index) => (
    <StarIcon key={index} size={size} className="shrink-0" />
  ));
  return (
    <span
      aria-hidden="true"
      className={clsx("relative inline-flex shrink-0", className)}
    >
      <span className="flex text-light-dark-accent">{row}</span>
      <span
        className="absolute inset-y-0 left-0 flex overflow-hidden text-primary"
        style={{ width: `${filled}%` }}
      >
        {row}
      </span>
    </span>
  );
};

export { Stars };
