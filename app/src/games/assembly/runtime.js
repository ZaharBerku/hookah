import {
  newBuild,
  elapsed,
  formatTime,
  nextPiece,
  pieces,
  pause,
  resume,
  place,
  shuffled
} from "./assembly.mjs";

export function mountGame(root, ui) {
  const controller = new AbortController();
  const { signal } = controller;
  const $ = (id) => root.querySelector("#assembly-" + id);
  const svgNS = "http://www.w3.org/2000/svg";
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const initialMessage = ui.message;
  const personalKey = "hookah-store:assembly:record:v1";
  const boxes = {
    flask: [124, 467, 272, 280],
    stem: [168, 202, 179, 495],
    tray: [138, 176, 244, 60],
    bowl: [185, 32, 150, 182],
    hose: [306, 389, 274, 347],
    tip: [441, 187, 118, 310]
  };
  const orderAtStart = ["bowl", "flask", "hose", "stem", "tray", "tip"];
  const piecesById = new Map();
  const hues = [0, 75, 155, 219, 295];
  let order = orderAtStart;
  let game = newBuild();
  let personalBest = Infinity;
  let timer = 0;
  let messageTimer = 0;
  let drag = null;
  let audioContext = null;
  let activeSound = false;
  let round = 0;
  let suppressClick = null;

  try {
    const saved = Number(localStorage.getItem(personalKey));
    if (Number.isFinite(saved) && saved > 0) personalBest = saved;
  } catch {
    personalBest = Infinity;
  }
  function sound(type) {
    if (!activeSound || audioContext?.state !== "running") return;
    const now = audioContext.currentTime;
    const tone = audioContext.createOscillator();
    const gain = audioContext.createGain();
    const fail = type === "blocked";
    tone.type = fail ? "triangle" : "sine";
    const duration = type === "complete" ? 0.35 : fail ? 0.13 : 0.105;
    const pitch = type === "complete" ? 1380 : fail ? 180 : 1040;
    tone.frequency.setValueAtTime(pitch, now);
    tone.frequency.exponentialRampToValueAtTime(
      fail ? 77 : pitch * 0.62,
      now + duration
    );
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.09, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    tone.connect(gain).connect(audioContext.destination);
    tone.start(now);
    tone.stop(now + duration);
  }
  $("audio").addEventListener(
    "click",
    async () => {
      try {
        audioContext ??= new (window.AudioContext ||
          window.webkitAudioContext)();
        if (!activeSound) await audioContext.resume();
        else await audioContext.suspend();
        if (signal.aborted) return;
        activeSound = audioContext.state === "running";
        $("audio").setAttribute("aria-pressed", String(activeSound));
        sound("fitted");
      } catch {
        if (!signal.aborted) $("audio").disabled = true;
      }
    },
    { signal }
  );
  function tick() {
    const output = formatTime(elapsed(game, performance.now()));
    if ($("time").textContent !== output) $("time").textContent = output;
  }
  function updateTimer() {
    clearInterval(timer);
    tick();
    if (game.started !== null) timer = setInterval(tick, 50);
  }
  function show(text, tone = "", duration = 0) {
    clearTimeout(messageTimer);
    $("copy").dataset.tone = tone;
    $("message").textContent = text;
    if (duration)
      messageTimer = setTimeout(() => {
        if (!game.done) show(game.placed.size ? ui.more : initialMessage);
      }, duration);
  }
  function markProgress() {
    const count = game.placed.size;
    $("count").textContent = count;
    const progress = root.querySelector(".progress");
    progress.setAttribute("aria-valuenow", String(count));
    [...progress.querySelectorAll("i")].forEach((p, index) =>
      p.classList.toggle("on", index < count)
    );
    if (isFinite(personalBest))
      $("best").textContent = formatTime(personalBest);
  }
  function animate(element, keyframes, duration) {
    if (!reduced.matches && element.animate)
      element.animate(keyframes, {
        duration,
        easing: "cubic-bezier(.18,.76,.29,1)"
      });
  }

  function highlight(id) {
    for (const [key, part] of piecesById) {
      part.card.classList.toggle("highlight", key === id);
      part.layer.classList.toggle("highlight", key === id);
    }
  }
  function hint() {
    const key = nextPiece(game);
    if (!key) return;
    const { card } = piecesById.get(key);
    highlight(key);
    show(ui.hints[key], "tip");
    animate(card, [{ scale: "1" }, { scale: "1.05" }, { scale: "1" }], 500);
  }
  function setHue(piece, index) {
    piece.hue = index % hues.length;
    const style = "hue-rotate(" + hues[piece.hue] + "deg)";
    piece.shape.style.filter = style;
    piece.preview.style.filter = style;
  }
  function repaint(piece) {
    setHue(piece, piece.hue + 1);
    animate(
      piece.layer,
      [{ scale: ".95" }, { scale: "1.04" }, { scale: "1" }],
      310
    );
    sound("fitted");
  }
  function celebrate() {
    if (reduced.matches) return;

    const colors = ["#f57906", "#1c1c21", "#ffbe65", "#c1c1c1"];
    for (let i = 0; i < 48; i++) {
      const dot = document.createElement("i");
      dot.className = "confetti";
      dot.style.cssText =
        "left:" +
        (i % 2 ? 25 : 75) +
        "%;top:62%;width:5px;height:10px;color:" +
        colors[i % 4];
      root.append(dot);
      const x = (Math.random() - 0.5) * 70;
      const y = -(Math.random() * 32 + 15);
      const a = dot.animate(
        [
          { opacity: 0 },
          { opacity: 1, offset: 0.1 },
          {
            transform:
              "translate(" + x * 0.47 + "vw," + y + "vh) rotate(290deg)",
            offset: 0.4
          },
          {
            opacity: 0,
            transform: "translate(" + x + "vw,45vh) rotate(760deg)"
          }
        ],
        { duration: 1050 + Math.random() * 820, easing: "ease-out" }
      );
      a.onfinish = () => dot.remove();
    }
  }
  function finish(ms) {
    const record = ms < personalBest;
    if (record) {
      personalBest = ms;
      try {
        localStorage.setItem(personalKey, String(ms));
      } catch {
        /* Storage can be disabled. */
      }
    }
    root.classList.add("finished");
    $("model").setAttribute("aria-label", ui.assembled);
    $("hint").hidden = true;
    $("touch").setAttribute("hidden", "");
    $("again").hidden = false;
    $("headline").hidden = false;
    $("headline").textContent =
      (record ? ui.record : ui.done) + " " + formatTime(ms);
    show(ui.palette);
    for (const [id, p] of piecesById) {
      p.card.disabled = false;
      p.card.setAttribute("aria-label", ui.color + " · " + ui.labels[id]);
      p.card
        .querySelector(".badge use")
        .setAttribute("href", "#assembly-palette");
      p.layer.style.pointerEvents = "visiblePainted";
      p.layer.style.cursor = "pointer";
    }
    celebrate();
  }
  function targetBox(id) {
    const [x, y, w, h] = boxes[id];
    const parent = $("layers").getBoundingClientRect();
    const scale = Math.min(parent.width / 600, parent.height / 760);
    const left = parent.left + (parent.width - scale * 600) / 2;
    const top = parent.top + (parent.height - scale * 760) / 2;
    return {
      x: left + x * scale,
      y: top + y * scale,
      w: w * scale,
      h: h * scale
    };
  }
  function closeEnough(id, x, y) {
    const r = targetBox(id);
    const margin = Math.max(26, Math.min(48, r.w * 0.32));
    return (
      x >= r.x - margin &&
      x <= r.x + r.w + margin &&
      y >= r.y - margin &&
      y <= r.y + r.h + margin
    );
  }
  function connect(id, origin) {
    const p = piecesById.get(id);
    if (game.done) {
      repaint(p);
      return;
    }
    const keyboard =
      p.card === document.activeElement && p.card.matches(":focus-visible");
    const result = place(game, id, performance.now());
    if (result.type === "ignore") return;
    updateTimer();
    highlight(null);
    sound(result.type);
    if (result.type === "blocked") {
      show(ui.requires[id] + ui.penalty, "error", 1950);
      animate(
        p.card,
        [0, -9, 8, -6, 4, 0].map((x) => ({
          transform: "translateX(" + x + "px)"
        })),
        360
      );
      animate(
        $("time"),
        [
          { color: "#ff6683", scale: "1.2" },
          { color: "#fff", scale: "1" }
        ],
        720
      );
      return;
    }
    const box = targetBox(id);
    const start = origin ?? p.preview.getBoundingClientRect();
    const dx = start.left + start.width / 2 - box.x - box.w / 2;
    const dy = start.top + start.height / 2 - box.y - box.h / 2;
    const k = Math.min(
      1.2,
      Math.max(0.19, Math.min(start.width / box.w, start.height / box.h))
    );
    p.layer.classList.replace("ghost", "fitted");
    p.card.classList.add("placed");
    p.card.disabled = true;
    p.card.setAttribute("aria-label", ui.labels[id] + " · " + ui.installed);
    animate(
      p.layer,
      [
        { translate: dx + "px " + dy + "px", scale: String(k), opacity: 0.6 },
        { scale: "1.06", translate: "0 0", opacity: 1, offset: 0.8 },
        { scale: "1", translate: "0 0" }
      ],
      origin ? 210 : 365
    );
    if (result.type === "complete") finish(result.ms);
    else show(ui.labels[id] + " · " + ui.fit, "good", 950);
    markProgress();
    if (keyboard) {
      const pos = order.indexOf(id);
      const next = [...order.slice(pos + 1), ...order.slice(0, pos)].find(
        (k) => !game.placed.has(k)
      );
      (game.done ? $("again") : piecesById.get(next).card).focus({
        preventScroll: true
      });
    }
  }
  function cancelDrag() {
    if (!drag) return;
    const { id, button, pointer, clone } = drag;
    drag = null;
    if (button.hasPointerCapture(pointer))
      button.releasePointerCapture(pointer);
    button.classList.remove("drag-origin");
    clone?.remove();
    if (clone) {
      suppressClick = id;
      highlight(null);
    }
  }
  function onPointerDown(e, id) {
    if (drag || !e.isPrimary || e.button !== 0) return;
    suppressClick = null;
    if (game.done) return;
    const button = e.currentTarget;
    drag = { id, button, pointer: e.pointerId, x: e.clientX, y: e.clientY };
    button.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e) {
    if (!drag || drag.pointer !== e.pointerId) return;
    const { id, x, y, button } = drag;
    if (!drag.clone) {
      if (Math.hypot(e.clientX - x, e.clientY - y) < 7) return;
      const clone = piecesById.get(id).preview.cloneNode(true);
      clone.setAttribute("class", "drag-image");
      const box = targetBox(id);
      const scale = Math.min(
        1.05,
        Math.max(108, window.innerHeight * 0.22) / Math.max(box.h, box.w)
      );
      clone.style.width = box.w * scale + "px";
      clone.style.height = box.h * scale + "px";
      button.classList.add("drag-origin");
      root.appendChild(clone);
      drag.clone = clone;
      highlight(id);
    }
    drag.clone.style.left = e.clientX + "px";
    drag.clone.style.top = e.clientY + "px";
    drag.clone.style.opacity = closeEnough(id, e.clientX, e.clientY)
      ? "1"
      : ".83";
  }
  function onPointerUp(e) {
    if (!drag || e.pointerId !== drag.pointer) return;
    const { id, clone } = drag;
    const rect = clone?.getBoundingClientRect();
    cancelDrag();
    if (!clone) return;
    if (closeEnough(id, e.clientX, e.clientY)) connect(id, rect);
    else show(ui.drop, "tip", 1550);
  }
  function makeParts() {
    for (const id of pieces) {
      const layer = document.createElementNS(svgNS, "g");
      layer.classList.add("part-layer", "ghost");
      layer.style.transformBox = "fill-box";
      layer.style.transformOrigin = "center";
      layer.dataset.part = id;
      const shape = document.createElementNS(svgNS, "use");
      const ref = "/games/assembly/pieces.svg#" + id;
      shape.setAttribute("href", ref);
      layer.append(shape);
      layer.addEventListener("click", () => {
        if (game.done) repaint(piecesById.get(id));
      });
      $("layers").append(layer);
      const card = $("part").firstElementChild.cloneNode(true);
      card.dataset.part = id;
      card.querySelector(".label").textContent = ui.labels[id];
      const preview = card.querySelector(".piece-art");
      preview.setAttribute("viewBox", boxes[id].join(" "));
      preview.querySelector("use").setAttribute("href", ref);
      piecesById.set(id, { card, layer, shape, preview, hue: 0 });
      card.addEventListener("click", (e) => {
        if (e.detail && suppressClick === id) return;
        if (!drag) connect(id);
      });
      card.addEventListener("pointerdown", (e) => onPointerDown(e, id), {
        signal
      });
      card.addEventListener("pointermove", onPointerMove, { signal });
      card.addEventListener("pointerup", onPointerUp, { signal });
      for (const type of ["lostpointercapture", "pointercancel"])
        card.addEventListener(type, (e) => {
          if (drag?.pointer === e.pointerId) cancelDrag();
        });
    }
  }
  function reset(shuffle = true) {
    cancelDrag();
    game = newBuild();
    if (shuffle) {
      round++;
      order = shuffled(order);
    }
    suppressClick = null;
    root.classList.remove("finished");
    $("model").setAttribute("aria-label", ui.outline);
    $("hint").hidden = false;
    $("again").hidden = true;
    $("headline").hidden = true;
    $("touch").removeAttribute("hidden");
    for (const dot of root.querySelectorAll(".confetti")) dot.remove();
    highlight(null);
    for (const id of order) {
      const p = piecesById.get(id);
      for (const a of p.layer.getAnimations()) a.cancel();
      p.layer.setAttribute("class", "part-layer ghost");
      p.layer.style.pointerEvents = "";
      p.layer.style.cursor = "";
      p.card.disabled = false;
      p.card.classList.remove("placed");
      p.card.removeAttribute("aria-label");
      p.card
        .querySelector(".badge use")
        .setAttribute("href", "#assembly-check");
      setHue(p, round);
      $("parts").appendChild(p.card);
    }
    show(initialMessage);
    markProgress();
    updateTimer();
  }
  function syncPause() {
    if ($("rules").open || document.hidden) {
      cancelDrag();
      pause(game, performance.now());
    } else resume(game, performance.now());
    updateTimer();
  }
  $("help").addEventListener(
    "click",
    () => {
      $("rules").showModal();
      syncPause();
    },
    { signal }
  );
  $("rules")
    .querySelector(".close")
    .addEventListener("click", () => $("rules").close(), { signal });
  $("resume").addEventListener("click", () => $("rules").close(), { signal });
  $("rules").addEventListener("close", syncPause, { signal });
  $("hint").addEventListener("click", hint, { signal });
  $("again").addEventListener(
    "click",
    () => {
      const keyboard = $("again").matches(":focus-visible");
      reset();
      if (keyboard)
        piecesById.get(order[0]).card.focus({ preventScroll: true });
    },
    { signal }
  );
  $("reset").addEventListener("click", () => reset(), { signal });
  document.addEventListener("visibilitychange", syncPause, { signal });
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") cancelDrag();
    },
    { signal }
  );
  window.addEventListener("blur", cancelDrag, { signal });
  window.addEventListener("resize", cancelDrag, { signal });
  makeParts();
  $("audio").setAttribute("aria-pressed", "false");
  reset(false);

  return () => {
    controller.abort();
    clearInterval(timer);
    clearTimeout(messageTimer);
    cancelDrag();
    if (audioContext) void audioContext.close().catch(() => {});
    root
      .getAnimations({ subtree: true })
      .forEach((animation) => animation.cancel());
    root.querySelectorAll(".confetti").forEach((dot) => dot.remove());
    $("rules").close();
    $("parts").replaceChildren();
    $("layers").replaceChildren();
  };
}
