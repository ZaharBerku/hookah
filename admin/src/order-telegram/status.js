"use strict";

const { EMOJI_BY_STATUS, STATUS_BY_EMOJI } = require("./texts");

const HEADER_MAX = 120;
const SEPARATOR = " · ";
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Kyiv",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function parseStatusComment(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  for (const emoji of Object.keys(STATUS_BY_EMOJI)) {
    if (trimmed.startsWith(emoji)) return STATUS_BY_EMOJI[emoji];
  }
  return null;
}

function formatTime(at) {
  const parts = Object.fromEntries(timeFormat.formatToParts(at).map((part) => [part.type, part.value]));
  return `${parts.day}.${parts.month} ${parts.hour}:${parts.minute}`;
}

function escapeWithin(text, limit) {
  let result = "";
  for (const char of text) {
    const next = result + (ESCAPES[char] ?? char);
    if (next.length > limit) break;
    result = next;
  }
  return result;
}

function formatHeader({ status, by = null, at = null }) {
  const head = `${EMOJI_BY_STATUS[status]} ${status}`;
  if (!by && !at) return head;
  const time = at ? `${SEPARATOR}${formatTime(at)}` : "";
  if (!by) return head + time;
  const room = HEADER_MAX - head.length - SEPARATOR.length - time.length;
  return `${head}${SEPARATOR}${escapeWithin(by, Math.max(room, 0))}${time}`;
}

function replaceHeader(text, header) {
  const newline = text.indexOf("\n");
  return newline === -1 ? header : header + text.slice(newline);
}

module.exports = { HEADER_MAX, parseStatusComment, formatHeader, formatTime, replaceHeader };
