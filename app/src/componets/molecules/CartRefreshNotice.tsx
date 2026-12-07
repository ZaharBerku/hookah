import { Button } from "@/componets/atoms";
import { observer } from "mobx-react-lite";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";

export const CartRefreshNotice = observer(() => {
  const { cart } = useStores();
  const messages = useCheckoutReadMessages();
  return (
    <div role="status" className="flex flex-col gap-2">
      <p>{messages.cart}</p>
      {!cart.cart.length && (
        <ul>
          {Object.entries(cart.selectedProducts).map(
            ([id, item]: [string, any]) => (
              <li key={id}>
                {item.attributes?.name || id} × {item.quantity}
              </li>
            )
          )}
        </ul>
      )}
      <Button
        type="button"
        color="second"
        onClick={() => cart.refetchProductsInTheCart()}
        disabled={cart.loading}
      >
        {messages.retry}
      </Button>
    </div>
  );
});
