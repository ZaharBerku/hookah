import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { CartPage } from "@/componets/pages/CartPage";

import { accountEnabled, orderPortalEnabled } from "@/lib/strapi";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: true } };

export default async function Cart(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
}) {
  const params = await props.params;
  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(params.locale, [{ slug: "cart" }])}
      />
      <CartPage account={accountEnabled() && orderPortalEnabled()} />
    </>
  );
}
