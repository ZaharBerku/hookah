import { useEffect } from "react";

import { useStores } from "@/hooks";
import { subscribeAccountChange } from "@/lib/accountChanges";
import { type Customer, requestAccount } from "@/lib/accountClient";

export function CartAccount() {
  const { cart } = useStores();
  useEffect(() => {
    let controller: AbortController | undefined;
    let disconnect: (() => void) | undefined;
    const clear = () => {
      controller?.abort();
      disconnect?.();
      disconnect = undefined;
    };
    const load = async () => {
      clear();
      controller = new AbortController();
      const { signal } = controller;
      const result = await requestAccount<Customer>("profile", { signal });
      if (
        !signal.aborted &&
        result &&
        !("error" in result) &&
        result.profile.benefit
      )
        disconnect = cart.personal.connect(result.sessionVersion, null);
    };
    const stop = subscribeAccountChange((change) => {
      if (change === "hide" || change === "logout") clear();
      else void load();
    });
    void load();
    return () => {
      stop();
      clear();
    };
  }, [cart]);
  return null;
}
