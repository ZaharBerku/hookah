import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import type { CustomerLine } from "@/lib/customerQuote";

export function LineTerms({ line }: { line: CustomerLine }) {
  const m = useCheckoutReadMessages();
  const { benefitLabel: label, notice } = line;
  const text =
    notice === "ordinary"
      ? m.ordinaryLine
      : notice === "adjusted"
        ? m.adjusted
        : label === "personal" || label === "at_cost"
          ? m.personalLine
          : label === "code" || label === "promo"
            ? m.promoLine
            : label === "product"
              ? m.productLine
              : "";
  if (!text) return null;
  return (
    <p
      className={
        notice ? "text-sm text-accent-content" : "text-sm text-black/70"
      }
    >
      {text}
    </p>
  );
}
