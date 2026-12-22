import { Suspense, cloneElement } from "react";

export const renderProductsPage = (ProductsPage, props) => {
  const section = ProductsPage(props);
  const children = section.props.children.flatMap((child) => {
    if (child.type !== Suspense) return child;
    const list = child.props.children;
    return list.type(list.props).props.children;
  });
  return cloneElement(section, null, ...children);
};
