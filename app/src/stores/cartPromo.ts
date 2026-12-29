import { deleteCookie, getCookie, setCookie } from "cookies-next";
import {
  makeAutoObservable,
  observable,
  reaction,
  runInAction,
  when
} from "mobx";

import type { PromoQuote } from "@/lib/promoQuote";
import { cookiesKeys } from "@/utils/variables";

import type { Cart } from "./cart";

type PromoError =
  | "PROMOCODE_INVALID"
  | "PROMOCODE_MIN_AMOUNT"
  | "OUT_OF_STOCK"
  | "INVALID_ORDER"
  | "UNAVAILABLE";

const savedCode = () => {
  try {
    return getCookie(cookiesKeys.promocode) || "";
  } catch {
    return "";
  }
};

export class CartPromo {
  input = "";
  name = "";
  quote: PromoQuote | null = null;
  error: PromoError | null = null;
  minAmount = 0;
  checking = false;
  changed = false;
  private cookie = "";
  private revision = 0;
  private stockIssue = "";
  private active: AbortController | null = null;
  private disconnect: (() => void) | null = null;
  private users = 0;
  private readonly cart: Cart;

  constructor(cart: Cart) {
    this.cart = cart;
    makeAutoObservable(this, { quote: observable.ref }, { autoBind: true });
  }

  get confirmation() {
    return JSON.stringify([this.revision, this.input, this.quote]);
  }

  async waitForCheck() {
    const check = this.active;
    if (!check || !this.checking) return !this.blocked;
    try {
      await when(() => !this.checking || this.active !== check, {
        timeout: 7000
      });
      return !check.signal.aborted && !this.blocked;
    } catch {
      if (!check.signal.aborted) {
        runInAction(() => {
          this.cancel();
          this.error = "UNAVAILABLE";
        });
      }
      return false;
    }
  }

  get blocked() {
    return Boolean(this.input && !this.quote);
  }

  get cost() {
    return this.quote?.mode === "cost" ? this.quote : null;
  }

  get percent() {
    return this.quote?.mode === "percent" ? this.quote.promocode : null;
  }

  connect() {
    if (!this.users++) {
      this.syncCookie();
      window.addEventListener?.("focus", this.syncCookie);
      this.disconnect = reaction(
        () => [this.name, this.revision, this.cart.pricingContext],
        () => this.check(),
        { fireImmediately: true }
      );
    }
    return () =>
      runInAction(() => {
        if (--this.users) return;
        this.disconnect?.();
        window.removeEventListener?.("focus", this.syncCookie);
        this.cancel();
      });
  }

  syncCookie() {
    const current = savedCode();
    if (this.cookie === current) return false;
    this.cookie = current;
    this.cancel();
    this.name = current;
    this.input = current || this.input;
    this.error = null;
    this.changed = false;
    this.stockIssue = "";
    this.revision++;
    return true;
  }

  edit(value: string) {
    this.cancel();
    this.revision++;
    this.input = value;
    this.name = "";
    this.error = null;
    this.changed = false;
    this.stockIssue = "";
    this.remember("");
  }

  apply() {
    const name = this.input.trim();
    if (!name) return;
    this.name = this.input = name;
    this.stockIssue = "";
    this.error = null;
    this.revision++;
  }

  invalidate() {
    this.edit(this.input);
    this.error = "PROMOCODE_INVALID";
  }

  refreshChanged() {
    this.changed = true;
    this.revision++;
  }

  acknowledge() {
    this.changed = false;
  }

  private remember(value: string) {
    try {
      if (value) setCookie(cookiesKeys.promocode, value, { maxAge: 3600 });
      else if (this.cookie || savedCode()) deleteCookie(cookiesKeys.promocode);
    } catch {
      // Cookies can be disabled. The current page still requires a checked code.
    }
    this.cookie = savedCode();
  }

  private cancel() {
    this.active?.abort();
    this.active = null;
    this.checking = false;
    this.quote = null;
  }

  private async check() {
    this.cancel();
    if (!this.name || this.cart.refreshing || this.cart.refreshFailed) return;
    const items = this.cart.orderItems;
    if (!items.length) return;
    const itemKey = JSON.stringify(items);
    if (this.stockIssue === itemKey || this.cart.hasUnavailableItems) {
      this.error = "OUT_OF_STOCK";
      return;
    }
    this.stockIssue = "";
    this.error = null;
    this.checking = true;
    const check = new AbortController();
    this.active = check;
    const request = { name: this.name, items };
    try {
      const response = await fetch("/api/promocode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        cache: "no-store",
        signal: check.signal
      });
      const [result, validator] = await Promise.all([
        response.json(),
        response.ok ? import("@/lib/promoQuote") : null
      ]);
      if (check.signal.aborted || this.syncCookie()) return;
      runInAction(() => {
        this.checking = false;
        const quote = validator?.readPromoQuote(result, request);
        if (quote) {
          this.quote = quote;
          this.remember(request.name);
        } else if (result?.error === "OUT_OF_STOCK") {
          this.error = "OUT_OF_STOCK";
          this.stockIssue = itemKey;
          this.remember(request.name);
          void this.cart.refetchProductsInTheCart({ quiet: true });
        } else if (
          result?.error === "PROMOCODE_INVALID" ||
          result?.error === "PROMOCODE_MIN_AMOUNT"
        ) {
          this.remember("");
          this.error = result.error;
          this.minAmount = result.minAmount;
        } else {
          this.error =
            result?.error === "INVALID_ORDER" ? "INVALID_ORDER" : "UNAVAILABLE";
        }
      });
    } catch {
      if (check.signal.aborted || this.syncCookie()) return;
      runInAction(() => {
        this.checking = false;
        this.error = "UNAVAILABLE";
      });
    }
  }
}
