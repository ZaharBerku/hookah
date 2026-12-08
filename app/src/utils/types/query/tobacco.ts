import type { TFormatsObject } from "../shared.types";
import { TobaccoProduct, ProductAttributes } from "./fragments";

export type GetAllTobaccoProductsResponse = {
  products: {
    data: ProductAttributes[];
  };
};

export type GetAllTobaccoProductIdsResponse = {
  products: {
    data: {
      id: string;
      attributes: {
        odId: string;
        name: string;
      };
    }[];
  };
};

export type GetProductByCompositeIdResponse = {
  products: {
    data: (ProductAttributes & {
      attributes: {
        descriptions: string;
        details: string;
        gallery: {
          data: {
            attributes: {
              url: string;
              previewUrl: string;
              alternativeText: string;
              formats?: TFormatsObject | null;
              width?: number | null;
              height?: number | null;
              size?: number | null;
              mime?: string | null;
              name?: string | null;
            };
          };
        };
        product: TobaccoProduct;
      };
    })[];
  };
};

export type GetProductByIdResponse = {
  product: {
    data: ProductAttributes & {
      attributes: {
        descriptions: string;
        details: string;
        gallery: {
          data: {
            attributes: {
              url: string;
              previewUrl: string;
              alternativeText: string;
              formats?: TFormatsObject | null;
              width?: number | null;
              height?: number | null;
              size?: number | null;
              mime?: string | null;
              name?: string | null;
            };
          };
        };
        product: TobaccoProduct;
      };
    };
  };
};
