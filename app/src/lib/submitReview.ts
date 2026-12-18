import { z } from "zod";

import { UA_PHONE_REGEX } from "@/lib/phone";
import type { RateLimitResult } from "@/lib/rateLimit";
import { MAX_REVIEW_OD_ID, type ProductReview } from "@/utils/catalog/reviews";

export const REVIEW_TEXT_MAX = 1000;
export const REVIEW_NAME_MAX = 50;

const name = z.string().trim().min(1).max(REVIEW_NAME_MAX);

const ReviewRequestSchema = z.object({
  odId: z.number().int().positive().max(MAX_REVIEW_OD_ID),
  firstName: name,
  lastName: name,
  phone: z.string().regex(UA_PHONE_REGEX),
  rating: z.number().int().min(1).max(5),
  text: z.string().max(REVIEW_TEXT_MAX).nullish()
});

const FIELDS = new Set(Object.keys(ReviewRequestSchema.shape));

export type ReviewInput = {
  odId: number;
  firstName: string;
  lastName: string;
  phone: string;
  rating: number;
  text?: string;
};

export type ReviewDeps = {
  send: (input: ReviewInput) => Promise<{ status: number; body: any }>;
  rateLimit: () => RateLimitResult;
};

export type SubmitReviewResult = {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
};

const fail = (
  status: number,
  error: string,
  extra: Record<string, unknown> = {}
): SubmitReviewResult => ({ status, body: { error, ...extra } });

const invalid = (fields: string[] = []) => fail(400, "INVALID", { fields });

const knownFields = (fields: unknown[]) =>
  Array.from(
    new Set(
      fields.filter(
        (field): field is string =>
          typeof field === "string" && FIELDS.has(field)
      )
    )
  );

const CMS_ERRORS: Record<number, [number, string]> = {
  403: [403, "NO_ORDER"],
  404: [404, "PRODUCT_NOT_FOUND"],
  409: [409, "DUPLICATE"],
  429: [429, "TOO_MANY"]
};

const publicReview = (review: any): ProductReview | undefined => {
  if (!review || typeof review !== "object") return;
  const { id, rating, text = null, firstName, lastName, createdAt } = review;
  if (
    (typeof id !== "string" && typeof id !== "number") ||
    typeof rating !== "number" ||
    (text !== null && typeof text !== "string") ||
    typeof firstName !== "string" ||
    typeof lastName !== "string" ||
    typeof createdAt !== "string"
  ) {
    return;
  }
  return { id: String(id), rating, text, firstName, lastName, createdAt };
};

export const submitReview = async (
  rawBody: string | null,
  deps: ReviewDeps
): Promise<SubmitReviewResult> => {
  if (rawBody === null) return invalid();
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return invalid();
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return invalid();
  }

  const { topic } = body as { topic?: unknown };
  if (topic !== undefined && topic !== null && topic !== "") {
    return { status: 200, body: { ok: true } };
  }

  const slot = deps.rateLimit();
  if (!slot.allowed) {
    return {
      ...fail(429, "TOO_MANY"),
      headers: { "Retry-After": String(slot.retryAfterSeconds) }
    };
  }

  const parsed = ReviewRequestSchema.safeParse(body);
  if (!parsed.success) {
    slot.release();
    return invalid(knownFields(parsed.error.issues.map(({ path }) => path[0])));
  }
  const { text, ...fields } = parsed.data;

  let answer: { status: number; body: any };
  try {
    answer = await deps.send({ ...fields, ...(text != null && { text }) });
  } catch (error) {
    const reason = error instanceof Error ? error.name : "UNKNOWN";
    console.error("Review submission failed", { reason });
    return reason === "TimeoutError"
      ? fail(504, "TIMEOUT")
      : fail(502, "FAILED");
  }

  if (answer.status === 201) {
    const review = publicReview(answer.body?.review);
    if (!review) console.error("Review created with an unexpected answer");
    return { status: 200, body: { ok: true, ...(review && { review }) } };
  }
  if (answer.status === 400) {
    const reported = answer.body?.fields;
    return invalid(Array.isArray(reported) ? knownFields(reported) : []);
  }
  const mapped = CMS_ERRORS[answer.status];
  if (mapped) return fail(...mapped);

  console.error("Review submission failed", { status: answer.status });
  return fail(502, "FAILED");
};
