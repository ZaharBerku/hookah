import { OrderHistory } from "@/componets/organisms/OrderHistory";

export function OrdersPage({ accountEnabled }: { accountEnabled: boolean }) {
  return (
    <section className="w-full max-w-5xl text-base text-primary-content">
      <OrderHistory accountEnabled={accountEnabled} />
    </section>
  );
}
