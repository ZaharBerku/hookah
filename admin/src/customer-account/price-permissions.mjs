export function canChangePrice({ canPercent, canAtCost }, before, after) {
  const maximum = before === "at_cost" || after === "at_cost";
  const percentage = before === "percent" || after === "percent";
  if (maximum && !canAtCost) return false;
  if ((percentage || !maximum) && !canPercent) return false;
  return true;
}
