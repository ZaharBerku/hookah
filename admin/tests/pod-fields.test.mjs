import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { batteryBucket, powerBucket } = require("../src/api/pod/utils/buckets.js");
const { podBucketMiddleware } = require("../src/api/pod/utils/document-middleware.js");

const POD = "api::pod.pod";

const run = async (action, data, uid = POD) => {
  const context = { uid, action, params: { data } };
  let received;
  const result = await podBucketMiddleware({})(context, async () => {
    received = context.params.data;
    return "next result";
  });
  assert.equal(result, "next result");
  return received;
};

describe("batteryBucket", () => {
  const cases = [
    [1, "to1000"],
    [999, "to1000"],
    [1000, "from1000to1499"],
    [1499, "from1000to1499"],
    [1500, "from1500"],
    [0, null],
    [null, null],
    [-1, null],
    [999.5, null],
    ["1000", null],
  ];
  for (const [mah, bucket] of cases) {
    test(`${JSON.stringify(mah)} falls into ${bucket}`, () => {
      assert.equal(batteryBucket(mah), bucket);
    });
  }
});

describe("powerBucket", () => {
  const cases = [
    [1, "to20"],
    [20, "to20"],
    [21, "from21to40"],
    [40, "from21to40"],
    [41, "from41"],
    [0, null],
    ["30", null],
  ];
  for (const [w, bucket] of cases) {
    test(`${JSON.stringify(w)} falls into ${bucket}`, () => {
      assert.equal(powerBucket(w), bucket);
    });
  }
});

describe("pod bucket middleware", () => {
  test("create derives both ranges", async () => {
    assert.deepEqual(await run("create", { batteryMah: 1000, powerW: 30 }), {
      batteryMah: 1000,
      powerW: 30,
      battery: "from1000to1499",
      power: "from21to40",
    });
  });

  test("a hand-set range is dropped", async () => {
    const received = await run("update", { battery: "from1500" });
    assert.equal("battery" in received, false);
  });

  test("a string of digits is converted", async () => {
    assert.deepEqual(await run("update", { batteryMah: "1500" }), { batteryMah: 1500, battery: "from1500" });
  });

  test("other entities and actions pass through", async () => {
    assert.deepEqual(await run("create", { batteryMah: 1000 }, "api::product.product"), { batteryMah: 1000 });
    assert.deepEqual(await run("publish", { batteryMah: 1000 }), { batteryMah: 1000 });
  });
});
