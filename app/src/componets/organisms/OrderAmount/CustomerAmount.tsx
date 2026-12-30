import { observer } from "mobx-react-lite";
import { useTranslations } from "next-intl";
import { type Ref, useId } from "react";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import type { CustomerLine, CustomerQuote } from "@/lib/customerQuote";
import { formatKop } from "@/lib/formatKop";

import { LineTerms } from "./LineTerms";

const money = (kop: number) => "₴" + formatKop(kop);

const row = (label: string, amount: string) => (
  <div className="flex items-baseline justify-between gap-2">
    <dt className="text-black/70">{label}</dt>
    <dd className="text-right font-medium">{amount}</dd>
  </div>
);

type Option = CustomerQuote["alternatives"][number];

export const CustomerAmount = observer(
  ({
    showItems,
    disabled,
    retryRef,
    compact
  }: {
    showItems?: boolean;
    disabled?: boolean;
    retryRef?: Ref<HTMLButtonElement>;
    compact?: boolean;
  }) => {
    const { cart } = useStores();
    const { personal, promo } = cart;
    const { quote } = personal;
    const m = useCheckoutReadMessages();
    const t = useTranslations("OrderAmount");
    const name = useId();
    const errorId = useId();
    if (
      cart.refreshing ||
      cart.refreshFailed ||
      cart.hasUnavailableItems ||
      promo.blocked
    )
      return null;
    if (!quote)
      return personal.error ? (
        <div className="flex flex-col items-start text-sm">
          <p id={errorId} role="alert">
            {personal.error === "OUT_OF_STOCK" ? m.cart : m.pricingError}
          </p>
          <button
            ref={retryRef}
            aria-describedby={errorId}
            type="button"
            disabled={disabled}
            className="min-h-11 font-medium underline"
            onClick={() => {
              if (personal.error === "OUT_OF_STOCK")
                void cart.refetchProductsInTheCart();
              else personal.retry();
            }}
          >
            {m.retry}
          </button>
          {personal.error !== "OUT_OF_STOCK" && (
            <button
              type="button"
              disabled={disabled}
              className="min-h-11 font-medium underline"
              onClick={() => personal.choose("ordinary")}
            >
              {m.reviewOrdinary}
            </button>
          )}
        </div>
      ) : (
        <p role="status" className="text-sm">
          {m.checkingPrice}
        </p>
      );

    const productName = (line: CustomerLine) =>
      cart.cart.find(
        ({ attributes }: any) => attributes.compositeId === line.compositeId
      )?.attributes.name || line.compositeId;
    const options = [quote, ...quote.alternatives];
    const order = ["personal", "code", "ordinary"];
    options.sort((a, b) => order.indexOf(a.choice) - order.indexOf(b.choice));
    const labels = {
      personal: m.personalPrice,
      code: m.codePrice,
      ordinary: m.ordinaryPrice
    };
    const comparison = (item: Option) => {
      const exceptions = item.lines
        .filter((line) => line.notice === "ordinary")
        .map(productName);
      return (
        <>
          {item.packingState === "unknown" && <span>{m.unknownPacking}</span>}
          {Boolean(item.packingKop) && (
            <span>
              {t("labels.goods")} {money(item.goodsKop)} ·{" "}
              {item.packingState === "estimated"
                ? m.packingEstimate
                : m.onePacking}{" "}
              {money(item.packingKop!)}
            </span>
          )}
          {!!exceptions.length && (
            <span>
              {m.exceptions} · {exceptions.join(", ")}
            </span>
          )}
        </>
      );
    };
    const codeApplied =
      promo.cost &&
      (quote.choice === "code" ||
        (quote.choice === "personal" &&
          !quote.excludesCostCode &&
          quote.canSubmit));
    return (
      <div className="ph-no-capture flex flex-col gap-4 text-sm tabular-nums">
        {personal.changed && (
          <p
            role="status"
            tabIndex={-1}
            ref={(element) => {
              if (
                !element ||
                !showItems ||
                !personal.takeReviewFocus() ||
                document.activeElement !== document.body
              )
                return;
              element.focus({ preventScroll: true });
              element.scrollIntoView({ block: "center" });
            }}
            className="text-accent-content focus-visible:outline-offset-4"
          >
            {m.compare}
          </p>
        )}
        {options.length > 1 && (
          <fieldset disabled={disabled} className="min-w-0">
            <legend className="font-bold mb-1">{m.choosePrice}</legend>
            {options.map((item) => (
              <label
                key={item.choice}
                className="flex min-h-11 cursor-pointer items-start gap-2 py-2"
              >
                <input
                  type="radio"
                  className="mt-1 size-4 shrink-0 accent-primary-text"
                  name={name}
                  value={item.choice}
                  checked={
                    !personal.needsChoice && quote.choice === item.choice
                  }
                  onChange={() => personal.choose(item.choice)}
                />
                <span className="min-w-0 flex-1 flex flex-col gap-1 break-words">
                  <span className="flex flex-wrap justify-between gap-x-2 font-medium">
                    <span>{labels[item.choice]}</span>
                    <span>
                      {item.totalKop === null
                        ? t("labels.goods") + " " + money(item.goodsKop)
                        : money(item.totalKop)}
                    </span>
                  </span>
                  {(item !== quote || personal.needsChoice) && comparison(item)}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {personal.needsChoice && (
          <p role="status" className="font-medium">
            {m.selectTerms}
          </p>
        )}
        {showItems && (
          <ul className="flex flex-col gap-3">
            {quote.lines.map((line) => (
              <li key={line.lineId}>
                <span className="font-medium">{productName(line)}</span>
                <div className="flex justify-between gap-2">
                  <span>
                    {line.quantity} × {money(line.unitKop)}
                  </span>
                  <span className="font-bold">{money(line.lineKop)}</span>
                </div>
                <LineTerms line={line} />
              </li>
            ))}
          </ul>
        )}
        <dl className="flex flex-col gap-2 border-t border-black/10 pt-3">
          {quote.savingsKop > 0 && (
            <>
              {row(
                t("labels.totalPrice"),
                money(quote.goodsKop + quote.savingsKop)
              )}
              {row(t("labels.discount"), "−" + money(quote.savingsKop))}
              {quote.personalSavingsKop > 0 &&
                row(m.personalSavings, money(quote.personalSavingsKop))}
            </>
          )}
          {codeApplied &&
            quote.regularKop !== null &&
            row(t("labels.withoutCode"), money(quote.regularKop))}
          {row(t("labels.goods"), money(quote.goodsKop))}
          {quote.packingKop !== null &&
            quote.packingKop > 0 &&
            row(
              quote.packingState === "estimated"
                ? m.packingEstimate
                : m.onePacking,
              money(quote.packingKop)
            )}
          {quote.packingKop === null && (
            <div>
              <dt className="sr-only">{t("labels.packing")}</dt>
              <dd>{m.unknownPacking}</dd>
            </div>
          )}
          {!compact &&
            row(t("labels.deliveryCost"), t("labels.deliveryByTariff"))}
        </dl>
        {codeApplied &&
          quote.choice === "personal" &&
          quote.lines.some((line) => line.benefitLabel === "code") &&
          quote.lines.some((line) => line.benefitLabel === "personal") && (
            <p>{m.appliedTogether}</p>
          )}
        {codeApplied &&
          quote.regularKop !== null &&
          quote.totalKop !== null &&
          quote.totalKop >= quote.regularKop && (
            <p role="status" className="text-accent-content">
              {quote.packingKop ? m.packingOffset : m.noReduction}
            </p>
          )}
        {(quote.packingState === "estimated" ||
          quote.packingState === "unknown") &&
          !personal.needsChoice && (
            <div className="flex flex-col gap-2">
              <p>{m.actualPacking}</p>
              <p>{m.packingApproval}</p>
              {quote.totalKop !== null &&
                options.some(
                  (item) =>
                    item.choice === "ordinary" &&
                    item.totalKop !== null &&
                    item.totalKop < quote.totalKop!
                ) && (
                  <p role="status" className="font-medium">
                    {m.preferOrdinary}
                  </p>
                )}
            </div>
          )}
        {!quote.canSubmit && (
          <p role="status" className="font-medium text-accent-content">
            {m.chooseOther}
          </p>
        )}
      </div>
    );
  }
);
