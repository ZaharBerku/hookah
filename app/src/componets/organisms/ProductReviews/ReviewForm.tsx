"use client";

import { Button } from "@/componets/atoms/Button";
import { Field } from "@/componets/atoms/Field";
import { FieldFormat } from "@/componets/atoms/FieldFormat";
import { Label } from "@/componets/atoms/Label";
import { StarIcon } from "@/componets/atoms/Stars";
import { Typography } from "@/componets/atoms/Typography";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import {
  type Dispatch,
  type FC,
  type FormEvent,
  useEffect,
  useId,
  useRef,
  useState
} from "react";

import {
  UA_PHONE_FORMAT,
  UA_PHONE_REGEX,
  normalizeUaPhoneDigits
} from "@/lib/phone";
import {
  type ProductReview,
  type ReviewErrorKey,
  reviewErrorKey
} from "@/utils/catalog/reviews";

const TEXT_MAX = 1000;
const NAME_MAX = 50;
const RATINGS = [1, 2, 3, 4, 5];

type Values = {
  firstName: string;
  lastName: string;
  phone: string;
  rating: number;
  text: string;
  topic: string;
};

type FieldName = keyof Values;

const EMPTY: Values = {
  firstName: "",
  lastName: "",
  phone: "",
  rating: 0,
  text: "",
  topic: ""
};

const CHECKED_FIELDS: FieldName[] = [
  "firstName",
  "lastName",
  "phone",
  "rating"
];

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

export const RatingStar: FC<{ filled: boolean; invalid: boolean }> = ({
  filled,
  invalid
}) => (
  <StarIcon
    size={32}
    fill={filled ? "currentColor" : "none"}
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinejoin="round"
    className={clsx(
      "rounded transition-[color,transform] duration-150 ease-out active:scale-90 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-primary-text",
      filled
        ? "text-primary stroke-primary-text"
        : invalid
          ? "text-accent-content"
          : "text-muted"
    )}
  />
);

export const SubmitButton: FC<{ sending: boolean }> = ({ sending }) => {
  const t = useTranslations("Reviews");
  return (
    <Button
      type="submit"
      aria-disabled={sending || undefined}
      className={clsx(
        "px-6 font-bold transition-transform duration-150 md:w-fit",
        sending
          ? "cursor-wait !border-primary-base !bg-primary-base !bg-gradient-primary-disabled !text-white"
          : "active:scale-[0.97]"
      )}
      full
    >
      {t(sending ? "sending" : "submit")}
    </Button>
  );
};

interface ReviewFormProps {
  odId: number;
  onSubmitted: Dispatch<ProductReview | undefined>;
  autoFocus?: boolean;
}

const ReviewForm: FC<ReviewFormProps> = ({
  odId,
  onSubmitted,
  autoFocus = false
}) => {
  const t = useTranslations("Reviews");
  const baseId = useId();
  const [values, setValues] = useState<Values>(EMPTY);
  const [hoverRating, setHoverRating] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<ReviewErrorKey | null>(null);
  const [errorShown, setErrorShown] = useState(0);
  const [invalid, setInvalid] = useState<FieldName[]>([]);
  const [sent, setSent] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const thanksRef = useRef<HTMLParagraphElement>(null);
  const focusField = useRef<FieldName | null>(null);
  const sendingNow = useRef(false);

  useEffect(() => {
    if (sent) thanksRef.current?.focus();
  }, [sent]);

  useEffect(() => {
    if (!errorShown) return;
    const name = focusField.current;
    const control = name ? formRef.current?.elements.namedItem(name) : null;
    const target =
      control instanceof RadioNodeList
        ? (control[0] as HTMLElement | undefined)
        : (control as HTMLElement | null | undefined);
    (target ?? errorRef.current)?.focus();
  }, [errorShown]);

  const showError = (key: ReviewErrorKey, fields: FieldName[] = []) => {
    setInvalid(fields);
    focusField.current =
      CHECKED_FIELDS.find((field) => fields.includes(field)) ?? null;
    setError(key);
    setErrorShown((count) => count + 1);
  };

  const update = (field: FieldName, value: string | number) => {
    if (sendingNow.current) return;
    setValues((current) => ({ ...current, [field]: value }));
    setInvalid((current) => current.filter((item) => item !== field));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sendingNow.current) return;
    setError(null);
    const wrong = invalidFields(values);
    if (wrong.length) {
      showError("errorInvalid", wrong);
      return;
    }
    sendingNow.current = true;
    setSending(true);
    let result: { ok: boolean; review?: ProductReview } | ReviewErrorKey;
    let rejected: FieldName[] = [];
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
          topic: values.topic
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
        result = reviewErrorKey(code, response.status);
        if (code === "INVALID" && Array.isArray(body?.fields)) {
          rejected = body.fields.filter((field: unknown): field is FieldName =>
            Object.prototype.hasOwnProperty.call(EMPTY, String(field))
          );
        }
      }
    } catch {
      result = "errorFailed";
    }
    sendingNow.current = false;
    setSending(false);
    if (typeof result === "string") {
      showError(result, rejected);
      return;
    }
    setValues(EMPTY);
    setSent(true);
    onSubmitted(result.review);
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
  const shownRating = (!sending && hoverRating) || values.rating;

  return (
    <form
      ref={formRef}
      method="post"
      noValidate
      onSubmit={handleSubmit}
      aria-labelledby={titleId}
      aria-describedby={noteId}
      aria-busy={sending || undefined}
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

      <div
        className={clsx(
          "grid grid-cols-1 gap-4 transition-opacity duration-150 md:grid-cols-2",
          { "opacity-60": sending }
        )}
      >
        <Field
          name="firstName"
          label={t("firstName")}
          autoComplete="given-name"
          autoFocus={autoFocus}
          readOnly={sending}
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
          readOnly={sending}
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
          readOnly={sending}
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
                className={clsx("p-1", { "cursor-pointer": !sending })}
                onMouseEnter={
                  sending ? undefined : () => setHoverRating(rating)
                }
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
                <RatingStar
                  filled={rating <= shownRating}
                  invalid={isInvalid("rating")}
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
            readOnly={sending}
            value={values.text}
            onChange={(event) => update("text", event.target.value)}
            className="w-full resize-y rounded-md border border-secondary bg-white px-4 py-3 text-black outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-text"
          />
        </div>
        <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px">
          <input
            type="text"
            name="topic"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            value={values.topic}
            onChange={(event) => update("topic", event.target.value)}
          />
        </div>
      </div>

      {error && (
        <p
          key={errorShown}
          ref={errorRef}
          id={errorId}
          role="alert"
          tabIndex={-1}
          className="rounded-lg bg-secondary-content px-4 py-3 text-sm text-accent-content outline-none"
        >
          {t(error)}
        </p>
      )}

      <div className="flex flex-col gap-3">
        <p className="text-xs text-muted">{t("consent")}</p>
        <SubmitButton sending={sending} />
      </div>
    </form>
  );
};

export { ReviewForm };
