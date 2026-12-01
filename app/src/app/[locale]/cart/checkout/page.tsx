import { CheckoutPage } from "@/componets/pages/CheckoutPage";

import { ordersPaused } from "@/lib/ordersPaused";

export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: false } };

export default function Checkout() {
  return <CheckoutPage ordersPaused={ordersPaused()} />;
}
