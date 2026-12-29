import { GET_PRODUCTS_BY_COMPOSITE_ID_QUERY } from "@/query/schema";
import {
  makeObservable,
  observable,
  action,
  computed,
  runInAction,
  autorun
} from "mobx";

import type { PromoItem } from "@/lib/promoQuote";
import { queryPublicGraphql } from "@/lib/publicGraphql";
import { withReadDeadline } from "@/lib/withTimeout";
import {
  calculeteAmountWithDiscount,
  cartLineDiscount,
  getAvailableQuantity,
  getLocale,
  MAX_ITEM_QUANTITY,
  promocodeEligibleAmount
} from "@/utils/helpers";
import type { LocalizationType } from "@/utils/types";
import { localStorageKeys, modalNames } from "@/utils/variables";

import { CartPricing } from "./cartPricing";
import { CartPromo } from "./cartPromo";
import type { RootStore } from "./index";

export class Cart {
  selectedProducts: any = {};
  cart: any = [];
  loading: boolean = false;
  refreshing = false;
  refreshFailed = false;
  readonly promo: CartPromo;
  readonly personal: CartPricing;
  private locale: LocalizationType | null = null;
  store: RootStore;
  private startedRefetch = 0;
  private appliedRefetch = 0;
  private persisted?: string;
  private lastRefresh: {
    at: number;
    ids: string;
    checked: Set<string>;
  } | null = null;

  constructor(store: RootStore) {
    this.store = store;
    this.promo = new CartPromo(this);
    this.personal = new CartPricing(this);
    makeObservable(this, {
      selectedProducts: observable,
      cart: observable,
      loading: observable,
      refreshing: observable,
      refreshFailed: observable,
      pricingContext: computed,
      orderItems: computed,
      promocode: computed,
      amount: computed,
      amountWithDiscount: computed,
      promocodeAmount: computed,
      totalProductsQuantity: computed,
      unavailableItems: computed,
      missingItems: computed,
      hasUnavailableItems: computed,
      refetchProductsInTheCart: action,
      addProductToCart: action,
      removeProductFromCart: action,
      incrementNumberOfProductInCart: action,
      decrementNumberOfProductInCart: action,
      setNumberOfProductInCart: action,
      setProductsToCart: action,
      clearCart: action
    });

    this.selectedProducts = this.readSelection() ?? {};
    autorun(this.setToLocalStorage);
  }

  private readSelection() {
    if (typeof window === "undefined") return;
    try {
      const value = localStorage?.getItem(localStorageKeys.cart);
      if (!value || value === this.persisted) return;
      const products = JSON.parse(value);
      if (products && typeof products === "object" && !Array.isArray(products))
        return products;
    } catch {
      return;
    }
  }

  refetchProductsInTheCart = async (
    options: { quiet?: boolean; locale?: LocalizationType } = {}
  ) => {
    const locale =
      options.locale ?? this.locale ?? this.store.localization.locale;
    const request = ++this.startedRefetch;
    const ids = this.selectedIdsKey();
    this.locale = locale;
    this.refreshing = true;
    if (!options.quiet) this.loading = true;
    try {
      const fetchProducts = async (
        language: LocalizationType,
        compositeIds: string[]
      ) => {
        const data = await withReadDeadline(
          (signal) =>
            queryPublicGraphql({
              query: GET_PRODUCTS_BY_COMPOSITE_ID_QUERY,
              variables: {
                locale: getLocale({ locale: language }),
                compositeIds
              },
              signal
            }),
          25_000,
          "Cart refresh timed out"
        );
        return data.products.data;
      };
      const selected = Object.keys(this.selectedProducts);
      let products = await fetchProducts(locale, selected);
      const found = new Set(
        products.map(({ attributes }: any) => attributes.compositeId)
      );
      const missing = selected.filter((id) => !found.has(id));
      if (missing.length && request !== this.startedRefetch) return false;
      if (missing.length && ids === this.selectedIdsKey()) {
        products = products.concat(
          await fetchProducts(locale === "uk" ? "ru" : "uk", missing)
        );
      }

      if (ids !== this.selectedIdsKey()) {
        if (request === this.startedRefetch && this.orderItems.length)
          void this.refetchProductsInTheCart({ ...options, locale });
        return false;
      }
      return runInAction(() => {
        if (request <= this.appliedRefetch || locale !== this.locale)
          return false;
        this.appliedRefetch = request;
        this.cart = products;
        if (request === this.startedRefetch) this.refreshFailed = false;
        this.lastRefresh = { at: Date.now(), ids, checked: new Set(selected) };
        return true;
      });
    } catch {
      runInAction(() => {
        if (request === this.startedRefetch) this.refreshFailed = true;
      });
      return false;
    } finally {
      runInAction(() => {
        if (request === this.startedRefetch)
          this.loading = this.refreshing = false;
      });
    }
  };

  private selectedIdsKey = () =>
    JSON.stringify(Object.keys(this.selectedProducts).sort());

  private coversSelection = () => {
    const checked = this.lastRefresh?.checked;
    return Boolean(
      checked &&
        Object.keys(this.selectedProducts).every((id) => checked.has(id))
    );
  };

  get refreshId() {
    return this.startedRefetch;
  }

  refreshedWithin = (maxAgeMs: number) =>
    !this.refreshFailed &&
    this.lastRefresh !== null &&
    Date.now() - this.lastRefresh.at < maxAgeMs &&
    this.lastRefresh.ids === this.selectedIdsKey() &&
    this.coversSelection();

  clearCart = ({ keepPromo = false, afterOrder = false } = {}) => {
    const replacement = afterOrder && this.readSelection();
    this.personal.reset();
    if (!keepPromo && (!replacement || !Object.keys(replacement).length))
      this.promo.edit("");
    this.appliedRefetch = ++this.startedRefetch;
    this.loading = this.refreshing = false;
    this.lastRefresh = null;
    this.selectedProducts = replacement || {};
    this.cart = [];
    this.refreshFailed = false;
    if (replacement && this.orderItems.length) {
      void this.refetchProductsInTheCart();
      return false;
    }
    return true;
  };

  getProductByCompositeIdFromLocalStorage = (compositeId: string) => {
    const product = this.selectedProducts[compositeId];
    return product;
  };

  setToLocalStorage = () => {
    if (typeof window === "undefined") return;
    try {
      const value = JSON.stringify(this.selectedProducts);
      localStorage?.setItem(localStorageKeys.cart, value);
      this.persisted = value;
    } catch {
      // The in-memory cart remains usable when storage is blocked.
    }
  };

  setProductsToCart = (products: any) => {
    this.cart = products;
  };

  calculeteTotalProductQuantity = () => {
    const totalQuantity = Object.values(this.selectedProducts).reduce(
      (item: number, { quantity }: any) => item + quantity,
      0
    );
    return totalQuantity;
  };

  get orderItems(): PromoItem[] {
    return Object.keys(this.selectedProducts).map((compositeId) => ({
      compositeId,
      quantity: this.selectedProducts[compositeId].quantity
    }));
  }

  get pricingContext() {
    if (this.refreshing || this.refreshFailed || !this.coversSelection())
      return null;
    return JSON.stringify([
      this.locale,
      this.orderItems,
      Array.from(this.cart, ({ attributes: a }: any) => [
        a.compositeId,
        a.odId,
        a.name,
        a.price,
        a.discount,
        a.category?.data?.attributes?.name
      ]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    ]);
  }

  get promocode() {
    return this.promo.percent;
  }

  calculeteSumProductsWithDiscount = () => {
    const personal = this.personal.quote;
    if (personal) {
      return {
        amount: (personal.goodsKop + personal.savingsKop) / 100,
        amountWithDiscount: (personal.totalKop ?? personal.goodsKop) / 100
      };
    }
    const quote = this.promo.cost;
    if (quote) {
      return {
        amount: quote.regularKop / 100,
        amountWithDiscount: quote.totalKop / 100
      };
    }
    const { amount, amountWithDiscount } = this.cart.reduce(
      (
        item: {
          amount: number;
          amountWithDiscount: number;
        },
        { attributes }: any
      ) => {
        const { price, compositeId } = attributes;
        const quantity = this.selectedProducts[compositeId]?.quantity;
        if (!quantity) return item;
        item.amountWithDiscount += Math.floor(
          calculeteAmountWithDiscount(
            price,
            cartLineDiscount(attributes, this.promocode)
          ) * quantity
        );
        item.amount += Math.floor(price * quantity);
        return item;
      },
      {
        amount: 0,
        amountWithDiscount: 0
      }
    );
    return { amount, amountWithDiscount };
  };

  addProductToCart = (product: any) => {
    const foundProduct = this.getProductByCompositeIdFromLocalStorage(
      product.attributes.compositeId
    );
    if (foundProduct === undefined) {
      this.selectedProducts = {
        [product.attributes.compositeId]: { ...product, quantity: 1 },
        ...this.selectedProducts
      };
    } else {
      this.incrementNumberOfProductInCart(product.attributes.compositeId);
    }
  };

  removeProductFromCart = (compositeId: string) => {
    const copyCart = { ...this.selectedProducts };
    delete copyCart[compositeId];
    this.lastRefresh?.checked.delete(compositeId);
    this.selectedProducts = copyCart;
    this.cart = this.cart.filter(
      (product: any) => product.attributes.compositeId !== compositeId
    );
  };

  incrementNumberOfProductInCart = (compositeId: string) => {
    const foundProduct =
      this.getProductByCompositeIdFromLocalStorage(compositeId);
    if (foundProduct !== undefined) {
      const copyCart = { ...this.selectedProducts };
      const product = copyCart[compositeId];
      product.quantity = Math.min(product.quantity + 1, MAX_ITEM_QUANTITY);
      this.selectedProducts = copyCart;
    }
  };

  openRemoveModal = (compositeId: string) => {
    runInAction(() => {
      this.store.modal.data = {
        ...this.store.modal.data,
        [modalNames.ModalDeleteProductFromCart]: {
          compositeId
        }
      };
      this.store.modal.openModal(modalNames.ModalDeleteProductFromCart);
    });
  };

  openAddedModal = (compositeId: string) => {
    runInAction(() => {
      this.store.modal.data = {
        ...this.store.modal.data,
        [modalNames.ModalProductAddToCart]: { compositeId }
      };
      this.store.modal.openModal(modalNames.ModalProductAddToCart);
    });
  };

  decrementNumberOfProductInCart = (compositeId: string) => {
    const foundProduct =
      this.getProductByCompositeIdFromLocalStorage(compositeId);
    if (foundProduct !== undefined) {
      const copyCart = { ...this.selectedProducts };
      const product = copyCart[compositeId];
      const result = product.quantity - 1;

      if (result) {
        product.quantity = result;
        this.selectedProducts = copyCart;
      } else {
        this.openRemoveModal(compositeId);
      }
    }
  };

  setNumberOfProductInCart = (compositeId: string, quantity: number) => {
    const foundProduct =
      this.getProductByCompositeIdFromLocalStorage(compositeId);
    if (foundProduct !== undefined) {
      const copyCart = { ...this.selectedProducts };
      const product = copyCart[compositeId];

      if (quantity) {
        product.quantity = quantity;
        this.selectedProducts = copyCart;
      } else {
        this.openRemoveModal(compositeId);
      }
    }
  };

  get amount() {
    const { amount } = this.calculeteSumProductsWithDiscount();
    return amount;
  }

  get promocodeAmount() {
    return promocodeEligibleAmount(this.cart, this.selectedProducts);
  }

  get amountWithDiscount() {
    const { amountWithDiscount } = this.calculeteSumProductsWithDiscount();
    return amountWithDiscount;
  }

  get missingItems() {
    if (this.refreshing || this.refreshFailed || !this.coversSelection())
      return [];
    const found = new Set(
      this.cart.map(({ attributes }: any) => attributes.compositeId)
    );
    return this.orderItems
      .filter(({ compositeId }) => !found.has(compositeId))
      .map(({ compositeId }) => ({
        compositeId,
        name:
          this.selectedProducts[compositeId]?.attributes?.name || compositeId,
        available: 0
      }));
  }

  get unavailableItems(): {
    compositeId: string;
    name: string;
    available: number;
  }[] {
    return this.cart
      .flatMap(({ attributes }: any) => {
        const { compositeId, name, numberOf } = attributes;
        const available = getAvailableQuantity(numberOf);
        const quantity = this.selectedProducts[compositeId]?.quantity || 0;
        return quantity > available ? [{ compositeId, name, available }] : [];
      })
      .concat(this.missingItems);
  }

  get hasUnavailableItems() {
    return this.unavailableItems.length > 0;
  }

  get totalProductsQuantity() {
    return this.calculeteTotalProductQuantity();
  }
}
