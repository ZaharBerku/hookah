import type { Color, Position, Roundness } from "./index.types";

const colorClasses: Record<Color, string> = {
  default:
    "text-black bg-primary border border-primary md:hover:bg-primary-hover md:hover:border-primary-hover active:bg-primary-hover active:border-primary-hover disabled:!bg-gradient-primary-disabled disabled:hover:!bg-gradient-primary-disabled disabled:text-white disabled:active:!bg-gradient-primary-disabled disabled:!border-primary-base",
  second:
    "text-black bg-white border border-primary-base md:hover:bg-black hover:border-black md:hover:text-white active:bg-primary-base active:border-primary-base",
  accent:
    "text-black bg-primary text-sm md:text-base md:hover:bg-primary-hover",
  transparent: "bg-transparent border-none"
};

const positionClasses: Record<Position, string> = {
  "top-left": "items-start justify-start",
  "top-center": "items-start justify-center",
  "top-right": "items-start justify-end",
  "center-left": "items-center justify-start",
  center: "items-center justify-center",
  "center-right": "items-center justify-end",
  "bottom-right": "items-end justify-end",
  "bottom-center": "items-end justify-center",
  "bottom-left": "items-end justify-start"
};

const borderClasses: Record<Roundness, string> = {
  start: "rounded-r-none",
  middle: "!rounded-none",
  end: "rounded-l-none",
  normal: "rounded-lg",
  rounded: "rounded-full",
  none: "rounded-none"
};

export { colorClasses, positionClasses, borderClasses };
