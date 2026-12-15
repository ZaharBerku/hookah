const INCOME = "Доходи";
const POSITIONS = "Позиції";
const CHANGES = "Зміни складу";

export const INCOME_HEADER = [
  "Дата замовлення",
  "№",
  "Адмінка",
  "Клієнт",
  "Товари",
  "Шт.",
  "Сума замовлення",
  "Статус в адмінці",
  "Оплачено?",
  "Отримано фактично",
  "Спосіб оплати",
  "Дата оплати",
  "Примітка",
  "У касі, грн",
  "Дата для каси",
  "ID в адмінці",
  "Наш дохід з %, грн",
  "Позицій з %",
];

export const POSITIONS_HEADER = [
  "Дата замовлення",
  "№ замовлення",
  "Товар",
  "ID товару",
  "Категорія",
  "К-ть",
  "Ціна",
  "Знижка, %",
  "Сума рядка, грн",
  "Наш %",
  "Наш дохід, грн",
  "Оплачено?",
];

const FORBIDDEN = {
  [INCOME]: new Set(["C", "J", "K", "L", "M", "N", "O", "Q", "R"]),
  [POSITIONS]: new Set(["I", "J", "K", "L"]),
};
const LAST_COLUMN = { [CHANGES]: "K" };

export const columnIndex = (letter) =>
  [...letter].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) - 1;

const columnLetter = (index) => {
  let letter = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letter = String.fromCharCode(65 + ((n - 1) % 26)) + letter;
  }
  return letter;
};

const RANGE = /^(?:'((?:[^']|'')+)'|([^'!]+))!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$/;

export const parseRange = (range) => {
  const match = RANGE.exec(range);
  if (!match) throw new Error(`Bad range ${range}`);
  const [, quoted, plain, startColumn, startRow, endColumn, endRow] = match;
  return {
    sheet: quoted ? quoted.replace(/''/g, "'") : plain,
    startColumn: columnIndex(startColumn),
    endColumn: columnIndex(endColumn ?? startColumn),
    startRow: startRow ? Number(startRow) : 1,
    endRow: endRow ? Number(endRow) : startRow && !endColumn ? Number(startRow) : Infinity,
  };
};

const isEmpty = (value) => value === undefined || value === null || value === "";

const trimEnd = (list, empty) => {
  let end = list.length;
  while (end > 0 && empty(list[end - 1])) end -= 1;
  return list.slice(0, end);
};

const tick = () => new Promise((resolve) => setImmediate(resolve));

const DEFAULT_ROWS = 1000;
const DEFAULT_COLUMNS = 26;
const REAL_COLUMNS = { [INCOME]: INCOME_HEADER.length, [POSITIONS]: POSITIONS_HEADER.length };

export const createFakeSheet = ({ income = [], positions = [], changes = null, grids = {} } = {}) => {
  const sheets = new Map();
  let nextSheetId = 0;
  const addGrid = (title, rows) => {
    const size = grids[title] ?? {};
    sheets.set(title, {
      sheetId: nextSheetId,
      rows,
      rowCount: size.rowCount ?? Math.max(DEFAULT_ROWS, rows.length),
      columnCount: size.columnCount ?? REAL_COLUMNS[title] ?? DEFAULT_COLUMNS,
    });
    nextSheetId += 7;
  };
  addGrid(INCOME, [INCOME_HEADER.slice(), ...income.map((row) => row.slice())]);
  addGrid(POSITIONS, [POSITIONS_HEADER.slice(), ...positions.map((row) => row.slice())]);
  addGrid("Зведення", [["Не чіпати"]]);
  if (changes) addGrid(CHANGES, changes.map((row) => row.slice()));
  const calls = [];
  const failures = new Map();

  const holds = new Map();
  const wait = async (method) => {
    const hold = holds.get(method);
    if (!hold) return;
    holds.delete(method);
    await hold;
  };
  const holdNext = (method) => {
    let release;
    holds.set(method, new Promise((resolve) => {
      release = resolve;
    }));
    return () => release();
  };

  const take = (method) => {
    const error = failures.get(method);
    if (error) {
      failures.delete(method);
      throw error;
    }
  };

  const gridOf = (title) => {
    const grid = sheets.get(title);
    if (!grid) throw new Error(`Unable to parse range: no sheet ${title}`);
    return grid;
  };

  const bounded = (range) => {
    const parsed = parseRange(range);
    const grid = gridOf(parsed.sheet);
    const outside =
      parsed.startRow > grid.rowCount ||
      (parsed.endRow !== Infinity && parsed.endRow > grid.rowCount) ||
      parsed.endColumn >= grid.columnCount;
    if (outside) {
      throw new Error(
        `Range (${range}) exceeds grid limits. Max rows: ${grid.rowCount}, max columns: ${grid.columnCount}`
      );
    }
    return { ...parsed, grid, endRow: Math.min(parsed.endRow, grid.rowCount) };
  };

  const read = (range) => {
    const { grid, startColumn, endColumn, startRow, endRow } = bounded(range);
    const out = [];
    for (let row = startRow; row <= Math.min(endRow, grid.rows.length); row += 1) {
      const cells = [];
      for (let column = startColumn; column <= endColumn; column += 1) {
        const value = grid.rows[row - 1]?.[column];
        cells.push(isEmpty(value) ? "" : value);
      }
      out.push(trimEnd(cells, isEmpty));
    }
    return trimEnd(out, (row) => row.length === 0);
  };

  const checkWrite = ({ range, values }) => {
    const { sheet, startColumn, endColumn, startRow, endRow } = parseRange(range);
    if (![INCOME, POSITIONS, CHANGES].includes(sheet)) throw new Error(`Write outside the report sheets: ${range}`);
    if (endRow === Infinity) throw new Error(`Open-ended write range: ${range}`);
    bounded(range);
    for (let column = startColumn; column <= endColumn; column += 1) {
      const letter = columnLetter(column);
      if (FORBIDDEN[sheet]?.has(letter)) throw new Error(`Write into protected column ${letter}: ${range}`);
      if (LAST_COLUMN[sheet] && column > columnIndex(LAST_COLUMN[sheet])) {
        throw new Error(`Write past column ${LAST_COLUMN[sheet]}: ${range}`);
      }
    }
    const height = endRow - startRow + 1;
    const width = endColumn - startColumn + 1;
    if (values.length !== height || values.some((row) => row.length !== width)) {
      throw new Error(`Values do not fit ${range}`);
    }
  };

  const write = ({ range, values }) => {
    const { sheet, startColumn, startRow } = parseRange(range);
    const { rows } = gridOf(sheet);
    values.forEach((rowValues, rowOffset) => {
      const index = startRow - 1 + rowOffset;
      while (rows.length <= index) rows.push([]);
      rowValues.forEach((value, columnOffset) => {
        rows[index][startColumn + columnOffset] = isEmpty(value) ? undefined : value;
      });
    });
  };

  const client = {
    getValues: async (range) => {
      calls.push({ method: "getValues", range });
      await tick();
      await wait("getValues");
      take("getValues");
      return read(range);
    },
    batchGet: async (ranges) => {
      calls.push({ method: "batchGet", ranges });
      await tick();
      await wait("batchGet");
      take("batchGet");
      return ranges.map(read);
    },
    batchUpdate: async (data) => {
      calls.push({ method: "batchUpdate", data });
      await tick();
      await wait("batchUpdate");
      take("batchUpdate");
      data.forEach(checkWrite);
      data.forEach(write);
    },
    sheetTitles: async () => {
      calls.push({ method: "sheetTitles" });
      await tick();
      await wait("sheetTitles");
      take("sheetTitles");
      return [...sheets.keys()];
    },
    sheetGrids: async () => {
      calls.push({ method: "sheetGrids" });
      await tick();
      await wait("sheetGrids");
      take("sheetGrids");
      return [...sheets].map(([title, { sheetId, rowCount, columnCount }]) => ({ title, sheetId, rowCount, columnCount }));
    },
    addSheet: async (title) => {
      calls.push({ method: "addSheet", title });
      await tick();
      await wait("addSheet");
      take("addSheet");
      if (sheets.has(title)) throw new Error(`A sheet with the name "${title}" already exists`);
      addGrid(title, []);
    },
    appendDimension: async (sheetId, dimension, length) => {
      calls.push({ method: "appendDimension", sheetId, dimension, length });
      await tick();
      await wait("appendDimension");
      take("appendDimension");
      const grid = [...sheets.values()].find((entry) => entry.sheetId === sheetId);
      if (!grid) throw new Error(`No grid with id ${sheetId}`);
      if (!Number.isInteger(length) || length < 1) throw new Error(`Invalid length ${length}`);
      if (dimension === "ROWS") grid.rowCount += length;
      else if (dimension === "COLUMNS") grid.columnCount += length;
      else throw new Error(`Invalid dimension ${dimension}`);
    },
  };

  const rowsOf = (title) => gridOf(title).rows;
  const gridSize = (title) => {
    const { rowCount, columnCount } = gridOf(title);
    return { rowCount, columnCount };
  };
  const cell = (title, a1) => {
    const { startColumn, startRow } = parseRange(`'${title}'!${a1}`);
    return gridOf(title).rows[startRow - 1]?.[startColumn];
  };
  const setCell = (title, a1, value) => {
    const { grid, startColumn, startRow } = bounded(`'${title}'!${a1}`);
    while (grid.rows.length < startRow) grid.rows.push([]);
    grid.rows[startRow - 1][startColumn] = value;
  };
  const rowValues = (title, row) => {
    const cells = gridOf(title).rows[row - 1] ?? [];
    return Array.from({ length: cells.length }, (_, index) => cells[index]);
  };
  const findRow = (title, column, value) =>
    gridOf(title).rows.findIndex((row, index) => index > 0 && row[columnIndex(column)] === value) + 1;
  const sortRows = (title, compare) => {
    const { rows } = gridOf(title);
    const body = rows.slice(1).sort(compare);
    rows.splice(1, body.length, ...body);
  };
  const writes = () => calls.filter((call) => call.method === "batchUpdate");
  const failNext = (method, error = new Error(`Google failed on ${method}`)) => failures.set(method, error);

  return { client, sheets, calls, writes, failNext, holdNext, rowsOf, gridSize, cell, setCell, rowValues, findRow, sortRows };
};
