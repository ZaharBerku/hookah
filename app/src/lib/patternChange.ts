import type { ChangeMeta } from "react-number-format";

export const resolvePatternChange = (
  value: string,
  meta: ChangeMeta
): ChangeMeta => {
  const { lastValue, from, to } = meta;
  const rebuilt =
    lastValue.slice(0, from.start) +
    value.slice(to.start, to.end) +
    lastValue.slice(from.end);
  if (rebuilt === value) return meta;

  // Autofill can move the caret before keydown, hiding part or all of the edit.
  let start = 0;
  let fromEnd = lastValue.length;
  let toEnd = value.length;
  while (start < fromEnd && lastValue[start] === value[start]) start++;
  while (
    fromEnd > start &&
    toEnd > start &&
    lastValue[fromEnd - 1] === value[toEnd - 1]
  ) {
    fromEnd--;
    toEnd--;
  }
  return {
    lastValue,
    from: { start, end: fromEnd },
    to: { start, end: toEnd }
  };
};
