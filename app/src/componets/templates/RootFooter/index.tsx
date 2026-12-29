import { Button } from "@/componets/atoms/Button";
import { Footer } from "@/componets/atoms/Footer";
import { Icon } from "@/componets/atoms/Icon";
import { List } from "@/componets/atoms/List";
import { Wrapper } from "@/componets/atoms/Wrapper";
import { Logo } from "@/componets/molecules/Logo";
import { SocialButton } from "@/componets/molecules/SocialButton";
import { getTranslations } from "next-intl/server";
import { FC } from "react";

import { listArticleSitemapSafe } from "@/lib/articles";
import { getLocale } from "@/utils/helpers";
import { Link } from "@/utils/navigation";
import { STORE_EMAIL } from "@/utils/seo/openGraph";
import { NavListType } from "@/utils/types";

interface RootFooterProps {
  params: {
    locale: "uk" | "ru";
  };
}

const RootFooter: FC<RootFooterProps> = async ({ params }) => {
  const locale = getLocale(params);
  const [t, tA11y, articles] = await Promise.all([
    getTranslations({ locale, namespace: "Nav" }),
    getTranslations({ locale, namespace: "A11y" }),
    listArticleSitemapSafe(locale)
  ]);
  const infoLinks: NavListType[] = [
    ...t.raw("footerInfo.links"),
    ...(articles.length ? [t.raw("footerInfo.blog")] : [])
  ];
  return (
    <Footer className="w-full bg-black mt-16">
      <Wrapper className="py-6 md:py-10 grid grid-cols-2 md:grid-cols-[auto_1fr_auto] gap-6 md:gap-10">
        <div className="col-span-2 md:col-span-1 flex flex-col gap-4">
          <Logo />
          <Button
            color="transparent"
            as={"link"}
            className="text-white text-sm font-normal !h-4 hover:text-primary-hover"
            href={"tel:+38 (063) 616-5809"}
          >
            +38 (063) 616-5809
          </Button>
          <a
            className="w-fit text-white text-sm font-normal hover:text-primary-hover"
            href={`mailto:${STORE_EMAIL}`}
          >
            {STORE_EMAIL}
          </a>
          <div className="flex gap-3 mt-4">
            <SocialButton
              label={tA11y("instagram")}
              href={
                "https://www.instagram.com/hookahstore.ua/?igsh=MW5yNTFjM29hang4dw%3D%3D"
              }
              icon={
                <Icon
                  type="InstagramIcon"
                  className="w-4 h-4 fill-black group-hover:fill-white"
                />
              }
            />
          </div>
        </div>
        <div>
          <h2 className="font-bold text-lg text-white">
            {t("footerCatalog.title")}
          </h2>
          <List className="flex flex-col lg:flex-row lg:flex-wrap lg:gap-3 items-start">
            {t.raw("menu").map((item: NavListType, index: number) => (
              <List.Item key={index}>
                <Button
                  color="transparent"
                  className="text-white text-base text-left hover:text-primary-hover"
                  positionText="center-left"
                  href={item.link}
                  as={"link"}
                >
                  {item.name}
                </Button>
              </List.Item>
            ))}
          </List>
        </div>
        <div>
          <h2 className="font-bold text-lg text-white">
            {t("footerInfo.title")}
          </h2>
          <List className="flex flex-col items-start">
            {infoLinks.map((item) => (
              <List.Item key={item.link}>
                <Link
                  className="flex w-fit cursor-pointer items-center justify-start h-11 md:h-12 bg-transparent rounded-lg font-normal md:leading-4.5 text-white text-base text-left hover:text-primary-hover"
                  href={item.link}
                >
                  {item.name}
                </Link>
              </List.Item>
            ))}
          </List>
        </div>
      </Wrapper>
    </Footer>
  );
};

export { RootFooter };
