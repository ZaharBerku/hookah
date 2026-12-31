import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { createHookRunner, deferred, flush } from "../../app/tests/support/hook-runner.mjs";
import * as form from "../src/admin/order-form.mjs";

const require = createRequire(import.meta.url);

function compile(name) {
  const file = new URL("../src/admin/" + name + ".jsx", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file.pathname,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const load = runInThisContext("(function(require,exports){" + outputText + "\n})");
  return (modules) => {
    const exports = {};
    load((id) => modules[id], exports);
    return exports;
  };
}

const loadMoney = compile("OrderMoney");
const loadSave = compile("OrderSave");

const balances = (revision, paidKop = 0) => ({ data: { data: {
  revision, packing: { personal: true, parcels: [] },
  money: { collectibleKop: 81500 - paidKop, totalKop: 81500, paidKop, netReceivedKop: paidKop },
} } });

const plainBalances = (revision, paidKop = 0) => ({ data: { data: {
  revision, money: { collectibleKop: 75800 - paidKop, totalKop: 75800, paidKop, netReceivedKop: paidKop },
} } });

async function panel(t, initial = balances(1)) {
  let mounted;
  t.after(() => mounted?.runner.unmount());
  const requests = [];
  const post = (_, body) => {
    const reply = deferred();
    requests.push({ body, ...reply });
    return reply.promise;
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const modules = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-intl": { useIntl: () => ({ formatMessage: ({ id }) => id.slice("order.money.".length), formatNumber: String }) },
    "react-redux": { useDispatch: () => () => {} },
    "styled-components": { styled: () => () => "section" },
    "@strapi/design-system": { Flex: "div", Typography: "text", Button: "button", TextInput: "input", Field: {} },
    "@strapi/strapi/admin": {
      useFetchClient: () => ({ post }), useForm: () => false, useRBAC: () => ({ allowedActions: { canPayments: true } }),
      adminApi: { enhanceEndpoints() {}, util: { invalidateTags: () => [] } },
    },
    "./OrderMoney": { OrderMoney: "money" },
    "./order-translations": require("../src/admin/order-translations.js"),
    "./order-form.mjs": form, "./OrderPacking": { OrderPacking: "packing" },
  };
  let details;
  const apis = { addDocumentAction() {}, addEditViewSidePanel([view]) { details = view; } };
  loadSave(modules).installOrderSave({ getPlugin: () => ({ apis }) });
  let revision = 1;
  let documentId = "one";
  const render = (nextRevision = revision, nextDocumentId = documentId) => {
    revision = nextRevision;
    documentId = nextDocumentId;
    const { content } = details({
      model: "api::order.order", document: { documentId, revision, checkoutVersion: 2, order: [{ salePricing: {} }] },
    });
    const { key, props } = content.props.children.find(({ type }) => type === "money");
    if (!mounted || mounted.key !== key) {
      mounted?.runner.unmount();
      const runner = createHookRunner();
      const { OrderMoney } = loadMoney({ ...modules, react: runner.react });
      mounted = { key, runner, OrderMoney };
    }
    const nodes = [];
    function walk(node) {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node?.props) return;
      if (typeof node.type === "function") return walk(node.type(node.props));
      nodes.push({ ...node.props, type: node.type });
      walk(node.props.children);
    }
    mounted.runner.render(() => walk(mounted.OrderMoney(props)));
    return nodes;
  };
  render();
  requests[0].resolve(initial);
  await flush();
  const submit = () => render().find(({ type }) => type === "packing").submit("checkContents");
  const pay = () => {
    const input = render().find(({ type }) => type === "input");
    assert.equal(input.disabled, false);
    input.onChange({ target: { value: "65.25" } });
    const review = render().find(({ children }) => children === "review");
    assert.equal(review.disabled, false);
    review.onClick();
    return render().find(({ children }) => children === "confirm").onClick();
  };
  return { requests, render, submit, pay };
}

function assertVerification(nodes, issue, pending = false) {
  assert.ok(nodes.some(({ children, role }) => children === issue && role === "alert"));
  assert.equal(nodes.some(({ type, tag }) => type === "input" || type === "packing" || tag === "dd"), false);
  const buttons = nodes.filter(({ type }) => type === "button");
  assert.deepEqual(buttons.map(({ children }) => children), pending ? [] : ["reload"]);
  assert.equal(nodes.some(({ children }) => children === "loading"), pending);
  return buttons[0];
}

for (const [status, issue, readFirst] of [[503, "error", false], [409, "stale", true]]) {
  test(`an automatic read finishing ${readFirst ? "before" : "after"} a ${status} write cannot verify it`, async (t) => {
    const { requests, render, pay } = await panel(t);
    const payment = pay();
    render(2);
    const automatic = requests[2];
    assert.deepEqual(automatic.body, { documentId: "one" });
    if (readFirst) {
      automatic.resolve(balances(2, 6525));
      await flush();
      assert.equal(render().some(({ type, disabled }) => type === "button" && !disabled), false);
    }
    requests[1].reject({ response: { status } });
    await payment;
    if (!readFirst) {
      automatic.resolve(balances(2, 6525));
      await flush();
    }
    assertVerification(render(), issue);
    render(3);
    requests[3].resolve(balances(3, 6525));
    await flush();
    assertVerification(render(), issue).onClick();
    assertVerification(render(), issue, true);
    assert.deepEqual(requests[4].body, { documentId: "one" });
    requests[4].reject({ status: 503 });
    await flush();
    const failed = render();
    assert.ok(failed.some(({ children }) => children === "readFailed"));
    assertVerification(failed, issue).onClick();
    assertVerification(render(), issue, true);
    assert.deepEqual(requests[5].body, { documentId: "one" });
    requests[5].resolve(balances(3, 6525));
    await flush();
    assert.ok(render().some(({ tag, children }) => tag === "dd" && children === "749.75"));
    const next = pay();
    assert.equal(requests[6].body.expectedRevision, 3);
    assert.equal(requests[6].body.amountKop, 6525);
    assert.notEqual(requests[6].body.actionId, requests[1].body.actionId);
    requests[6].resolve(balances(4, 13050));
    await next;
    assert.ok(render().some(({ children, role }) => children === "saved" && role === "status"));
  });
}

test("a pending automatic read cannot delay or replace an explicit payment check", async (t) => {
  const { requests, render, pay } = await panel(t);
  const payment = pay();
  render(2);
  requests[1].reject(new Error("lost"));
  await payment;
  assertVerification(render(), "error").onClick();
  assertVerification(render(), "error", true);
  requests[2].resolve(balances(2));
  await flush();
  assertVerification(render(), "error", true);
  render(3);
  requests[3].resolve(balances(2));
  requests[4].resolve(balances(3, 6525));
  await flush();
  assertVerification(render(), "error");
  render(2);
  requests[5].resolve(balances(3, 6525));
  await flush();
  assertVerification(render(), "error");
});

test("a denied automatic read hides a concurrent explicit check even if it succeeds", async (t) => {
  const { requests, render, pay } = await panel(t);
  const payment = pay();
  render(2);
  requests[1].reject({ status: 503 });
  await payment;
  assertVerification(render(), "error").onClick();
  assertVerification(render(), "error", true);
  requests[2].reject({ status: 404 });
  await flush();
  assert.deepEqual(render(), []);
  requests[3].resolve(balances(2, 6525));
  await flush();
  assert.deepEqual(render(), []);
});

test("a denied write hides the panel even when a newer document read succeeds late", async (t) => {
  const { requests, render, pay } = await panel(t);
  const payment = pay();
  render(2);
  requests[1].reject({ status: 401 });
  await payment;
  assert.deepEqual(render(), []);
  requests[2].resolve(balances(2));
  await flush();
  assert.deepEqual(render(), []);
});

test("a denied automatic read keeps a late payment acknowledgement hidden", async (t) => {
  const { requests, render, pay } = await panel(t);
  const payment = pay();
  render(2);
  requests[2].reject({ status: 403 });
  await flush();
  assert.deepEqual(render(), []);
  requests[1].resolve(balances(2, 6525));
  await payment;
  assert.deepEqual(render(), []);
});

test("an invalid payment keeps the amount editable without reconciliation", async (t) => {
  const { requests, render, pay } = await panel(t);
  const payment = pay();
  requests[1].reject({ status: 400 });
  await payment;
  const invalid = render();
  assert.ok(invalid.some(({ children }) => children === "invalid"));
  assert.ok(invalid.some(({ type, value, disabled }) => type === "input" && value === "65.25" && !disabled));
});

test("a late successful payment without packing refreshes the current document revision", async (t) => {
  const { requests, render, pay } = await panel(t, plainBalances(1));
  const payment = pay();
  render(2);
  requests[2].resolve(plainBalances(2, 6525));
  await flush();
  assert.ok(render().some(({ tag, children }) => tag === "dd" && children === "692.75"));
  requests[1].resolve(plainBalances(2, 6525));
  await payment;
  const pending = render();
  assert.ok(pending.some(({ children, role }) => children === "saved" && role === "status"));
  assert.deepEqual(requests[3]?.body, { documentId: "one" });
  requests[3].resolve(plainBalances(2, 6525));
  await flush();
  const ready = render();
  assert.ok(ready.some(({ tag, children }) => tag === "dd" && children === "692.75"));
  assert.ok(ready.some(({ type, value, disabled }) => type === "input" && value === "" && !disabled));
});

test("a confirmed payment without packing offers a read-only retry if the refresh fails", async (t) => {
  const { requests, render, pay } = await panel(t, plainBalances(1));
  const payment = pay();
  requests[1].resolve(plainBalances(2, 6525));
  await payment;
  const pending = render();
  assert.equal(pending.some(({ type }) => type === "input"), false);
  assert.deepEqual(requests[2]?.body, { documentId: "one" });
  requests[2].reject({ status: 503 });
  await flush();
  const failed = render();
  assert.ok(failed.some(({ children, role }) => children === "saved" && role === "status"));
  assert.deepEqual(failed.filter(({ role }) => role === "alert").map(({ children }) => children), ["readFailed"]);
  const actions = failed.filter(({ type }) => type === "button");
  assert.deepEqual(actions.map(({ children }) => children), ["reload"]);
  actions[0].onClick();
  assert.deepEqual(requests[3].body, { documentId: "one" });
  requests[3].resolve(plainBalances(2, 6525));
  await flush();
  assert.ok(render().some(({ tag, children }) => tag === "dd" && children === "692.75"));
});

test("switching documents isolates the next order from pending payment and read responses", async (t) => {
  const { requests, render, pay } = await panel(t, plainBalances(1));
  const payment = pay();
  render(2);
  render(2, "two");
  assert.deepEqual(requests[3].body, { documentId: "two" });
  requests[3].resolve(plainBalances(2, 10000));
  await flush();
  requests[2].resolve(plainBalances(2, 6525));
  requests[1].resolve(plainBalances(2, 6525));
  await payment;
  const current = render();
  assert.ok(current.some(({ tag, children }) => tag === "dd" && children === "658"));
  assert.ok(current.some(({ type, value, disabled }) => type === "input" && value === "" && !disabled));
  assert.equal(current.some(({ children }) => children === "saved" || children === "692.75"), false);
  assert.equal(requests.length, 4);
});

test("a confirmed record stays successful while rereading, a failed read offers only a read retry", async (t) => {
  const { requests, render, submit } = await panel(t);
  const saved = submit();
  requests[1].resolve({ data: { data: { revision: 2 } } });
  await saved;
  const pending = render();
  assert.equal(pending.find(({ children }) => children === "saved").role, "status");
  assert.equal(pending.some(({ type }) => type === "button"), false);
  requests[2].reject({ response: { status: 503 } });
  await flush();
  const failed = render();
  assert.ok(failed.some(({ children, role }) => children === "saved" && role === "status"));
  assert.ok(failed.some(({ children }) => children === "readFailed"));
  assert.equal(failed.some(({ children, type, tag }) => children === "error" || type === "packing" || tag === "dd"), false);
  const actions = failed.filter(({ type }) => type === "button");
  assert.deepEqual(actions.map(({ children }) => children), ["reload"]);
  actions[0].onClick();
  render();
  assert.deepEqual(requests[3].body, { documentId: "one" });
  requests[3].reject({ status: 403 });
  await flush();
  assert.deepEqual(render(), []);
});

test("a lost write requires verification, a denied read removes the warning and controls", async (t) => {
  const { requests, render, submit } = await panel(t);
  const lost = submit();
  requests[1].reject({ status: 503 });
  await lost;
  const failed = render();
  assert.ok(failed.some(({ children, role }) => children === "error" && role === "alert"));
  assert.equal(failed.some(({ children, type }) => children === "saved" || type === "packing"), false);
  failed.find(({ children }) => children === "reload").onClick();
  assert.equal(render().some(({ type }) => type === "button"), false);
  assert.deepEqual(requests[2].body, { documentId: "one" });
  requests[2].reject({ status: 404 });
  await flush();
  assert.deepEqual(render(), []);
});
