"use client";

import { Button, Icon } from "@/componets/atoms";
import { WrapperActionsProduct } from "@/hoc";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import { FC, MouseEvent, useState } from "react";

import type { CardHeading } from "../Card/CardBody";
import { ProductList } from "../ProductList";

/** `search` is the address to build the link from when it is not the rendered one. */
type PageHref = (page: number, search?: string) => string;

interface ProductSectionProps {
  data: any;
  fetchPaginationProduct?: () => Promise<void>;
  paginationData?: any;
  pageHref?: PageHref;
  currentPage?: number;
  cardHeading?: CardHeading;
}

interface ButtonMoreProps {
  fetchPaginationProduct: () => Promise<void>;
  href?: string;
}

const ButtonMore: FC<ButtonMoreProps> = ({ fetchPaginationProduct, href }) => {
  const [isLoadingPaginationProducts, setIsLoadingPaginationProducts] =
    useState(false);
  const t = useTranslations();
  const handleClickMore = async () => {
    setIsLoadingPaginationProducts(true);
    try {
      await fetchPaginationProduct();
    } finally {
      setIsLoadingPaginationProducts(false);
    }
  };

  if (isLoadingPaginationProducts) {
    return (
      <div className="flex justify-center items-center py-4">
        <Icon type="SpinnerIcon" className="w-20 h-20 animate-spin" />
      </div>
    );
  }

  if (href) {
    return (
      <Button
        as="a"
        href={href}
        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          handleClickMore();
        }}
        className="md:max-w-49 w-full !h-14"
        color="second"
      >
        {t("Button.More.text")}
      </Button>
    );
  }

  return (
    <Button
      onClick={handleClickMore}
      className="md:max-w-49 w-full !h-14"
      color="second"
      type="button"
    >
      {t("Button.More.text")}
    </Button>
  );
};

const PAGE_WINDOW = 2;

const pageNumbers = (current: number, count: number) => {
  const pages: (number | null)[] = [];
  for (let page = 1; page <= count; page++) {
    const nearCurrent = Math.abs(page - current) <= PAGE_WINDOW;
    if (page === 1 || page === count || nearCurrent) pages.push(page);
    else if (pages.at(-1) !== null) pages.push(null);
  }
  return pages;
};

interface PaginationLinksProps {
  current: number;
  count: number;
  pageHref: PageHref;
}

const PaginationLinks: FC<PaginationLinksProps> = ({
  current,
  count,
  pageHref
}) => {
  const t = useTranslations();
  // The address bar may be ahead of the last render: a price left in its field lands under the press
  // on a link.
  const follow = (page: number) => (event: MouseEvent<HTMLAnchorElement>) => {
    event.currentTarget.href = pageHref(page, window.location.search);
  };
  return (
    <nav aria-label={t("Pagination.label")}>
      <ul className="flex flex-wrap justify-center items-center gap-2">
        {pageNumbers(current, count).map((page, index) =>
          page === null ? (
            <li key={`gap-${index}`} aria-hidden="true" className="px-1">
              …
            </li>
          ) : (
            <li key={page}>
              <a
                href={pageHref(page)}
                onClick={follow(page)}
                onAuxClick={follow(page)}
                aria-current={page === current ? "page" : undefined}
                className={clsx(
                  "flex items-center justify-center min-w-11 h-11 px-2 rounded-lg border text-sm select-none",
                  page === current
                    ? "bg-black border-black text-white"
                    : "bg-white border-primary-base text-black md:hover:bg-black md:hover:border-black md:hover:text-white"
                )}
              >
                {page}
              </a>
            </li>
          )
        )}
      </ul>
    </nav>
  );
};

const ProductSection: FC<ProductSectionProps> = ({
  data,
  fetchPaginationProduct,
  paginationData,
  pageHref,
  currentPage,
  cardHeading = "h2"
}) => {
  const t = useTranslations();
  // A changed filter takes the page out of the address at once, and the list shown is still the old one.
  const [shown, setShown] = useState({ data, page: currentPage });
  if (shown.data !== data) setShown({ data, page: currentPage });
  const shownPage = shown.data === data ? shown.page : currentPage;
  if (!data?.length) {
    return (
      <div className="py-14 flex justify-center items-center w-full">
        <span className="text-center">{t("Product.isNotHave")}</span>
      </div>
    );
  }
  return (
    <div className="flex flex-col justify-start items-center w-full gap-8 md:gap-14 relative">
      {Boolean(data?.length) && (
        <WrapperActionsProduct>
          <ProductList data={data} cardHeading={cardHeading} />
        </WrapperActionsProduct>
      )}
      {paginationData?.page !== paginationData?.pageCount &&
        fetchPaginationProduct && (
          <ButtonMore
            fetchPaginationProduct={fetchPaginationProduct}
            href={pageHref?.(paginationData.page + 1)}
          />
        )}
      {pageHref && paginationData?.pageCount > 1 && (
        <PaginationLinks
          current={shownPage ?? paginationData.page}
          count={paginationData.pageCount}
          pageHref={pageHref}
        />
      )}
    </div>
  );
};

export { ProductSection };
