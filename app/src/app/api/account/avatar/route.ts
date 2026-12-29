import { type NextRequest, NextResponse } from "next/server";

import {
  accountError,
  accountFields,
  accountOperation,
  privateJson
} from "@/lib/accountApi";

// 160 KiB of image in base64 and the fields around it.
const MAX_UPLOAD = 220 * 1024;
const errors = [
  "INVALID_INPUT",
  "INVALID_IMAGE",
  "STALE_AVATAR",
  "SESSION_CHANGED",
  "RATE_LIMITED"
];

const isVersion = (value: unknown) =>
  typeof value === "string" && /^[a-f0-9]{32}$/.test(value);

export const GET = (request: NextRequest) =>
  accountOperation(request, "avatar/read", {
    input: async ({ nextUrl: { searchParams } }) => {
      const version = searchParams.get("v");
      return searchParams.size === 1 && isVersion(version)
        ? { version }
        : accountError(400, "INVALID_INPUT");
    },
    errors: ["NO_AVATAR"],
    present: (body: any) =>
      typeof body?.image === "string"
        ? new NextResponse(Buffer.from(body.image, "base64"), {
            headers: {
              "Content-Type": "image/webp",
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
              "Cross-Origin-Resource-Policy": "same-origin"
            }
          })
        : accountError(503)
  });

export const PUT = (request: NextRequest) =>
  accountOperation(request, "avatar/put", {
    input: accountFields(
      ["sessionVersion", "expectedRevision", "image"],
      MAX_UPLOAD
    ),
    errors,
    present: (body: any) =>
      isVersion(body?.avatarVersion)
        ? privateJson({ avatarVersion: body.avatarVersion })
        : accountError(503)
  });

export const DELETE = (request: NextRequest) =>
  accountOperation(request, "avatar/remove", {
    input: accountFields(["sessionVersion", "expectedRevision"], 1024),
    errors,
    present: (body: any) =>
      body?.avatarVersion === null
        ? privateJson({ avatarVersion: null })
        : accountError(503)
  });
