import { useLocale } from "next-intl";

import messages from "./messages.json";

export default function Card() {
  const copy = useLocale() === "ru" ? messages.ru : messages.uk;
  return (
    <span
      className="flex flex-col gap-1 rounded-md p-3 text-left text-sm"
      style={{
        background:
          "radial-gradient(ellipse at top right, #482912, transparent 65%), #141416",
        color: "#fafafa"
      }}
    >
      <span
        className="flex flex-wrap justify-between gap-2 text-xs"
        style={{ color: "#ffac5e" }}
      >
        <span>{copy.article}</span>
        <span>
          {copy.price} —{" "}
          <strong style={{ fontVariantNumeric: "tabular-nums" }}>
            00:00.00
          </strong>
        </span>
      </span>
      <strong className="text-base">{copy.title}</strong>
      <span style={{ color: "#d3d3da" }}>{copy.parts}</span>
      <span className="mt-1 flex items-center justify-between rounded-md bg-primary px-3 py-2 font-bold text-black">
        {copy.action}
        <span aria-hidden="true">→</span>
      </span>
    </span>
  );
}
