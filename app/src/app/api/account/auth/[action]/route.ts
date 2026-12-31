import { type NextRequest, NextResponse } from "next/server";

import {
  accountApi,
  accountEnabled,
  accountError,
  privateJson,
  readAccountInput,
  validAccountWrite
} from "@/lib/accountApi";
import { isLogout, prepareAuth } from "@/lib/accountSession";
import { revokeOrderSession } from "@/lib/orderPortal";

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
  "REGISTRATION_LOST",
  "RATE_LIMITED"
]);

export async function POST(
  request: NextRequest,
  props: { params: Promise<{ action: string }> }
) {
  const { action } = await props.params;
  const logout = isLogout(action);
  if ((!logout && !accountEnabled()) || !Object.hasOwn(actions, action))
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
  const failure = (status = 503, error = "UNAVAILABLE") => {
    const response = accountError(
      status,
      logout && error !== "SIGNED_OUT" ? "LOGOUT_UNCONFIRMED" : error
    );
    if (logout) auth.commit(response);
    return response;
  };
  if (action === "confirm" && !auth.proof.registrationDigest)
    return failure(409, "REGISTRATION_LOST");
  try {
    const [account, guest] = await Promise.allSettled([
      Promise.resolve().then(() =>
        accountApi(request, "auth/" + action, input, auth.proof)
      ),
      logout ? revokeOrderSession(request) : undefined
    ]);
    if (account.status === "rejected" || guest.status === "rejected")
      return failure();
    const result = account.value;
    const body = await result.json();
    if (!result.ok) {
      return errors.has(body?.error)
        ? failure(result.status, body.error)
        : failure();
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
      return failure();
    const response = privateJson(
      challenge ? { requestId: body.requestId } : { authenticated }
    );
    auth.commit(response);
    return response;
  } catch {
    return failure();
  }
}
