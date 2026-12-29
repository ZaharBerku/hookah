import { type NextRequest, NextResponse } from "next/server";

import {
  accountApi,
  accountEnabled,
  accountError,
  privateJson,
  readAccountInput,
  validAccountWrite
} from "@/lib/accountApi";
import { prepareAuth } from "@/lib/accountSession";

const actions: Record<string, string[]> = {
  register: ["email", "password"],
  confirm: ["requestId", "code"],
  resend: ["requestId"],
  login: ["email", "password"],
  forgot: ["email"],
  reset: ["requestId", "code", "password"],
  changeEmail: ["email", "password"],
  confirmEmailChange: ["requestId", "code"],
  logout: [],
  logoutAll: [],
  close: ["password", "consent"]
};

const errors = new Set([
  "INVALID_INPUT",
  "INVALID_EMAIL",
  "INVALID_CODE",
  "WEAK_PASSWORD",
  "INVALID_CREDENTIALS",
  "CONSENT_REQUIRED",
  "SIGNED_OUT",
  "RATE_LIMITED"
]);

export async function POST(
  request: NextRequest,
  props: { params: Promise<{ action: string }> }
) {
  const { action } = await props.params;
  if (!accountEnabled() || !Object.hasOwn(actions, action))
    return accountError(404);
  if (!validAccountWrite(request)) return accountError(403, "FORBIDDEN");
  const input = await readAccountInput(request, 4096).catch(() =>
    accountError(400, "INVALID_INPUT")
  );
  if (input instanceof NextResponse) return input;
  if (
    Object.keys(input).length !== actions[action].length ||
    !actions[action].every(
      (key) => typeof input[key] === (key === "consent" ? "boolean" : "string")
    )
  ) {
    return accountError(400, "INVALID_INPUT");
  }

  const auth = prepareAuth(request, action);
  try {
    const result = await accountApi(
      request,
      "auth/" + action,
      input,
      auth.proof
    );
    const body = await result.json();
    if (!result.ok) {
      return errors.has(body?.error)
        ? accountError(result.status, body.error)
        : accountError(503);
    }
    const challenge = ["register", "resend", "forgot", "changeEmail"].includes(
      action
    );
    const authenticated = action === "login" || action === "confirm";
    if (
      challenge
        ? typeof body?.requestId !== "string" ||
          !/^[a-f0-9]{64}$/.test(body.requestId)
        : body?.authenticated !== authenticated
    )
      return accountError(503);
    const response = privateJson(
      challenge ? { requestId: body.requestId } : { authenticated }
    );
    auth.commit(response);
    return response;
  } catch {
    return accountError(503);
  }
}
