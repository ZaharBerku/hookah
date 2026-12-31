import layout from "../../src/order-report/layout.js";
import { createFakeSheet, columnIndex, parseRange } from "./fake-sheet.mjs";

export function createPricedSheet(strapi, options = {}) {
  const { SHEET: { income, positions }, CHANGE_HEADERS, ADDED_HEADERS, PRICING_HEADERS, layoutFingerprint } = layout;
  const sheet = createFakeSheet({
    grids: { [income]: { columnCount: 33 }, [positions]: { columnCount: 16 } },
    changes: [CHANGE_HEADERS], ...options,
  });
  for (const tab of [income, positions]) {
    for (const headers of [ADDED_HEADERS, PRICING_HEADERS]) {
      for (const [column, title] of Object.entries(headers[tab])) sheet.setCell(tab, column + "1", title);
    }
  }
  const formulas = {
    [income]: {
      N: '={"У касі, грн";ARRAYFORMULA(IF(B2:B="","",IF((I2:I="Так")+(I2:I="Частково"),' +
        'IF(ISNUMBER(J2:J),J2:J,IF(I2:I="Частково",N(W2:W),N(Q2:Q))-IF(AA2:AA="",N(X2:X),0)),0)-N(Y2:Y)))}',
      Q: '={"Наш дохід з %, грн";ARRAYFORMULA(IF(B2:B="","",IF(AA2:AA<>"",IF(AB2:AB="","",AB2:AB),' +
        'SUMIF(Позиції!B2:B,B2:B,Позиції!K2:K)-N(U2:U))))}',
    },
    [positions]: {
      I: '=ARRAYFORMULA(IF(N2:N<>"",O2:O,F2:F*INT(G2:G*(1-H2:H/100))))',
      K: '=ARRAYFORMULA(ROUND(I2:I*J2:J/100,2))',
      L: '=ARRAYFORMULA(IFERROR(VLOOKUP(B2:B,Доходи!B:I,8,FALSE),""))',
    },
  };
  const get = sheet.client.batchGet;
  sheet.client.batchGet = async (ranges, opts) => {
    const values = await get(ranges);
    if (opts?.render === "FORMULA") {
      ranges.forEach((range, i) => {
        const { sheet: tab, startColumn, endColumn, startRow } = parseRange(range);
        if (startRow !== 1) return;
        for (const [col, formula] of Object.entries(formulas[tab] ?? {})) {
          const index = columnIndex(col);
          if (index >= startColumn && index <= endColumn) values[i][0][index - startColumn] = formula;
        }
      });
    }
    return values;
  };
  const headers = Object.values(layout.SHEET).map((tab) => [sheet.rowValues(tab, 1)]);
  const raw = structuredClone(headers);
  for (const [i, tab] of [income, positions].entries()) {
    for (const [col, formula] of Object.entries(formulas[tab])) raw[i][0][columnIndex(col)] = formula;
  }
  const approval = layoutFingerprint(headers, raw);
  strapi.config.set("order-report.pricingLayout", approval);
  return { ...sheet, formulas, approval };
}
