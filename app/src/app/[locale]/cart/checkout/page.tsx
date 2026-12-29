import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { CheckoutPage } from "@/componets/pages/CheckoutPage";
import { getMessages, getTranslations } from "next-intl/server";
import { cookies } from "next/headers";

import { sessionDigest } from "@/lib/accountSession";
import {
  ACCOUNT_MESSAGE_PATHS,
  ORDER_MESSAGE_PATHS,
  pickClientMessages
} from "@/lib/clientMessages";
import { ordersPaused } from "@/lib/ordersPaused";
import { accountEnabled, orderPortalRequested } from "@/lib/strapi";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: true } };

export default async function Checkout(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
}) {
  const params = await props.params;
  const review = await getTranslations({
    locale: params.locale,
    namespace: "CheckoutReview"
  });
  const account = accountEnabled()
    ? {
        authenticated: Boolean(sessionDigest({ cookies: await cookies() })),
        messages: pickClientMessages(
          await getMessages({ locale: params.locale }),
          ACCOUNT_MESSAGE_PATHS
        )
      }
    : undefined;
  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(params.locale, [
          { slug: "cart" },
          { slug: "checkout" }
        ])}
      />
      <CheckoutPage
        notices={{
          invalidContact: review("invalidContact"),
          rateLimited: review("rateLimited"),
          cookiesRequired: review("cookiesRequired"),
          portalUnavailable: review("portalUnavailable"),
          reviewSession: review("reviewSession"),
          reviewAccess: review("reviewAccess"),
          reviewUnused: review("reviewUnused"),
          startNew: review("startNew"),
          continueGuest: review("continueGuest")
        }}
        portal={orderPortalRequested()}
        orderMessages={
          !account && orderPortalRequested()
            ? pickClientMessages(
                await getMessages({ locale: params.locale }),
                ORDER_MESSAGE_PATHS
              )
            : undefined
        }
        ordersPaused={ordersPaused()}
        account={account}
      />
    </>
  );
}
