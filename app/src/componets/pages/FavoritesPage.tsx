"use client";

import { Button, Typography } from "@/componets/atoms";
import { Cards, ProductSection } from "@/componets/organisms";
import { GET_PRODUCTS_BY_OD_ID_QUERY } from "@/query/schema";
import { observer } from "mobx-react-lite";
import { useLocale } from "next-intl";
import { FC, useEffect, useRef, useState } from "react";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import { latestFavorites } from "@/lib/likes";
import { queryPublicGraphql } from "@/lib/publicGraphql";
import { getLocale } from "@/utils/helpers";
import { Link } from "@/utils/navigation";

interface FavoritesPageProps {
  title: string;
  emptyMessage: string;
  errorMessage: string;
  catalogLabel: string;
}

const odIdOf = (product: any) => Number(product?.attributes?.odId);

const FavoritesPage: FC<FavoritesPageProps> = observer(
  ({ title, emptyMessage, errorMessage, catalogLabel }) => {
    const { favorites } = useStores();
    const locale = useLocale();
    const messages = useCheckoutReadMessages();
    const [products, setProducts] = useState<Map<number, any> | null>(null);
    const [failed, setFailed] = useState(false);
    const [loading, setLoading] = useState(false);
    const request = useRef(0);

    const ids = latestFavorites(favorites.ids);
    const missing = ids.filter((id) => !products?.has(id));
    const missingKey = missing.join();

    const load = async () => {
      if (!missing.length) {
        setProducts((current) => current ?? new Map());
        return;
      }
      const current = ++request.current;
      setLoading(true);
      try {
        const data = await queryPublicGraphql({
          query: GET_PRODUCTS_BY_OD_ID_QUERY,
          variables: {
            locale: getLocale({ locale } as { locale: "uk" | "ru" }),
            odIds: missing,
            limit: missing.length
          }
        });
        if (current !== request.current) return;
        const found = new Map<number, any>(
          data.products.data.map((product: any) => [odIdOf(product), product])
        );
        setFailed(false);
        setProducts((loaded) => {
          const next = new Map(loaded ?? undefined);
          found.forEach((product, id) => next.set(id, product));
          return next;
        });
        favorites.forget(missing.filter((id) => !found.has(id)));
      } catch {
        if (current === request.current) setFailed(true);
      } finally {
        if (current === request.current) setLoading(false);
      }
    };

    useEffect(() => {
      favorites.sync();
    }, [favorites]);

    useEffect(() => {
      load();
    }, [missingKey, locale]);

    const shown = ids.flatMap((id) => products?.get(id) ?? []);

    return (
      <section className="relative flex flex-col gap-4 w-full">
        <Typography
          className="text-xl text-black font-bold"
          tag="h1"
          text={title}
        />
        {failed && (
          <div role="status">
            <p>{errorMessage}</p>
            <Button
              type="button"
              color="second"
              onClick={load}
              disabled={loading}
            >
              {messages.retry}
            </Button>
          </div>
        )}
        {shown.length ? (
          <ProductSection data={shown} />
        ) : products === null || loading ? (
          !failed && <Cards />
        ) : (
          !failed && (
            <div className="flex flex-col items-start gap-4 py-6">
              <p>{emptyMessage}</p>
              <Link href="/" className="font-bold underline">
                {catalogLabel}
              </Link>
            </div>
          )
        )}
      </section>
    );
  }
);

export { FavoritesPage };
