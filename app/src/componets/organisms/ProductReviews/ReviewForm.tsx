"use client";

import { Button } from "@/componets/atoms/Button";
import { Field } from "@/componets/atoms/Field";
import { FieldFormat } from "@/componets/atoms/FieldFormat";
import { Label } from "@/componets/atoms/Label";
import { StarIcon } from "@/componets/atoms/Stars";
import { Typography } from "@/componets/atoms/Typography";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import { type FC, type FormEvent, useId, useRef, useState } from "react";

import {
  UA_PHONE_FORMAT,
  UA_PHONE_REGEX,
  normalizeUaPhoneDigits
} from "@/lib/phone";
import type { ProductReview } from "@/utils/catalog/reviews";

const TEXT_MAX = 1000;
const NAME_MAX = 50;
const RATINGS = [1, 2, 3, 4, 5];

type Values = {
  firstName: string;
  lastName: string;
  phone: string;
  rating: number;
  text: string;
  website: string;
};

type FieldName = keyof Values;

const EMPTY: Values = {
  firstName: "",
  lastName: "",
  phone: "",
  rating: 0,
  text: "",
  website: ""
};

const ERROR_KEYS = {
  INVALID: "errorInvalid",
  NO_ORDER: "errorNoOrder",
  DUPLICATE: "errorDuplicate",
  TOO_MANY: "errorTooMany"
} as const;

type ErrorKey = (typeof ERROR_KEYS)[keyof typeof ERROR_KEYS] | "errorFailed";

const invalidFields = (values: Values): FieldName[] => {
  const fields: FieldName[] = [];
  if (!values.firstName.trim()) fields.push("firstName");
  if (!values.lastName.trim()) fields.push("lastName");
  if (!UA_PHONE_REGEX.test(values.phone)) fields.push("phone");
  if (!RATINGS.includes(values.rating)) fields.push("rating");
  return fields;
};

const isReview = (value: any): value is ProductReview =>
  typeof value?.id === "string" &&
  typeof value.rating === "number" &&
  typeof value.firstName === "string" &&
  typeof value.lastName === "string" &&
  typeof value.createdAt === "string";

interface ReviewFormProps {
  odId: number;
  onSubmitted: (review?: ProductReview) => void;
}

const ReviewForm: FC<ReviewFormProps> = ({ odId, onSubmitted }) => {
  const t = useTranslations("Reviews");
  const baseId = useId();
  const [values, setValues] = useState<Values>(EMPTY);
  const [hoverRating, setHoverRating] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [invalid, setInvalid] = useState<FieldName[]>([]);
  const [sent, setSent] = useState(false);
  const thanksRef = useRef<HTMLParagraphElement>(null);

  const update = (field: FieldName, value: string | number) => {
    setValues((current) => ({ ...current, [field]: value }));
    setInvalid((current) => current.filter((item) => item !== field));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending) return;
    setError(null);
    const wrong = invalidFields(values);
    if (wrong.length) {
      setInvalid(wrong);
      setError("errorInvalid");
      return;
    }
    setSending(true);
    let result: { ok: boolean; review?: ProductReview } | ErrorKey;
    try {
      const response = await fetch("/api/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          odId,
          firstName: values.firstName.trim(),
          lastName: values.lastName.trim(),
          phone: values.phone,
          rating: values.rating,
          text: values.text.trim() || null,
          website: values.website
        })
      });
      const body = await response.json().catch(() => null);
      if (response.ok && body?.ok) {
        result = {
          ok: true,
          review: isReview(body.review) ? body.review : undefined
        };
      } else {
        const code = body?.error;
        result = Object.prototype.hasOwnProperty.call(ERROR_KEYS, code)
          ? ERROR_KEYS[code as keyof typeof ERROR_KEYS]
          : "errorFailed";
        if (code === "INVALID" && Array.isArray(body?.fields)) {
          setInvalid(
            body.fields.filter((field: unknown): field is FieldName =>
              Object.prototype.hasOwnProperty.call(EMPTY, String(field))
            )
          );
        }
      }
    } catch {
      result = "errorFailed";
    }
    setSending(false);
    if (typeof result === "string") {
      setError(result);
      return;
    }
    setValues(EMPTY);
    setSent(true);
    onSubmitted(result.review);
    requestAnimationFrame(() => thanksRef.current?.focus());
  };

  if (sent) {
    return (
      <p
        ref={thanksRef}
        tabIndex={-1}
        role="status"
        className="rounded-lg bg-light-dark px-4 py-3 text-sm font-bold text-primary-green outline-none"
      >
        {t("thanks")}
      </p>
    );
  }

  const isInvalid = (field: FieldName) => invalid.includes(field);
  const fieldClasses = (field: FieldName) =>
    isInvalid(field) ? { containerInput: "!border-accent-content" } : {};
  const titleId = `${baseId}title`;
  const noteId = `${baseId}note`;
  const errorId = `${baseId}error`;
  const textId = `${baseId}text`;
  const shownRating = hoverRating || values.rating;

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      aria-labelledby={titleId}
      aria-describedby={noteId}
      className="relative flex flex-col gap-5 rounded-lg border border-light-dark-secondary p-4 md:p-6"
    >
      <div className="flex flex-col gap-2">
        <Typography
          id={titleId}
          tag="h2"
          className="!text-lg text-black font-bold"
          text={t("formTitle")}
        />
        <p id={noteId} className="text-sm text-secondary-base">
          {t("formNote")}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field
          name="firstName"
          label={t("firstName")}
          autoComplete="given-name"
          maxLength={NAME_MAX}
          value={values.firstName}
          onChange={(event) => update("firstName", event.target.value)}
          isError={isInvalid("firstName")}
          classes={fieldClasses("firstName")}
          aria-describedby={isInvalid("firstName") ? errorId : undefined}
          full
          isRequred
        />
        <Field
          name="lastName"
          label={t("lastName")}
          autoComplete="family-name"
          maxLength={NAME_MAX}
          value={values.lastName}
          onChange={(event) => update("lastName", event.target.value)}
          isError={isInvalid("lastName")}
          classes={fieldClasses("lastName")}
          aria-describedby={isInvalid("lastName") ? errorId : undefined}
          full
          isRequred
        />
        <FieldFormat
          name="phone"
          type="tel"
          label={t("phone")}
          autoComplete="tel"
          allowEmptyFormatting
          format={UA_PHONE_FORMAT}
          normalizeDigits={normalizeUaPhoneDigits}
          mask="_"
          value={values.phone}
          onChange={(event) => update("phone", event.target.value)}
          isError={isInvalid("phone")}
          classes={fieldClasses("phone")}
          aria-describedby={isInvalid("phone") ? errorId : undefined}
          full
          isRequred
        />
        <fieldset
          className="flex flex-col gap-2"
          aria-describedby={isInvalid("rating") ? errorId : undefined}
        >
          <legend
            className={clsx("mb-2 text-sm text-label", {
              "!text-accent-content": isInvalid("rating")
            })}
          >
            {t("rating")}*
          </legend>
          <div
            className="flex h-12 items-center"
            onMouseLeave={() => setHoverRating(0)}
          >
            {RATINGS.map((rating) => (
              <label
                key={rating}
                className="cursor-pointer p-1"
                onMouseEnter={() => setHoverRating(rating)}
              >
                <input
                  type="radio"
                  name="rating"
                  value={rating}
                  checked={values.rating === rating}
                  onChange={() => update("rating", rating)}
                  required
                  className="peer sr-only"
                />
                <span className="sr-only">{rating}</span>
                <StarIcon
                  size={32}
                  className={clsx(
                    "rounded transition-[color,transform] duration-150 ease-out active:scale-90 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-primary-text",
                    rating <= shownRating
                      ? "text-primary"
                      : isInvalid("rating")
                        ? "text-accent-content/40"
                        : "text-light-dark-accent"
                  )}
                />
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-col gap-2 md:col-span-2">
          <Label htmlFor={textId}>{t("text")}</Label>
          <textarea
            id={textId}
            name="text"
            rows={4}
            maxLength={TEXT_MAX}
            value={values.text}
            onChange={(event) => update("text", event.target.value)}
            className="w-full resize-y rounded-md border border-secondary bg-white px-4 py-3 text-black outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-text"
          />
        </div>
        <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px">
          <input
            type="text"
            name="website"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            value={values.website}
            onChange={(event) => update("website", event.target.value)}
          />
        </div>
      </div>

      {error && (
        <p
          id={errorId}
          role="alert"
          className="rounded-lg bg-secondary-content px-4 py-3 text-sm text-accent-content"
        >
          {t(error)}
        </p>
      )}

      <div className="flex flex-col gap-3">
        <p className="text-xs text-muted">{t("consent")}</p>
        <Button
          type="submit"
          disabled={sending}
          className="px-6 font-bold transition-transform duration-150 active:scale-[0.97] md:w-fit"
          full
        >
          {t("submit")}
        </Button>
      </div>
    </form>
  );
};

export { ReviewForm };
