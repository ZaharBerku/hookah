"use strict";

const { createHash, createHmac, timingSafeEqual } = require("node:crypto");
const { PASS_PATH, PASS_SCRIPT_PATH } = require("./entry-guard");

const PASS_HEADER = "x-admin-pass";
const PASS_COOKIE = "admin_pass";
const DAY_MS = 86_400_000;
const PASS_LIFETIME_MS = 180 * DAY_MS;
const PASS_RENEW_AFTER_MS = 30 * DAY_MS;
const MAX_CLOCK_DRIFT_MS = 60_000;
const SECRET_FORMAT = /^[A-Za-z0-9_-]{32,128}$/;
const COOKIE_FORMAT = /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;
const MAX_COOKIES_READ = 8;
const NOT_VALID = { valid: false, renew: false };

const digest = (value) => createHash("sha256").update(value).digest();

const cookieValues = (header) =>
  String(header ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(`${PASS_COOKIE}=`))
    .slice(0, MAX_COOKIES_READ)
    .map((pair) => pair.slice(PASS_COOKIE.length + 1));

/** The shared secret of the admin panel: sent as it is in a header, or proved once and kept as a signed cookie. */
function createAdminPass({ secret: setting, now = Date.now }) {
  const secret = setting?.trim() ?? "";
  const on = SECRET_FORMAT.test(secret);
  const secretDigest = on ? digest(secret) : null;
  const sign = (issuedAt) => createHmac("sha256", secret).update(`admin-pass.v1.${issuedAt}`).digest("base64url");

  const ageOf = (value) => {
    const [, issuedAt, signature] = COOKIE_FORMAT.exec(value) ?? [];
    if (!issuedAt) return null;
    const age = now() - Number(issuedAt) * 1000;
    if (age > PASS_LIFETIME_MS || age < -MAX_CLOCK_DRIFT_MS) return null;
    return timingSafeEqual(Buffer.from(signature), Buffer.from(sign(issuedAt))) ? age : null;
  };

  return {
    on,
    matchesSecret: (value) => on && typeof value === "string" && timingSafeEqual(digest(value), secretDigest),
    issue() {
      const issuedAt = Math.floor(now() / 1000);
      return `v1.${issuedAt}.${sign(issuedAt)}`;
    },
    read(cookieHeader) {
      if (!on) return NOT_VALID;
      for (const value of cookieValues(cookieHeader)) {
        const age = ageOf(value);
        if (age !== null) return { valid: true, renew: age > PASS_RENEW_AFTER_MS };
      }
      return NOT_VALID;
    },
  };
}

const PAGE = `<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Доступ до адмінки</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0 auto; max-width: 24rem; padding: 15vh 1rem 2rem; font: 1rem/1.5 system-ui, sans-serif; }
h1 { margin: 0 0 .5rem; font-size: 1.5rem; line-height: 1.25; }
form { margin-top: 1.5rem; }
label { display: block; margin-bottom: .25rem; }
input, button { box-sizing: border-box; width: 100%; min-height: 2.75rem; padding: .5rem .75rem; font: inherit; }
button { margin-top: .75rem; cursor: pointer; }
</style>
<script src="${PASS_SCRIPT_PATH}" defer></script>
</head>
<body>
<main>
<h1>Доступ до адмінки</h1>
<p>Відкрийте своє посилання доступу в цьому браузері або вставте код нижче.</p>
<form>
<label for="code">Код доступу</label>
<input id="code" type="password" autocomplete="off" required>
<button>Увійти</button>
</form>
<p id="failure" role="alert" hidden>Код не підійшов.</p>
</main>
</body>
</html>
`;

/** Sent to the browser as text, so it can use nothing from this module but its arguments. */
const runPassPage = (passPath, passHeader, codeFormat) => {
  const field = document.querySelector("#code");
  const failure = document.querySelector("#failure");

  const extract = (text) => {
    const code = text.trim().split("#").pop();
    try {
      return decodeURIComponent(code).trim();
    } catch {
      return code;
    }
  };

  const exchange = async (code) => {
    failure.hidden = true;
    const answer = await fetch(passPath, {
      method: "POST",
      headers: { [passHeader]: code },
      credentials: "same-origin",
    }).catch(() => null);
    if (answer?.status !== 204) {
      failure.hidden = false;
      return;
    }
    const onPassPage = location.pathname.toLowerCase().replace(/\/$/, "") === passPath;
    location.replace(onPassPage ? "/admin" : location.pathname + location.search);
  };

  document.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    exchange(extract(field.value));
  });
  const exchangeLinked = () => {
    const code = extract(location.hash);
    if (!codeFormat.test(code)) return;
    history.replaceState(null, "", location.pathname + location.search);
    exchange(code);
  };
  window.addEventListener("hashchange", exchangeLinked);
  exchangeLinked();
};

const SCRIPT = `(${runPassPage})(${JSON.stringify(PASS_PATH)}, ${JSON.stringify(PASS_HEADER)}, ${SECRET_FORMAT});\n`;

const passPage = () => PAGE;
const passScript = () => SCRIPT;

module.exports = { PASS_COOKIE, PASS_HEADER, PASS_LIFETIME_MS, PASS_RENEW_AFTER_MS, createAdminPass, passPage, passScript };
