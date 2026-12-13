import { Gallery } from "@/componets/organisms/Gallery";
import { ProductOverview } from "@/componets/organisms/ProductOverview";
import { DocumentNode } from "@apollo/client";
import { FC, ReactNode } from "react";

import type { WeightOption } from "@/utils/catalog/tobaccoWeight";

interface ProductOverviewWithGallerySectionProps {
  data: any;
  query?: DocumentNode;
  weightOptions?: WeightOption[];
  note?: ReactNode;
}

const ProductOverviewWithGallerySection: FC<
  ProductOverviewWithGallerySectionProps
> = ({ data, query, weightOptions, note }) => {
  const { attributes, id } = data || {};
  const { previewImage, gallery } = attributes;
  const images = [previewImage?.data, ...(gallery?.data ?? [])].filter(Boolean);
  return (
    <section className="bg-white flex items-center md:items-start justify-center md:justify-start flex-wrap md:flex-nowrap gap-4">
      {Boolean(images.length) && (
        <Gallery images={images} name={attributes.name} />
      )}
      <ProductOverview
        data={attributes}
        id={id}
        query={query}
        weightOptions={weightOptions}
        note={note}
      />
    </section>
  );
};

export { ProductOverviewWithGallerySection };
