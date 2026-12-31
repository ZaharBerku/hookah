import { Header } from "@/componets/atoms/Header";
import { Wrapper } from "@/componets/atoms/Wrapper";
import { AccountLink, OrdersLink } from "@/componets/molecules/AccountLink";
import { Banner } from "@/componets/molecules/Banner";
import { Catalog } from "@/componets/molecules/Catalog";
import { FavoritesLink } from "@/componets/molecules/FavoritesLink";
import { Logo } from "@/componets/molecules/Logo";
import { MainSearch } from "@/componets/molecules/MainSearch";
import { ShoppingCart } from "@/componets/molecules/ShoppingCart";
import { Sidebar } from "@/componets/molecules/Sidebar";
import { SwitchLanguage } from "@/componets/molecules/SwitchLanguage";
import { SnowEffect } from "@/componets/organisms/SnowEffect";
import cx from "clsx";
import type { FC } from "react";

import { accountEnabled, orderPortalEnabled } from "@/lib/strapi";
import { DESKTOP_MEDIA, MOBILE_MEDIA } from "@/utils/breakpoints";

interface RootHeaderProps {
  isCloseBanner?: boolean;
}

const RootHeader: FC<RootHeaderProps> = ({ isCloseBanner }) => {
  const account = accountEnabled();
  const orders = orderPortalEnabled();
  return (
    <Header
      data-store-header
      className="w-full bg-white sticky top-0 md:bg-black flex flex-col justify-center items-center z-50"
    >
      {!isCloseBanner && <Banner />}
      <SnowEffect />
      <div className="w-full flex justify-center items-center relative">
        <img
          src="/images/winter/tree-left.webp"
          width={80}
          height={80}
          loading="lazy"
          decoding="async"
          alt=""
          className="absolute z-5 -left-10 xl:left-0 pointer-events-none"
        />
        <Wrapper className="w-full box-border relative">
          <div
            className={cx(
              "flex items-center gap-2 border-b md:border-none py-4",
              orders
                ? "md:gap-2 lg:gap-5 xl:gap-8"
                : account
                  ? "md:gap-4 lg:gap-8"
                  : "md:gap-8"
            )}
          >
            <Logo media={DESKTOP_MEDIA} classes={{ link: "hidden md:block" }} />
            <Catalog />
            <Sidebar />
            <Logo
              type="LogoIcon"
              media={MOBILE_MEDIA}
              classes={{ link: "block md:hidden" }}
            />
            <MainSearch />
            <SwitchLanguage
              className="hidden md:block"
              textClassName="text-muted"
              activeClassName="text-primary"
            />
            <FavoritesLink />
            {orders && <OrdersLink />}
            {account && <AccountLink />}
            <ShoppingCart />
          </div>
        </Wrapper>
        <img
          src="/images/winter/tree-right.webp"
          width={80}
          height={80}
          loading="lazy"
          decoding="async"
          alt=""
          className="absolute z-5 right-0 w-14 md:w-20 pointer-events-none"
        />
      </div>
    </Header>
  );
};

export { RootHeader };
