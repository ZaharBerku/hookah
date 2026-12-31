import { Button } from "@/componets/atoms";
import { observer } from "mobx-react-lite";
import { type Ref, useId } from "react";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";

export const CartRefreshNotice = observer(
  ({
    retryRef,
    disabled = false
  }: {
    retryRef?: Ref<HTMLButtonElement>;
    disabled?: boolean;
  }) => {
    const { cart } = useStores();
    const messages = useCheckoutReadMessages();
    const description = useId();
    return (
      <div role="status" className="flex flex-col gap-2">
        <p id={description}>{messages.cart}</p>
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
          ref={retryRef}
          aria-describedby={description}
          type="button"
          color="second"
          onClick={() => cart.refetchProductsInTheCart()}
          disabled={cart.loading || disabled}
        >
          {messages.retry}
        </Button>
      </div>
    );
  }
);
