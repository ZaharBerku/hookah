import { micromark } from "micromark";

export const markdownToHtml = (markdown?: string | null) =>
  markdown ? micromark(markdown) : "";

export const withDescriptionHtml = <
  Product extends { attributes?: Record<string, any> } | undefined
>(
  product: Product
): Product =>
  product?.attributes
    ? {
        ...product,
        attributes: {
          ...product.attributes,
          descriptionMarkdown: null,
          descriptionHtml: markdownToHtml(
            product.attributes.descriptionMarkdown
          )
        }
      }
    : product;
