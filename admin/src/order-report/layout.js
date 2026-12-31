"use strict";

const { createHash } = require("node:crypto");
const pricingHeaders = require("./pricing-uk");

const SHEET = {
  income: "Доходи",
  positions: "Позиції",
  changes: "Зміни складу",
};

const PRICING_HEADERS = { [SHEET.income]: pricingHeaders.income, [SHEET.positions]: pricingHeaders.positions };

const OWNED_COLUMNS = {
  [SHEET.income]: new Set(["A", "B", "D", "E", "F", "G", "H", "I", "P", "S", "T", "U", "V", "W", "X", "Y", ...Object.keys(PRICING_HEADERS[SHEET.income])]),
  [SHEET.positions]: new Set(["A", "B", "C", "D", "E", "F", "G", "H", "J", "M", ...Object.keys(PRICING_HEADERS[SHEET.positions])]),
  [SHEET.changes]: new Set(["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"]),
};

const EXPECTED_HEADERS = {
  [SHEET.income]: { A: "Дата замовлення", B: "№", P: "ID в адмінці" },
  [SHEET.positions]: { A: "Дата замовлення", B: "№ замовлення" },
};

const ADDED_HEADERS = {
  [SHEET.income]: {
    S: "Причина скасування",
    T: "Оплачено від Strapi",
    U: "Пакування Кальянчика, грн",
    V: "Пакування від Strapi",
    W: "Каса за отримані посилки, грн",
    X: "Повернено клієнту, грн",
    Y: "Втрати на доставці, грн",
  },
  [SHEET.positions]: { M: "Ключ Strapi" },
};

const CHANGE_HEADERS = [
  "Дата",
  "№ замовлення",
  "Позиція",
  "Товар",
  "ID товару",
  "Дія",
  "Причина",
  "К-ть",
  "Хто",
  "Залишок на сайті до обнулення",
  "ID запису",
];

const columnIndex = (letter) =>
  [...letter].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) - 1;

const columnLetter = (index) => {
  let letter = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letter = String.fromCharCode(65 + ((n - 1) % 26)) + letter;
  }
  return letter;
};

const quoteSheet = (title) =>
  /^[A-Za-z0-9_]+$/.test(title) ? title : `'${title.replace(/'/g, "''")}'`;

// Every range the sync writes goes through here, so a write can never land outside the owned columns.
const writeRange = (sheet, startColumn, row, width) => {
  const owned = OWNED_COLUMNS[sheet];
  if (!owned) throw new Error(`The order report never writes to the sheet "${sheet}"`);
  const start = columnIndex(startColumn);
  for (let index = start; index < start + width; index += 1) {
    if (!owned.has(columnLetter(index))) {
      throw new Error(`The order report never writes column ${columnLetter(index)} of "${sheet}"`);
    }
  }
  const end = columnLetter(start + width - 1);
  return `${quoteSheet(sheet)}!${startColumn}${row}:${end}${row}`;
};

const cellText = (value) => (value === undefined || value === null ? "" : String(value).trim());

const REQUIRED_COLUMNS = {
  [SHEET.income]: columnIndex("Y") + 1,
  [SHEET.positions]: columnIndex("M") + 1,
  [SHEET.changes]: CHANGE_HEADERS.length,
};
const ROW_MARGIN = 200;

let layouts = new WeakMap();

const resetLayoutCache = () => {
  layouts = new WeakMap();
};

const forgetLayout = (client) => {
  layouts.delete(client);
};

const readGrids = async (client) =>
  new Map((await client.sheetGrids()).map((grid) => [grid.title, { ...grid }]));

const layoutFingerprint = (headers, raw) =>
  createHash("sha256").update(JSON.stringify([headers, raw])).digest("hex");

const layoutError = () => Object.assign(new Error("The priced order report layout has not been approved"), { code: "REPORT_LAYOUT" });

async function pricingLayout(client, approval) {
  if (!approval) throw layoutError();
  const grids = await readGrids(client);
  const ranges = Object.values(SHEET).map((tab, index) => {
    const end = ["AG", "P", "K"][index];
    if (!(grids.get(tab)?.columnCount > columnIndex(end))) throw layoutError();
    return quoteSheet(tab) + "!A1:" + end + "1";
  });
  const headers = await client.batchGet(ranges);
  const raw = await client.batchGet(ranges, { render: "FORMULA" });
  if (layoutFingerprint(headers, raw) !== approval) throw layoutError();
  for (const [i, tab] of [SHEET.income, SHEET.positions].entries()) {
    const titles = { ...EXPECTED_HEADERS[tab], ...ADDED_HEADERS[tab], ...PRICING_HEADERS[tab] };
    for (const [column, title] of Object.entries(titles)) {
      if (headers[i]?.[0]?.[columnIndex(column)] !== title) throw layoutError();
    }
    for (const column of i === 0 ? ["N", "Q"] : ["I", "K", "L"]) {
      if (!cellText(raw[i]?.[0]?.[columnIndex(column)]).startsWith("=")) throw layoutError();
    }
  }
  if (CHANGE_HEADERS.some((title, i) => headers[2]?.[0]?.[i] !== title)) throw layoutError();
  return grids;
}

const headerRange = (sheet, grid) =>
  `${quoteSheet(sheet)}!A1:${columnLetter(Math.min(REQUIRED_COLUMNS[sheet], grid.columnCount) - 1)}1`;

const checkLayout = async (client, grids) => {
  for (const sheet of [SHEET.income, SHEET.positions]) {
    if (!grids.has(sheet)) {
      throw new Error(`The order report sheet "${sheet}" is missing`);
    }
  }
  const changesGrid = grids.get(SHEET.changes);
  const hasChanges = Boolean(changesGrid);
  const [income, positions, changes] = await client.batchGet([
    headerRange(SHEET.income, grids.get(SHEET.income)),
    headerRange(SHEET.positions, grids.get(SHEET.positions)),
    ...(hasChanges ? [headerRange(SHEET.changes, changesGrid)] : []),
  ]);
  const rows = { [SHEET.income]: income?.[0] ?? [], [SHEET.positions]: positions?.[0] ?? [] };
  const writes = [];
  for (const [sheet, expected] of Object.entries(EXPECTED_HEADERS)) {
    for (const [column, title] of Object.entries(expected)) {
      const found = cellText(rows[sheet][columnIndex(column)]);
      if (found !== title) {
        throw new Error(`The order report expects "${title}" in ${sheet}!${column}1, found "${found}"`);
      }
    }
  }
  for (const [sheet, added] of Object.entries(ADDED_HEADERS)) {
    for (const [column, title] of Object.entries(added)) {
      const found = cellText(rows[sheet][columnIndex(column)]);
      if (found === title || found === PRICING_HEADERS[sheet]?.[column]) continue;
      if (found !== "") {
        throw new Error(`The order report needs ${sheet}!${column}1 for "${title}", found "${found}"`);
      }
      writes.push({ range: writeRange(sheet, column, 1, 1), values: [[title]] });
    }
  }
  const changeRow = (changes?.[0] ?? []).map(cellText);
  if (changeRow.some(Boolean)) {
    const differs = CHANGE_HEADERS.some((title, index) => changeRow[index] !== title);
    if (differs) throw new Error(`The order report sheet "${SHEET.changes}" has an unexpected header row`);
  } else {
    writes.push({ range: writeRange(SHEET.changes, "A", 1, CHANGE_HEADERS.length), values: [CHANGE_HEADERS] });
  }
  return { hasChanges, writes };
};

const growColumns = async (client, grids) => {
  for (const [sheet, required] of Object.entries(REQUIRED_COLUMNS)) {
    const grid = grids.get(sheet);
    if (grid.columnCount >= required) continue;
    await client.appendDimension(grid.sheetId, "COLUMNS", required - grid.columnCount);
    grid.columnCount = required;
  }
};

// Returns the grid size of the report sheets; the result is kept per client until forgetLayout.
const ensureLayout = async (client) => {
  const known = layouts.get(client);
  if (known) return known;
  let grids = await readGrids(client);
  const { hasChanges, writes } = await checkLayout(client, grids);
  if (!hasChanges) {
    await client.addSheet(SHEET.changes);
    grids = await readGrids(client);
    if (!grids.get(SHEET.changes)) throw new Error(`The order report could not create "${SHEET.changes}"`);
  }
  await growColumns(client, grids);
  if (writes.length) await client.batchUpdate(writes);
  layouts.set(client, grids);
  return grids;
};

const ensureRows = async (client, grids, sheet, lastRow) => {
  let grid = grids.get(sheet);
  if (lastRow <= grid.rowCount) return;
  const fresh = await readGrids(client);
  for (const [title, value] of fresh) {
    if (grids.has(title)) Object.assign(grids.get(title), value);
  }
  grid = grids.get(sheet);
  if (lastRow <= grid.rowCount) return;
  const length = lastRow - grid.rowCount + ROW_MARGIN;
  await client.appendDimension(grid.sheetId, "ROWS", length);
  grid.rowCount += length;
};

module.exports = {
  SHEET,
  OWNED_COLUMNS,
  ADDED_HEADERS,
  PRICING_HEADERS,
  layoutFingerprint,
  pricingLayout,
  CHANGE_HEADERS,
  columnIndex,
  columnLetter,
  quoteSheet,
  writeRange,
  ensureLayout,
  ensureRows,
  forgetLayout,
  resetLayoutCache,
};
