export const prerequisites = Object.freeze({
  flask: null,
  stem: "flask",
  tray: "stem",
  bowl: "tray",
  hose: "stem",
  tip: "hose"
});
export const pieces = Object.keys(prerequisites);
export const penaltyMs = 2000;

export function newBuild() {
  return {
    placed: new Set(),
    mistakes: 0,
    started: null,
    held: null,
    duration: 0,
    done: false
  };
}

export function elapsed(game, now) {
  return (
    game.duration +
    (game.started === null ? 0 : Math.max(0, now - game.started)) +
    game.mistakes * penaltyMs
  );
}
export function pause(game, now) {
  if (game.started === null) return;
  game.duration += Math.max(0, now - game.started);
  game.started = null;
  game.held = now;
}
export function resume(game, now) {
  if (game.held === null || game.done) return;
  game.held = null;
  game.started = now;
}
export function nextPiece(game) {
  return pieces.find(
    (id) =>
      !game.placed.has(id) &&
      (!prerequisites[id] || game.placed.has(prerequisites[id]))
  );
}
export function place(game, id, now) {
  if (
    game.done ||
    game.held !== null ||
    !pieces.includes(id) ||
    game.placed.has(id)
  )
    return { type: "ignore" };
  game.started ??= now;
  const required = prerequisites[id];
  if (required && !game.placed.has(required)) {
    game.mistakes++;
    return { type: "blocked", required };
  }
  game.placed.add(id);
  if (game.placed.size === pieces.length) {
    game.duration += Math.max(0, now - game.started);
    game.started = null;
    game.done = true;
    return { type: "complete", ms: elapsed(game, now) };
  }
  return { type: "fitted" };
}

export function formatTime(ms) {
  const tenths = Math.floor(ms / 100);
  const minutes = String(Math.floor(tenths / 600)).padStart(2, "0");
  const seconds = String(Math.floor(tenths / 10) % 60).padStart(2, "0");
  return minutes + ":" + seconds + "." + (tenths % 10);
}

export function shuffled(order, random = Math.random) {
  const result = order.slice();
  for (let i = result.length - 1; i > 0; --i) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  if (result.every((id, i) => id === order[i])) result.push(result.shift());
  return result;
}
