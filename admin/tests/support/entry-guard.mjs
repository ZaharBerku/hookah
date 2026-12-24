import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { ServerResponse } from "node:http";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Cookies = createRequire(require.resolve("koa/package.json"))("cookies");
const entryGuard = require("../../src/middlewares/entry-guard.js");

const restored = new WeakSet();

/** Sets the guard's variables, all others of them unset, until the test ends. */
export const withEnv = (t, values) => {
  const keys = ["ENTRY_GUARD_MODE", "REQUEST_GATE_MODE", "ADMIN_PASS_SECRET", "NODE_ENV"];
  const previous = keys.map((key) => process.env[key]);
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, values);
  if (restored.has(t)) return;
  restored.add(t);
  t.after(() =>
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    })
  );
};

/** The guard on a stand-in Strapi; `handle(ctx)` of a request is what answers it behind the guard. */
export const createGuard = (t, env = {}, { config = {}, service } = {}) => {
  withEnv(t, env);
  const infos = [];
  const warnings = [];
  const errors = [];
  const strapi = {
    config: { get: (key, fallback) => config[key] ?? fallback },
    log: {
      info: (message) => infos.push(message),
      warn: (message) => warnings.push(message),
      error: (message) => errors.push(message),
    },
    service,
  };
  const middleware = entryGuard({}, { strapi });
  const run = async (ctx, handle = async () => {}) => {
    let passed = 0;
    await middleware(ctx, async () => {
      passed++;
      await handle(ctx);
    });
    return passed;
  };
  /** Starts a request; `answered` settles once the guard and `handle` are done with it. */
  const start = (path, method = "GET", { headers = {}, secure = false, handle } = {}) => {
    const response = new ServerResponse({ method });
    const listeners = [];
    const ctx = {
      path,
      method,
      headers,
      secure,
      req: new EventEmitter().on("newListener", (name) => listeners.push(name)),
      res: response,
      cookies: new Cookies({ headers }, response, { secure }),
      status: 200,
      sent: {},
      set(name, value) {
        this.sent[name.toLowerCase()] = value;
      },
    };
    const answered = run(ctx, handle).then((passed) => {
      assert.deepEqual(listeners, [], "the guard listened to the request's body");
      return { ctx, passed, cookies: response.getHeader("set-cookie") ?? [] };
    });
    return { ctx, answered };
  };
  const send = (...request) => start(...request).answered;
  return { strapi, infos, warnings, errors, middleware, run, start, send };
};
