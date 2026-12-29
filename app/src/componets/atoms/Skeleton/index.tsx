import clsx from "clsx";
import type { PropsWithChildren } from "react";

type SkeletonProps = PropsWithChildren<{
  className?: string;
  isLoaded?: boolean;
}>;

export const Skeleton = ({ children, className, isLoaded }: SkeletonProps) => (
  <div
    data-loaded={isLoaded || undefined}
    className={clsx(
      "group overflow-hidden bg-zinc-200 dark:bg-zinc-100",
      !className?.split(" ").includes("absolute") && "relative",
      "before:opacity-100 before:absolute before:inset-0 before:-translate-x-full before:animate-[shimmer_2s_infinite]",
      "before:border-t before:border-zinc-300/30 before:bg-gradient-to-r before:from-transparent before:via-zinc-300 dark:before:via-zinc-700/10 before:to-transparent",
      "after:opacity-100 after:absolute after:inset-0 after:-z-10 after:bg-zinc-200 dark:after:bg-zinc-100",
      "data-[loaded=true]:!bg-transparent data-[loaded=true]:before:opacity-0 data-[loaded=true]:before:animate-none data-[loaded=true]:after:opacity-0",
      "transition-background !duration-300 before:transition-opacity before:!duration-300",
      className
    )}
  >
    <div className="opacity-0 group-data-[loaded=true]:opacity-100 transition-opacity motion-reduce:transition-none !duration-300">
      {children}
    </div>
  </div>
);
