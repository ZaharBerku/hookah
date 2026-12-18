import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { CheckoutPage } from "@/componets/pages/CheckoutPage";

import { ordersPaused } from "@/lib/ordersPaused";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: true } };

export default async function Checkout(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
}) {
  const params = await props.params;
  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(params.locale, [
          { slug: "cart" },
          { slug: "checkout" }
        ])}
      />
      <CheckoutPage ordersPaused={ordersPaused()} />
    </>
  );
}
