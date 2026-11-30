import { FC } from "react";

import Card from "../Card";

const INITIAL_IMAGE_COUNT = 4;

interface ProductListProps {
  data: any;
}

const ProductList: FC<ProductListProps> = ({ data }) => {
  return (
    <ul className="grid grid-cols-auto-fill-card-mobile md:grid-cols-auto-fill-card relative before:block before:h-0.5 before:w-full before:absolute before:bottom-0 before:right-0 before:shadow-card-shadow-color before:bg-white before:shadow-4xl after:block after:w-0.5 after:shadow-card-shadow-color after:bg-white after:shadow-4xl after:top-0 after:bottom-0 after:absolute after:right-0">
      {data.map((card: any, index: number) => {
        const isInitial = index < INITIAL_IMAGE_COUNT;
        return (
          <li
            key={card.id}
            data-composite-id={card.attributes?.compositeId}
            className="flex items-center justify-center border-r-2 border-light border-b-2 p-2 md:p-4"
          >
            <Card
              card={card}
              initiallyLoaded={isInitial}
              imageLoading={isInitial ? "eager" : undefined}
            />
          </li>
        );
      })}
    </ul>
  );
};

export { ProductList };
