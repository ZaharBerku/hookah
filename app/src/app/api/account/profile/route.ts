import type { NextRequest } from "next/server";

import {
  accountError,
  accountFields,
  accountOperation,
  privateJson
} from "@/lib/accountApi";

const present = (body: any) =>
  typeof body?.sessionVersion === "string" &&
  typeof body.profile?.email === "string"
    ? privateJson({
        profile: body.profile,
        sessionVersion: body.sessionVersion
      })
    : accountError(503);

export const GET = (request: NextRequest) =>
  accountOperation(request, "profile/read", {
    input: async ({ nextUrl }) =>
      nextUrl.search ? accountError(400, "INVALID_INPUT") : {},
    errors: [],
    present
  });

export const PATCH = (request: NextRequest) =>
  accountOperation(request, "profile/update", {
    input: accountFields(["sessionVersion", "expectedRevision", "patch"], 8192),
    errors: [
      "INVALID_INPUT",
      "INVALID_NAME",
      "INVALID_LAST_NAME",
      "INVALID_PHONE",
      "INVALID_DELIVERY",
      "STALE_PROFILE",
      "SESSION_CHANGED"
    ],
    present
  });
