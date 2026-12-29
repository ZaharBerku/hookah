export const formatKop = (amount: number) =>
  amount % 100 === 0
    ? String(amount / 100)
    : (amount / 100).toFixed(2).replace(".", ",");
