import { cloneElement } from "react";

export const renderProductsPage = (ProductsPage, props) => {
  const section = ProductsPage(props);
  const list = section.props.children.at(-1);
  return cloneElement(
    section,
    null,
    ...section.props.children.slice(0, -1),
    ...list.type(list.props).props.children
  );
};
