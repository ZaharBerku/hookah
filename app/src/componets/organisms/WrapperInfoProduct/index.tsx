import { SectionName } from "@/componets/molecules/SectionName";
import clsx from "clsx";
import { FC, PropsWithChildren, ReactNode } from "react";

interface WrapperInfoProductProps extends PropsWithChildren {
  label: string;
  id?: string;
  aside?: ReactNode;
}

const WrapperInfoProduct: FC<WrapperInfoProductProps> = ({
  label,
  id,
  aside,
  children
}) => {
  return (
    <section
      id={id}
      className={clsx(
        "flex flex-col gap-9 py-2 md:py-10 w-full select-none",
        id && "scroll-mt-[5.5rem]"
      )}
    >
      {aside ? (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <SectionName content={label} />
          {aside}
        </div>
      ) : (
        <SectionName content={label} />
      )}
      {children}
    </section>
  );
};

export { WrapperInfoProduct };
