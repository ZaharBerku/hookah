"use strict";

const MAX_ATTEMPTS = 8;
const MAX_REDELIVERIES = 7;

const exhaustedAttempts = (row) => row.attempts >= MAX_ATTEMPTS;

const nextAttempt = (row, now, { open, seal }) => {
  if (row.ready_at <= now) return { attempts: row.attempts + 1 };
  // Early deliveries have their own budget in the sealed envelope, including across workers.
  const event = open(row);
  const redeliveries = (event.redeliveries ?? 0) + 1;
  if (redeliveries > MAX_REDELIVERIES) return;
  return { payload: seal(row.event_key, { ...event, redeliveries }) };
};

const retryAt = (row, now) => row.scheduledAt ?? now + 5000 * 2 ** (row.attempts - 1);

module.exports = { exhaustedAttempts, nextAttempt, retryAt };
