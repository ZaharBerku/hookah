"use strict";

const SHEET = {
  income: "Доходи",
  positions: "Позиції",
  changes: "Зміни складу",
};

const OWNED_COLUMNS = {
  [SHEET.income]: new Set(["A", "B", "D", "E", "F", "G", "H", "I", "P", "S", "T"]),
  [SHEET.positions]: new Set(["A", "B", "C", "D", "E", "F", "G", "H", "M"]),
  [SHEET.changes]: new Set(["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"]),
};

const EXPECTED_HEADERS = {
  [SHEET.income]: { A: "Дата замовлення", B: "№", P: "ID в адмінці" },
  [SHEET.positions]: { A: "Дата замовлення", B: "№ замовлення" },
};

const ADDED_HEADERS = {
  [SHEET.income]: { S: "Причина скасування", T: "Оплачено від Strapi" },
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

const columnRange = (sheet, column) => `${quoteSheet(sheet)}!${column}2:${column}`;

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

let ready = new WeakSet();

const resetLayoutCache = () => {
  ready = new WeakSet();
};

const checkLayout = async (client) => {
  const titles = await client.sheetTitles();
  for (const sheet of [SHEET.income, SHEET.positions]) {
    if (!titles.includes(sheet)) throw new Error(`The order report sheet "${sheet}" is missing`);
  }
  const hasChanges = titles.includes(SHEET.changes);
  const [income, positions, changes] = await client.batchGet([
    `${quoteSheet(SHEET.income)}!A1:T1`,
    `${quoteSheet(SHEET.positions)}!A1:M1`,
    ...(hasChanges ? [`${quoteSheet(SHEET.changes)}!A1:K1`] : []),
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
      if (found === title) continue;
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

const ensureLayout = async (client) => {
  if (ready.has(client)) return;
  const { hasChanges, writes } = await checkLayout(client);
  if (!hasChanges) await client.addSheet(SHEET.changes);
  if (writes.length) await client.batchUpdate(writes);
  ready.add(client);
};

module.exports = {
  SHEET,
  OWNED_COLUMNS,
  CHANGE_HEADERS,
  columnIndex,
  columnLetter,
  quoteSheet,
  columnRange,
  writeRange,
  ensureLayout,
  resetLayoutCache,
};
