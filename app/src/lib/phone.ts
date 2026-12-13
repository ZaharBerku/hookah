export const UA_PHONE_FORMAT = "+380 ## ### ## ##";

export const UA_PHONE_REGEX = /^\+380\s[1-9]\d\s\d{3}\s\d{2}\s\d{2}$/;

const SUBSCRIBER_DIGITS = 9;

export const normalizeUaPhoneDigits = (input: string, atStart = true) => {
  let digits = input.replace(/\D/g, "");
  if (!atStart) return digits.slice(0, SUBSCRIBER_DIGITS);
  if (digits.length >= 12 && digits.startsWith("380")) {
    digits = digits.slice(3);
  } else if (digits.length === 11 && digits.startsWith("80")) {
    digits = digits.slice(2);
  }
  return digits.replace(/^0+/, "").slice(0, SUBSCRIBER_DIGITS);
};
