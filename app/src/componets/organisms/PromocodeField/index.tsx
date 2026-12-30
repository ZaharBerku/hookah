import { Button } from "@/componets/atoms/Button";
import { Field } from "@/componets/atoms/Field";
import clsx from "clsx";
import { observer } from "mobx-react-lite";
import { useTranslations } from "next-intl";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";

export const PromocodeField = observer(
  ({
    disabled = false,
    lookup = false
  }: {
    disabled?: boolean;
    lookup?: boolean;
  }) => {
    const { cart } = useStores();
    const { promo } = cart;
    const t = useTranslations("Button.Promocode");
    const tCheckout = useTranslations("CheckOut");
    const messages = useCheckoutReadMessages();
    const active = Boolean(promo.quote);
    const price = cart.personal?.quote;
    const excluded =
      promo.cost &&
      price &&
      (price.choice === "ordinary" ||
        (price.choice === "personal" &&
          (price.excludesCostCode || !price.canSubmit)));
    const stock = promo.error === "OUT_OF_STOCK";
    const error =
      promo.error === "PROMOCODE_INVALID"
        ? t("invalid")
        : promo.error === "PROMOCODE_MIN_AMOUNT"
          ? t("minAmount", { amount: String(promo.minAmount) })
          : promo.error === "INVALID_ORDER"
            ? tCheckout("invalidCart")
            : promo.error === "UNAVAILABLE"
              ? messages.promocode
              : "";
    const canCheck =
      !disabled &&
      Boolean(promo.input.trim()) &&
      !cart.refreshing &&
      !cart.refreshFailed &&
      !promo.checking &&
      !cart.hasUnavailableItems;

    return (
      <div className="ph-no-capture flex flex-col gap-2">
        <Field
          value={promo.input}
          onChange={(event) => promo.edit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (canCheck) promo.apply();
          }}
          name="promocode"
          autoComplete="off"
          maxLength={100}
          disabled={disabled}
          isError={!lookup && Boolean(error)}
          helperText={lookup ? "" : error}
          placeholder={t("placeholder")}
          classes={{
            containerInput: clsx("gap-3 pr-0 !rounded-md", {
              "!border-sour": active
            }),
            label: clsx({ "!text-sour-text": active }),
            helperText: "!static !font-normal"
          }}
          className="min-w-0"
          sideElements={{
            right: (
              <Button
                onClick={promo.apply}
                color="accent"
                disabled={!canCheck}
                type="button"
                rounded="none"
                className="!h-12 md:!h-full -mr-px md:mr-0 px-3 !text-base md:px-6 !rounded-r-md"
              >
                {t("text")}
              </Button>
            )
          }}
          label={t("label")}
          full
        />
        {promo.input && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
            <span
              role="status"
              className={active && !excluded ? "text-sour-text" : "text-black"}
            >
              {lookup
                ? null
                : excluded
                  ? messages.inactiveCode
                  : active
                    ? t("activated")
                    : stock
                      ? messages.stock
                      : promo.checking || cart.refreshing
                        ? messages.checking
                        : !error && messages.applyOrRemove}
            </span>
            <Button
              type="button"
              color="transparent"
              className="!px-0 text-accent-content underline"
              disabled={disabled}
              onClick={() => promo.edit("")}
            >
              {t("remove")}
            </Button>
          </div>
        )}
      </div>
    );
  }
);
