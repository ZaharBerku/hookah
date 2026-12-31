"use strict";

const { AccountError } = require("../customer-account/types");
const { kop } = require("./settlement");

const invalid = () => { throw new AccountError(400, "INVALID_PACKING"); };
const only = (object, keys) => object && typeof object === "object" && !Array.isArray(object) &&
  Object.keys(object).every((key) => keys.includes(key));

function normalizeParcels(lines, parcels) {
  if (!Array.isArray(parcels) || !parcels.length || parcels.length > 99) invalid();
  const ids = new Set();
  const remaining = new Map(lines.map(({ lineId, quantity }) => [lineId, quantity]));
  const result = parcels.map((parcel) => {
    if (!only(parcel, ["parcelId", "allocations", "costKop", "paidBy"])) invalid();
    const { parcelId, costKop, paidBy } = parcel;
    if (typeof parcelId !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(parcelId) || ids.has(parcelId) ||
        !kop(costKop) || !["store", "carrier"].includes(paidBy) ||
        !Array.isArray(parcel.allocations) || !parcel.allocations.length || parcel.allocations.length > lines.length) invalid();
    ids.add(parcelId);
    const assigned = new Set();
    const allocations = parcel.allocations.map((item) => {
      if (!only(item, ["lineId", "quantity"])) invalid();
      const { lineId, quantity } = item;
      if (!remaining.has(lineId) || assigned.has(lineId) || !kop(quantity) || !quantity || quantity > remaining.get(lineId)) invalid();
      assigned.add(lineId);
      remaining.set(lineId, remaining.get(lineId) - quantity);
      return { lineId, quantity };
    }).sort((a, b) => a.lineId - b.lineId);
    return { parcelId, allocations, costKop, paidBy };
  });
  if ([...remaining.values()].some((quantity) => quantity !== 0)) invalid();
  if (!kop(result.reduce((total, parcel) => total + expense(parcel), 0))) invalid();
  return result;
}

const atCost = (line) => line.benefitLabel === "at_cost";
const expense = (parcel) => parcel.paidBy === "store" ? parcel.costKop : 0;
const measuredExpense = ({ parcels, previousPackingCostKop }, cancelled = false) =>
  parcels?.reduce((sum, parcel) => sum + expense(parcel), 0) ?? (cancelled ? previousPackingCostKop : undefined);

function calculatePacking(lines, parcels, estimate) {
  const goodsKop = lines.reduce((total, line) => total + line.lineKop, 0);
  const charged = new Set(lines.filter(atCost).map(({ lineId }) => lineId));
  const totals = (packingState, packingKop) => {
    const totalKop = packingKop === null ? null : goodsKop + packingKop;
    if (totalKop !== null && !kop(totalKop)) invalid();
    return { packingState, packingKop, totalKop };
  };
  if (!charged.size) return totals("none", 0);
  if (parcels === undefined) return kop(estimate) && estimate > 0 ? totals("estimated", estimate) : totals("unknown", null);
  const normalized = normalizeParcels(lines, parcels);
  return totals("final", parcelCharges(lines, normalized).reduce((total, part) => total + part.packingKop, 0));
}

function parcelCharges(lines, parcels) {
  const charged = new Set(lines.filter(atCost).map(({ lineId }) => lineId));
  return parcels.map((parcel) => ({
    allocations: parcel.allocations,
    carrierPaid: parcel.paidBy === "carrier",
    packingKop: parcel.allocations.some(({ lineId }) => charged.has(lineId)) ? expense(parcel) : 0,
  }));
}

module.exports = { parcelCharges, atCost, expense, measuredExpense, calculatePacking, normalizeParcels };
