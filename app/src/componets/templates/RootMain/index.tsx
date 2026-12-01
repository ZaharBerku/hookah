import { Main } from "@/componets/atoms/Main";
import { Wrapper } from "@/componets/atoms/Wrapper";
import { PropsWithChildren, FC } from "react";

interface RootMainProps extends PropsWithChildren {}

const RootMain: FC<RootMainProps> = ({ children }) => {
  return (
    <Main className="w-full flex-1 min-h-full">
      <Wrapper tag="div" className="py-2 md:py-15">
        {children}
      </Wrapper>
    </Main>
  );
};

export { RootMain };
