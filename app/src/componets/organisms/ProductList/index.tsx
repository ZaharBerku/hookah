"use client";

import { type FC, useEffect, useRef, useState } from "react";

import Card from "../Card";
import type { CardHeading } from "../Card/CardBody";

const INITIAL_IMAGE_COUNT = 2;
const AFTER_LOAD_MARGIN = "100% 0px";

const imageLoadingMode = (
  isInitial: boolean,
  isRequested: boolean,
  prioritizeImages: boolean
) => {
  if (isInitial) return prioritizeImages ? "eager" : "lazy";
  return isRequested ? "eager" : undefined;
};

interface ProductListProps {
  data: any;
  prioritizeImages?: boolean;
  followListView?: boolean;
  cardHeading?: CardHeading;
}

const ProductList: FC<ProductListProps> = ({
  data,
  prioritizeImages = true,
  followListView = true,
  cardHeading
}) => {
  const listRef = useRef<HTMLUListElement>(null);
  const [requestedImages, setRequestedImages] = useState<Set<string> | null>(
    () => new Set()
  );

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;

    if (typeof IntersectionObserver === "undefined") {
      setRequestedImages(null);
      return;
    }

    const pendingCards = new Map<Element, string>(
      data
        .slice(INITIAL_IMAGE_COUNT)
        .map((card: any, index: number) => [
          list.children[index + INITIAL_IMAGE_COUNT],
          card.id
        ])
    );
    let observer: IntersectionObserver | undefined;
    const observe = (rootMargin: string) => {
      observer?.disconnect();
      observer = new IntersectionObserver(
        (entries, self) => {
          const requestedIds: string[] = [];
          for (const { isIntersecting, target } of entries) {
            const id = pendingCards.get(target);
            if (!isIntersecting || id === undefined) continue;
            requestedIds.push(id);
            pendingCards.delete(target);
            self.unobserve(target);
          }
          if (requestedIds.length) {
            setRequestedImages(
              (current) =>
                new Set([...Array.from(current ?? []), ...requestedIds])
            );
          }
        },
        { rootMargin }
      );
      pendingCards.forEach((_, card) => observer?.observe(card));
    };
    // Before the load event only cards on screen share the first view's bandwidth.
    const observeAhead = () => observe(AFTER_LOAD_MARGIN);
    if (document.readyState === "complete") {
      observeAhead();
    } else {
      observe("0px");
      window.addEventListener("load", observeAhead, { once: true });
    }

    return () => {
      window.removeEventListener("load", observeAhead);
      observer?.disconnect();
    };
  }, [data]);

  return (
    <ul
      ref={listRef}
      data-product-list={followListView ? "" : undefined}
      className="grid grid-cols-auto-fill-card-mobile max-md:[[data-list-view=large]_&]:grid-cols-1 max-md:[[data-list-view=list]_&]:grid-cols-1 md:grid-cols-auto-fill-card relative before:block before:h-0.5 before:w-full before:absolute before:bottom-0 before:right-0 before:shadow-card-shadow-color before:bg-white before:shadow-4xl after:block after:w-0.5 after:shadow-card-shadow-color after:bg-white after:shadow-4xl after:top-0 after:bottom-0 after:absolute after:right-0"
    >
      {data.map((card: any, index: number) => {
        const isInitial = index < INITIAL_IMAGE_COUNT;
        const isRequested = requestedImages?.has(card.id) ?? false;
        return (
          <li
            key={card.id}
            data-composite-id={card.attributes?.compositeId}
            className="flex items-center justify-center border-r-2 border-light border-b-2 p-2 view-large:p-4 md:p-4"
          >
            <Card
              inProductList={followListView}
              card={card}
              heading={cardHeading}
              showImage={isInitial || isRequested || requestedImages === null}
              initiallyLoaded={isInitial}
              imageLoading={imageLoadingMode(
                isInitial,
                isRequested,
                prioritizeImages
              )}
              imageFetchPriority={
                isInitial && prioritizeImages ? "high" : undefined
              }
            />
          </li>
        );
      })}
    </ul>
  );
};

export { ProductList };
