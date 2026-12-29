import { Skeleton } from "@/componets/atoms/Skeleton";

const MainSliderSkeleton = () => {
  return (
    <section className="flex gap-10 w-full relative">
      <div className="hidden md:block relative w-60 shrink-0">
        <Skeleton className="h-72 w-full rounded-lg" />
      </div>
      <div className="flex-1">
        <Skeleton className="aspect-[2/1] w-full rounded-lg mb-4" />
      </div>
    </section>
  );
};

export { MainSliderSkeleton };
