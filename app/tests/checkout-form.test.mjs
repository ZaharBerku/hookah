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

const { normalizeUaPhoneDigits, UA_PHONE_REGEX } = load(
  resolve(src, "lib/phone.ts")
);

test("an operator code that starts with zero is not a valid phone", async () => {
  const errors = await errorsOf({
    ...contact,
    warehouses: "Branch 1",
    phone: "+380 09 963 49 65"
  });
  assert.equal(errors.phone, "phone");
  assert.equal(UA_PHONE_REGEX.test("+380 99 963 49 65"), true);
});

test("phone digits drop the trunk zero and the country code people type", () => {
  const cases = {
    0: "",
    "00": "",
    "09": "9",
    "0999634965": "999634965",
    "099 963 49 65": "999634965",
    "+380999634965": "999634965",
    "380 99 963 49 65": "999634965",
    80999634965: "999634965",
    "+380 (099) 963-49-65": "999634965",
    999634965: "999634965",
    9996349651: "999634965",
    380: "380"
  };
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(normalizeUaPhoneDigits(input), expected, input);
  }
});

test("phone digits keep a zero that an edit further in leaves at the front", () => {
  assert.equal(normalizeUaPhoneDigits("00123456", false), "00123456");
  assert.equal(normalizeUaPhoneDigits("6001234567", false), "600123456");
});
