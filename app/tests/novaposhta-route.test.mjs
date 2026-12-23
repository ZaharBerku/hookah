import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const BRANCH = "0e4c8773-ffad-11e8-ad0d-005056b24375";

const loadRoute = () => {
  const sent = [];
  const axios = async (config) => {
    sent.push(config);
    return { data: { success: true, data: [] } };
  };
  const { GET } = createLoader({
    axios: { __esModule: true, default: axios },
    "next/server": { NextResponse: { json: (body) => body } },
    "@/utils/config": {
      env: { NOVA_API: "https://carrier.test/json", NOVA_API_KEY: "key" }
    }
  })(resolve(src, "app/api/novaposhta/route.ts"));
  const ask = async (query) => {
    await GET({ url: `https://shop.test/api/novaposhta?${query}` });
    return sent.at(-1).data;
  };
  return ask;
};

test("a branch is looked up by the carrier's own id", async () => {
  const ask = loadRoute();
  const sent = await ask(`method=getWarehouses&warehouseRef=${BRANCH}`);
  assert.equal(sent.calledMethod, "getWarehouses");
  assert.equal(sent.methodProperties.Ref, BRANCH);
});

test("city and branch searches are sent as before", async () => {
  const ask = loadRoute();
  assert.deepEqual(await ask("cityName=Lviv&location=uk"), {
    apiKey: "key",
    modelName: "Address",
    calledMethod: "searchSettlements",
    methodProperties: {
      FindByString: "",
      SettlementRef: "",
      TypeOfWarehouseRef: "",
      CityName: "Lviv",
      Limit: "15",
      Page: "1",
      Language: "uk"
    }
  });
  assert.equal(
    "Ref" in
      (await ask("method=getWarehouses&settlementRef=abc")).methodProperties,
    false
  );
});
