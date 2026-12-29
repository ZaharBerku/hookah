import { makeAutoObservable, observable, reaction, runInAction } from "mobx";

import {
  applyAccountChange,
  subscribeAccountChange
} from "@/lib/accountChanges";
import { requestAccount } from "@/lib/accountClient";
import type { CustomerQuote, QuoteInput } from "@/lib/customerQuote";
import type { DeliveryType } from "@/lib/delivery";

import type { Cart } from "./cart";

type Session = { version: string; delivery: DeliveryType | null };

export class CartPricing {
  quote: CustomerQuote | null = null;
  error: string | null = null;
  changed = false;
  private reviewPending = false;
  private session: Session | null = null;
  private preference?: {
    version: string;
    name: string;
    choice: CustomerQuote["choice"];
  };
  private controller?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private users = new Set<Session>();
  private stop?: () => void;

  private readonly cart: Cart;

  constructor(cart: Cart) {
    this.cart = cart;
    makeAutoObservable<this, "session" | "users" | "timer">(
      this,
      {
        quote: observable.ref,
        session: observable.ref,
        users: false,
        timer: false
      } as const,
      { autoBind: true }
    );
  }

  get active() {
    return this.session !== null;
  }

  get blocked() {
    return this.active && !this.quote?.canSubmit;
  }

  current(version: string, delivery: DeliveryType) {
    return this.session?.version === version &&
      this.session.delivery === delivery &&
      this.quote?.canSubmit &&
      this.quote.expiresAt > Date.now()
      ? this.quote
      : null;
  }

  private get context() {
    const { pricingContext, promo, hasUnavailableItems } = this.cart;
    if (
      !this.session ||
      !pricingContext ||
      hasUnavailableItems ||
      promo.blocked ||
      !this.cart.orderItems.length
    )
      return null;
    return JSON.stringify([this.session, pricingContext, promo.confirmation]);
  }

  connect(version: string, delivery: DeliveryType | null) {
    const session = { version, delivery };
    this.users.add(session);
    if (!this.stop) {
      const dispose = reaction(
        () => this.context,
        (context, previous) => {
          this.request(Boolean(previous && context));
        },
        { fireImmediately: true }
      );
      const clear = subscribeAccountChange(() => {
        runInAction(() => {
          this.users.clear();
          this.preference = undefined;
          this.activate();
        });
      });
      if (typeof window !== "undefined")
        window.addEventListener?.("focus", this.retry);
      this.stop = () => {
        dispose();
        clear();
        if (typeof window !== "undefined")
          window.removeEventListener?.("focus", this.retry);
      };
    }
    this.activate();
    return () =>
      runInAction(() => {
        if (this.users.delete(session)) this.activate();
      });
  }

  private activate() {
    const sessions = [...this.users];
    this.session =
      sessions.findLast((entry) => entry.delivery !== null) ??
      sessions.at(-1) ??
      null;
    if (!this.session) {
      this.stop?.();
      this.stop = undefined;
      this.cancel();
      this.changed = this.reviewPending = false;
    }
  }

  private cancel() {
    this.controller?.abort();
    clearTimeout(this.timer);
    this.quote = null;
    this.error = null;
  }

  choose(choice: CustomerQuote["choice"]) {
    if (!this.session) return;
    this.preference = {
      version: this.session.version,
      choice,
      name: this.cart.promo.name
    };
    this.changed = this.reviewPending = false;
    this.request();
  }

  reset() {
    this.preference = undefined;
    this.changed = this.reviewPending = false;
    this.cancel();
  }

  retry() {
    this.request();
  }

  review() {
    this.changed = this.reviewPending = true;
    this.cancel();
  }

  takeReviewFocus() {
    if (!this.reviewPending || !this.quote) return false;
    this.reviewPending = false;
    return true;
  }

  private request(debounce = false) {
    this.cancel();
    const { session, context } = this;
    if (!session || !context) return;
    const { name } = this.cart.promo;
    if (
      this.preference?.version !== session.version ||
      this.preference.name !== name
    )
      this.preference = undefined;
    const body: QuoteInput = {
      sessionVersion: session.version,
      lines: this.cart.orderItems,
      promocode: name || null,
      delivery: session.delivery ? { deliveryType: session.delivery } : null,
      choice: this.preference?.choice
    };
    this.controller = new AbortController();
    const { signal } = this.controller;
    const send = async () => {
      this.timer = setTimeout(
        () =>
          runInAction(() => {
            this.cancel();
            this.error = "UNAVAILABLE";
          }),
        12_000
      );
      const result = await requestAccount<CustomerQuote>("quote", {
        body,
        method: "POST",
        signal
      });
      if (signal.aborted || context !== this.context) return;
      runInAction(() => {
        clearTimeout(this.timer);
        if (!result || "error" in result || !(result.expiresAt > Date.now())) {
          this.error =
            result && "error" in result ? result.error : "UNAVAILABLE";
          if (this.error === "SESSION_CHANGED" || this.error === "SIGNED_OUT")
            applyAccountChange("refresh");
          return;
        }
        this.quote = result;
        this.changed ||= Boolean(body.choice && result.choice !== body.choice);
        this.timer = setTimeout(this.retry, result.expiresAt - Date.now());
      });
    };
    if (debounce) this.timer = setTimeout(send, 180);
    else void send();
  }
}
