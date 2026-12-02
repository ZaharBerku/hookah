import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { CartPage } from "@/componets/pages/CartPage";

import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: false } };

export default async function Cart({
  params
}: {
  params: { locale: "uk" | "ru" };
}) {
  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(params.locale, [{ slug: "cart" }])}
      />
      <CartPage />
    </>
  );
}
