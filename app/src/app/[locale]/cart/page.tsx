import { CartPage } from "@/componets/pages/CartPage";

export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: false } };

export default function Cart() {
  return <CartPage />;
}
