import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const require = createRequire(import.meta.url);
const { validateYupSchema, yupToFormErrors } = require("formik");
const { toFormikValidationSchema } = require("zod-formik-adapter");

const { createCheckoutSchema, initialCheckoutValues, toOrderContact } = load(
  resolve(src, "lib/checkoutForm.ts")
);

const messages = {
  required: "required",
  phoneFormat: "phone",
  tooLong: "long"
};
const schema = toFormikValidationSchema(createCheckoutSchema(messages));

const errorsOf = async (values) => {
  try {
    await validateYupSchema(values, schema);
    return {};
  } catch (error) {
    return yupToFormErrors(error);
  }
};

const contact = {
  ...initialCheckoutValues,
  name: "Ivan",
  lastName: "Petrenko",
  city: "Kyiv",
  phone: "+380 67 123 45 67"
};

test("a branch delivery needs the branch and ignores the courier address", async () => {
  assert.deepEqual(await errorsOf(contact), { warehouses: "required" });
  assert.deepEqual(await errorsOf({ ...contact, warehouses: "Branch 1" }), {});
});

test("a courier delivery needs the street and house, the apartment is optional", async () => {
  const courier = { ...contact, deliveryType: "courier" };
  assert.deepEqual(await errorsOf(courier), {
    street: "required",
    house: "required"
  });
  assert.deepEqual(await errorsOf({ ...courier, street: "  ", house: "22" }), {
    street: "required"
  });
  assert.deepEqual(
    await errorsOf({ ...courier, street: "Khreshchatyk", house: "22" }),
    {}
  );
});

test("courier address parts longer than the server accepts are refused", async () => {
  const courier = {
    ...contact,
    deliveryType: "courier",
    street: "s".repeat(200),
    house: "h".repeat(50),
    apartment: "a".repeat(50)
  };
  assert.deepEqual(await errorsOf(courier), {});
  assert.deepEqual(
    await errorsOf({
      ...courier,
      street: "s".repeat(201),
      house: "h".repeat(51),
      apartment: "a".repeat(51)
    }),
    { street: "long", house: "long", apartment: "long" }
  );
});

test("an empty form reports every required field of the chosen delivery", async () => {
  assert.deepEqual(Object.keys(await errorsOf(initialCheckoutValues)).sort(), [
    "city",
    "lastName",
    "name",
    "phone",
    "warehouses"
  ]);
  assert.deepEqual(
    Object.keys(
      await errorsOf({ ...initialCheckoutValues, deliveryType: "courier" })
    ).sort(),
    ["city", "house", "lastName", "name", "phone", "street"]
  );
});

test("the order request carries only the fields of the chosen delivery", () => {
  const filled = {
    ...contact,
    warehouses: "Branch 1",
    street: "Khreshchatyk",
    house: "22",
    apartment: " "
  };
  assert.deepEqual(toOrderContact(filled), {
    name: "Ivan",
    lastName: "Petrenko",
    city: "Kyiv",
    phone: "+380 67 123 45 67",
    deliveryType: "warehouse",
    warehouses: "Branch 1"
  });
  assert.deepEqual(toOrderContact({ ...filled, deliveryType: "courier" }), {
    name: "Ivan",
    lastName: "Petrenko",
    city: "Kyiv",
    phone: "+380 67 123 45 67",
    deliveryType: "courier",
    street: "Khreshchatyk",
    house: "22",
    apartment: null
  });
});
