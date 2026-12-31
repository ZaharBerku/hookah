import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { createHookRunner, deferred, flush } from "../../app/tests/support/hook-runner.mjs";
import * as messages from "../src/admin/customers/translations.mjs";

const customer = { customerId: "one", email: "buyer@example.test" };
const conflict = { response: { status: 409 } };

function directory(t, canEligibility = false) {
  const runner = createHookRunner();
  const requests = [];
  const post = (url, data) => {
    const reply = deferred();
    requests.push({ url, data, ...reply });
    return reply.promise;
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: runner.react,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-intl": { useIntl: () => ({ formatMessage: ({ id }) => id.slice("customers.".length) }) },
    "@strapi/design-system": {
      Box: "box",
      Field: { Root: "root", Label: "label" },
      Button: "button",
      Flex: "flex",
      TextInput: "input",
      Typography: "text",
    },
    "@strapi/strapi/admin": {
      Page: { Main: "main" },
      Layouts: { Header: "header", Content: "article" },
      useFetchClient: () => ({ post }),
      useRBAC: () => ({ allowedActions: { canRead: true, canEligibility } }),
    },
    "./translations.mjs": messages,
    "./ClaimsPanel": { ClaimsPanel: "claims" },
    "./PriceRulePanel": { PriceRulePanel: "pricing" },
  };
  const load = (name) => {
    const fileName = new URL("../src/admin/customers/" + name + ".jsx", import.meta.url);
    const { outputText } = ts.transpileModule(readFileSync(fileName, "utf8"), {
      fileName: fileName.pathname,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    });
    const exports = {};
    runInThisContext("(function(require,exports){" + outputText + "\n})")((id) => modules[id], exports);
    return exports;
  };
  modules["./EligibilityPanel"] = load("EligibilityPanel");
  const page = load("CustomersPage").default;
  const doc = { body: {} };
  doc.activeElement = doc.body;
  globalThis.document = doc;
  t.after(() => {
    runner.unmount();
    delete globalThis.document;
  });
  const render = () =>
    runner.render(() => {
      const nodes = [];
      function walk(node) {
        if (Array.isArray(node)) return node.forEach(walk);
        if (!node?.props) return;
        if (typeof node.type === "function") return walk(node.type(node.props));
        const { type, props } = node;
        const control = {
          ...props,
          tag: type,
          focus: () => {
            doc.activeElement = control;
          },
        };
        if (typeof props.ref === "function") props.ref(control);
        else if (props.ref) props.ref.current = control;
        nodes.push(control);
        walk(props.children);
      }
      walk(page());
      return {
        field: nodes.find(({ tag }) => tag === "input"),
        pricing: nodes.find(({ tag }) => tag === "pricing"),
        alerts: nodes.filter(({ role }) => role === "alert").map(({ children }) => children),
        button: (name) => nodes.find(({ tag, children }) => tag === "button" && children === name),
        search: () => nodes.find(({ tag }) => tag === "form").onSubmit({ preventDefault() {} }),
      };
    });
  const answer = async (operation, result) => {
    render();
    const reply = requests.at(-1);
    assert.equal(reply.url, "/customers/" + operation);
    if (result.response) reply.reject(result);
    else reply.resolve({ data: { data: result } });
    await flush();
    return render();
  };
  const select = async () => {
    render().field.onChange({ target: { value: customer.email } });
    render().search();
    const found = await answer("search", { customers: [customer] });
    assert.equal(found.button("products"), undefined);
    found.button("terms").onClick();
  };
  return { requests, answer, select, render };
}

for (const duringSave of [false, true]) {
  test(
    "inactive pricing returns to search with one explanation " + (duringSave ? "after a conflict" : "on selection"),
    async (t) => {
      const { requests, answer, select } = directory(t);
      await select();
      if (duringSave) {
        const { pricing } = await answer("price-rule", { customer });
        const save = pricing.save("set-price-rule", customer);
        await answer("set-price-rule", conflict);
        await save;
      }
      const view = await answer("price-rule", conflict);
      assert.deepEqual(view.alerts, ["inactive"]);
      assert.equal(view.button("retry"), undefined);
      assert.equal(view.pricing, undefined);
      assert.equal(view.field.value, customer.email);
      assert.equal(document.activeElement, view.field);
      view.search();
      const fresh = await answer("search", { customers: [] });
      assert.deepEqual(fresh.alerts, []);
      assert.equal(fresh.button("terms"), undefined);
      assert.equal(requests.filter(({ url }) => url.endsWith("/search")).length, 2);
    }
  );
}

test("a price conflict on an active account presents the latest saved rule", async (t) => {
  const { answer, select } = directory(t);
  await select();
  const { pricing } = await answer("price-rule", { customer });
  const save = pricing.save("set-price-rule", customer);
  await answer("set-price-rule", conflict);
  await save;
  const view = await answer("price-rule", { customer, rule: { version: 4 } });
  assert.deepEqual(view.alerts, ["priceChanged"]);
  assert.equal(view.pricing.result.rule.version, 4);
});

for (const moved of [false, true]) {
  test(
    "eligibility review focuses the question, restores the chosen action and refreshes after save " +
      (moved ? "while editing" : "from the keyboard"),
    async (t) => {
      const { requests, render, answer } = directory(t, true);
      const product = {
        productDocumentId: "item",
        version: 1,
        reviewKey: "current",
        decision: "approved",
        eligible: true,
        canApprove: true,
        compositeId: "test",
        category: "coal",
      };
      render().button("products").onClick();
      const view = await answer("eligibility", { products: [product] });
      view.button("action_restricted").onClick();
      const confirm = render();
      assert.equal(document.activeElement.children, "confirmProduct");
      assert.equal(document.activeElement.tabIndex, -1);
      assert.equal(requests.length, 1);
      confirm.button("cancel").onClick();
      const restored = render();
      assert.equal(document.activeElement, restored.button("action_restricted"));
      restored.button("action_revoked").onClick();
      const confirmSave = render().button("saveProduct");
      confirmSave.focus();
      const saving = confirmSave.onClick({ currentTarget: confirmSave });
      const outside = {};
      document.activeElement = moved ? outside : document.body;
      assert.deepEqual(requests.at(-1).data, {
        productDocumentId: "item",
        expectedVersion: 1,
        reviewKey: "current",
        decision: "revoked",
      });
      await answer("set-eligibility", {});
      await saving;
      const fresh = await answer("eligibility", { products: [] });
      if (moved) assert.equal(document.activeElement, outside);
      else assert.equal(document.activeElement.children, "saved");
      assert.equal(fresh.button("saveProduct"), undefined);
      assert.equal(requests.length, 3);
    }
  );
}
