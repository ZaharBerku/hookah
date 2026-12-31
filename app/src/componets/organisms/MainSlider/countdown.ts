export const SWIPE_SALE_ENDS_AT = Date.parse("2027-02-01T00:00:00+02:00");

export interface TimeLeft {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

type Clock = Pick<DateConstructor, "now"> &
  Pick<typeof globalThis, "setInterval" | "clearInterval">;

export const timeLeft = (endsAt: number, now: number): TimeLeft | null => {
  const total = Math.ceil((endsAt - now) / 1000);
  if (total <= 0) return null;
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60
  };
};

export const runCountdown = (
  endsAt: number,
  report: (left: TimeLeft | null) => void,
  clock: Clock = {
    now: Date.now,
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis)
  }
) => {
  let id: ReturnType<Clock["setInterval"]> | undefined;
  const stop = () => {
    if (id === undefined) return;
    clock.clearInterval(id);
    id = undefined;
  };
  const tick = () => {
    const left = timeLeft(endsAt, clock.now());
    if (!left) stop();
    report(left);
  };
  const first = timeLeft(endsAt, clock.now());
  if (first) id = clock.setInterval(tick, 1000);
  report(first);
  return stop;
};
