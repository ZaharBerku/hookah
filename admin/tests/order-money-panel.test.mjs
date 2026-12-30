import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { createHookRunner, deferred, flush } from "../../app/tests/support/hook-runner.mjs";
import * as form from "../src/admin/order-form.mjs";

const require = createRequire(import.meta.url);
const file = new URL("../src/admin/OrderMoney.jsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
  fileName: file.pathname,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});

async function panel(t) {
  const runner = createHookRunner();
  t.after(runner.unmount);
  const requests = [];
  const post = (_, body) => {
    const reply = deferred();
    requests.push({ body, ...reply });
    return reply.promise;
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: runner.react, "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-intl": { useIntl: () => ({ formatMessage: ({ id }) => id.slice("order.money.".length), formatNumber: String }) },
    "react-redux": { useDispatch: () => () => {} },
    "styled-components": { styled: () => () => "section" },
    "@strapi/design-system": { Flex: "div", Typography: "text", Button: "button", TextInput: "input", Field: {} },
    "@strapi/strapi/admin": {
      useFetchClient: () => ({ post }), useForm: () => false, useRBAC: () => ({ allowedActions: { canPayments: true } }),
      adminApi: { util: { invalidateTags: () => [] } },
    },
    "./order-translations": require("../src/admin/order-translations.js"),
    "./order-form.mjs": form, "./OrderPacking": { OrderPacking: "packing" },
  };
  const exports = {};
  runInThisContext("(function(require,exports){" + outputText + "\n})")((id) => modules[id], exports);
  const render = () => runner.render(() => {
    const nodes = [];
    function walk(node) {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node?.props) return;
      if (typeof node.type === "function") return walk(node.type(node.props));
      nodes.push({ ...node.props, type: node.type });
      walk(node.props.children);
    }
    walk(exports.OrderMoney({ documentId: "one", revision: 1 }));
    return nodes;
  });
  render();
  requests[0].resolve({ data: { data: {
    revision: 1, packing: { personal: true }, money: { collectibleKop: 1000, totalKop: 1000, paidKop: 0 },
  } } });
  await flush();
  const submit = () => render().find(({ type }) => type === "packing").submit("checkContents");
  return { requests, render, submit };
}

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
