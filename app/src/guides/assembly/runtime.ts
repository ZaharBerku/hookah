import { defineMount } from "../mount";
import type content from "./uk.json";

const parts = [
  "shaft",
  "tray",
  "hose",
  "mouth",
  "seal",
  "bowl",
  "base"
] as const;
type Part = (typeof parts)[number];
type Drag = {
  pointer: number;
  node: SVGGElement;
  step: number;
  ratio: number;
  startX: number;
  startY: number;
  travel: number;
  moved: boolean;
};

// Zoom, insertion offsets, then the five left annotation baselines.
const poses = [
  [1, -141, -176, 52, -39, 41, -101, -199, -226, 52, 108, 162, 226, 479],
  [1.115, 0, -110, 52, -39, 41, -101, -126, -154, 72, 153, 204, 329, 462],
  [1.235, 0, 0, 52, -39, 41, -66, -61, -91, 95, 192, 251, 320, 456],
  [1.235, 0, 0, 0, 0, 0, -63, -61, -91, 95, 192, 251, 320, 456],
  [1.235, 0, 0, 0, 0, 0, 0, -61, -91, 95, 192, 251, 320, 456],
  [1.35, 0, 0, 0, 0, 0, 0, 0, -54, 99, 180, 248, 305, 447],
  [1.57, 0, 0, 0, 0, 0, 0, 0, 0, 89, 139, 209, 251, 425]
];
const targets = [
  [267, 410],
  [267, 323],
  [310, 389],
  [425, 431],
  [267, 311],
  [267, 310]
];
const vectors = [
  [0, 141],
  [0, 110],
  [-52, 39],
  [0, 63],
  [0, 61],
  [0, 54]
];
const slots = [[1], [2], [3, 4], [6], [7], [8]];

export const mount = defineMount((guide) => {
  const { root, strings, signal, onCleanup, bringIntoView } = guide;
  const find = <T extends Element = HTMLElement>(
    selector: string,
    parent: Element = root
  ): T => {
    const node = parent.querySelector<T>(selector);
    if (!node) throw new Error(`The guide has no ${selector}`);
    return node;
  };
  const list = <T extends Element = HTMLElement>(
    selector: string,
    count?: number
  ) => {
    const nodes = Array.from(root.querySelectorAll<T>(selector));
    if (!nodes.length || (count !== undefined && nodes.length !== count))
      throw new Error(`The guide has no complete ${selector} list`);
    return nodes;
  };
  const drawing = find<SVGSVGElement>("#model");
  const viewport = find("#viewport");
  const axis = find("#axis");
  const goal = find<SVGGElement>("#goal");
  const ring = find("#goal .signal");
  const simulator = find("#simulator");
  const hero = find(".hero");
  const liquid = list<SVGGElement>(".liquid");
  const progressBars = list(".progress i", 6);
  const amount = find("#amount");
  const counter = find("#counter");
  const title = find("#step-title");
  const description = find("#step-description");
  const hint = find("#hint");
  const message = find("#message");
  const messageText = find("#message span");
  const autoIcon = find("#auto use");
  const autoText = find("#auto span");
  for (const icon of ["play", "pause", "reset"]) find(`symbol#${icon}`);

  const build = find<HTMLButtonElement>("button#build-mode");
  const quiz = find<HTMLButtonElement>("button#quiz-mode");
  const auto = find<HTMLButtonElement>("button#auto");
  const back = find<HTMLButtonElement>("button#back");
  const advance = find<HTMLButtonElement>("button#advance");
  const stage = find<HTMLButtonElement>('button[data-stage="4"]');
  const challenge = find<HTMLButtonElement>("button#challenge");
  const reverse = find<HTMLButtonElement>("button#reverse-demo");
  const buttons = [build, quiz, auto, back, advance, stage, challenge, reverse];
  const buttonSelector = "button.interactive, .interactive button";
  const revealed = list<HTMLButtonElement>(buttonSelector, buttons.length);
  if (buttons.some((button) => !revealed.includes(button)))
    throw new Error(`The guide has no matching ${buttonSelector}`);

  list(".piece", parts.length);
  list(".label", parts.length);
  list(".tag-button", parts.length);
  function resolvePart(key: Part) {
    const piece = find<SVGGElement>(`.piece[data-piece="${key}"]`);
    const tag = find<SVGGElement>(`.label[data-tag="${key}"]`);
    return {
      piece,
      tag,
      button: find(".tag-button", tag),
      text: find<SVGTextElement>("text", tag),
      leader: find(".leader", tag),
      pin: find(".pin", tag),
      width: 0
    };
  }
  const diagram = Object.fromEntries(
    parts.map((key) => [key, resolvePart(key)])
  ) as Record<Part, ReturnType<typeof resolvePart>>;
  const menu = list<HTMLAnchorElement>(".toc a").map((link) => {
    if (!link.hash.slice(1))
      throw new Error("The guide has no .toc a href target");
    return { link, section: find(`#${CSS.escape(link.hash.slice(1))}`) };
  });
  const copy = strings as typeof content.strings;
  const { steps, challenges } = copy;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const mobile = window.matchMedia("(max-width:767px)");
  let index = 0;
  let pose = poses[0];
  let round = 0;
  let game = false;
  let solved = false;
  let complete = false;
  let hinted = false;
  let animation: number | null = null;
  let sequence: number | null = null;
  let pausedDirection = 0;
  let autoDirection = 1;
  let drag: Drag | null = null;
  let effect = 0;

  const mix = (a: number[], b: number[], t: number) =>
    a.map((n, i) => n + (b[i] - n) * t);
  const move = (el: Element, x: number, y: number, extra = "") =>
    el.setAttribute("transform", "translate(" + x + " " + y + ") " + extra);
  function annotate(
    key: Part,
    x: number,
    y: number,
    lineY: number,
    right = false
  ) {
    const { tag, leader, pin, width } = diagram[key];
    const textWidth = width || 110;
    const start = right ? 600 - textWidth : 40 + textWidth;
    move(tag, 0, lineY);
    move(pin, x, y - lineY);
    const bend = right
      ? Math.min(start - 9, x + 28)
      : Math.max(start + 8, x - 28);
    let path = "M" + start + " 0H" + bend + "L" + x + " " + (y - lineY);
    if (right && key === "mouth")
      path =
        "M" +
        (612 - textWidth / 2) +
        " 19V" +
        Math.max(26, y - lineY - 20) +
        "L" +
        x +
        " " +
        (y - lineY);
    if (right && key === "hose")
      path =
        "M" +
        (612 - textWidth / 2) +
        " -19V" +
        Math.min(-24, y - lineY + 18) +
        "L" +
        x +
        " " +
        (y - lineY);
    leader.setAttribute("d", path);
  }
  function paint(p: number[], fault = 0) {
    pose = p;
    effect = fault;
    const [zoom, s, t, hx, hy, mx, my, g, b, yb, yg, yt, ys, yf] = p;
    const error = game && !complete ? challenges[round].part : "";
    const shift = error === "hose" ? fault : 0;
    const xh = hx + 34 * shift,
      yh = hy - 14 * shift;
    const z = zoom - 0.12 * shift;
    viewport.setAttribute(
      "transform",
      "translate(267 573) scale(" + z + ") translate(-267 -573)"
    );
    move(diagram.shaft.piece, 0, s);
    move(
      diagram.tray.piece,
      0,
      t,
      "rotate(" + (error === "tray" ? -13 * fault : 0) + " 267 319)"
    );
    move(diagram.seal.piece, 0, g);
    move(
      diagram.bowl.piece,
      0,
      b,
      "rotate(" + (error === "bowl" ? 17 * fault : 0) + " 267 312)"
    );
    move(diagram.hose.piece, xh, yh);
    move(diagram.mouth.piece, mx + 34 * shift, my - 14 * shift);
    for (const layer of liquid)
      move(layer, 0, error === "base" ? 114 * fault : 0);
    axis.setAttribute("opacity", String(Math.min(1, -b / 48)));
    const point = (x: number, y: number) =>
      [267 + (x - 267) * z, 573 + (y - 573) * z] as const;
    annotate("bowl", ...point(225, b + 264), yb);
    annotate("seal", ...point(247, g + 314), yg);
    annotate(
      "tray",
      ...point(185, t + 318 + (error === "tray" ? 17 * fault : 0)),
      yt
    );
    annotate("shaft", ...point(244, s + 352), ys);
    annotate("base", ...point(201, 503), yf);
    const tip = point(456 + mx + 34 * shift, 252 + my - 14 * shift);
    annotate("mouth", ...tip, Math.min(77, Math.max(30, tip[1] - 60)), true);
    annotate("hose", ...point(452 + xh, 544 + yh), 581, true);
    if (!game && index < 6) {
      const [gx, gy] = point(targets[index][0], targets[index][1]);
      move(goal, gx, gy);
      ring.setAttribute("rx", String([36, 37, 19, 20, 26, 31][index]));
      ring.setAttribute("ry", String([10, 9, 15, 11, 15, 12][index]));
    }
  }

  function measure() {
    for (const key of parts)
      diagram[key].width = diagram[key].text.getComputedTextLength();
    paint(pose, effect);
  }

  function stopAnimation() {
    if (animation !== null) cancelAnimationFrame(animation);
    animation = null;
  }
  onCleanup(stopAnimation);
  function animate(to: number[], fault = 0, duration = 510) {
    stopAnimation();
    if (motion.matches || duration === 0) {
      paint(to, fault);
      return;
    }
    const from = pose,
      start = performance.now(),
      original = effect;
    function frame(now: number) {
      if (signal.aborted) return;
      const f = Math.min(1, Math.max(0, (now - start) / duration));
      const eased = f < 0.5 ? 4 * f * f * f : 1 - (-2 * f + 2) ** 3 / 2;
      paint(mix(from, to, eased), original + (fault - original) * eased);
      animation = f < 1 ? requestAnimationFrame(frame) : null;
    }
    animation = requestAnimationFrame(frame);
  }
  function notice(text: string, highlight = false) {
    messageText.textContent = text;
    message.classList.toggle("feedback", highlight);
  }
  function iconAction(icon: "pause" | "play" | "reset", text: string) {
    autoIcon.setAttribute("href", "#" + icon);
    autoText.textContent = text;
  }

  function updateAssembly() {
    const step = steps[index];
    const done = index === 6;
    counter.textContent = done
      ? copy.assemblyComplete
      : copy.stepPrefix + (index + 1) + copy.stepSuffix;
    title.textContent = step.title;
    description.textContent = step.description;
    advance.textContent = step.action;
    hint.textContent = done ? copy.exploreHint : copy.dragHint;
    notice(index === 4 ? copy.sealCheck : step.tip);
    if (sequence !== null) iconAction("pause", copy.pause);
    else if (pausedDirection) iconAction("play", copy.resume);
    else if (index > 0) iconAction("reset", copy.disassemble);
    else iconAction("play", copy.assemble);
  }
  function updateQuiz() {
    const task = challenges[round];
    iconAction("reset", copy.restart);
    if (complete) {
      counter.textContent = copy.quizComplete;
      title.textContent = copy.resultTitle;
      description.textContent = copy.resultDescription;
      hint.textContent = copy.resultHint;
      advance.textContent = copy.playAgain;
      notice(copy.resultMessage, true);
      return;
    }
    counter.textContent =
      copy.challengePrefix + (round + 1) + copy.challengeSuffix;
    title.textContent = solved ? task.solution : task.title;
    description.textContent = solved ? task.explanation : task.description;
    hint.textContent = solved ? copy.solvedHint : copy.quizHint;
    if (solved) {
      advance.textContent = round === 3 ? copy.showResult : copy.nextChallenge;
      notice(copy.solvedMessage, true);
    } else {
      advance.textContent = hinted ? copy.hideHint : copy.showHint;
      notice(hinted ? task.hint : copy.quizMessage, hinted);
    }
  }
  function update() {
    const goalKey = !game
      ? steps[index].part
      : solved
        ? challenges[round].part
        : "";
    for (const key of parts) {
      const { tag, piece, button, text } = diagram[key];
      const active = key === goalKey && !complete;
      tag.classList.toggle("hot", active);
      tag.classList.toggle("found", active && game);
      piece.classList.toggle("current", active && !game);
      button.setAttribute(
        "aria-label",
        text.textContent + (active && !game ? copy.currentPart : "")
      );
    }
    goal.style.display = game || index === 6 ? "none" : "";
    build.setAttribute("aria-pressed", String(!game));
    quiz.setAttribute("aria-pressed", String(game));
    simulator.classList.toggle("quiz", game);
    const filled = game ? (complete ? 4 : round + Number(solved)) : index;
    progressBars.forEach((bar, i) => {
      bar.hidden = game && i >= 4;
      bar.classList.toggle("full", i < filled);
      bar.classList.toggle("pending", i === filled && !(game && solved));
    });
    amount.textContent = Math.round((filled / (game ? 4 : 6)) * 100) + "%";
    back.disabled = !game && index === 0;
    back.textContent = game ? copy.returnToAssembly : copy.back;
    if (game) updateQuiz();
    else updateAssembly();
  }

  function stop() {
    pausedDirection = 0;
    if (sequence !== null) {
      window.clearInterval(sequence);
      sequence = null;
    }
  }
  onCleanup(stop);
  function pause() {
    stop();
    pausedDirection = autoDirection;
    update();
  }
  function moveToStart(target: HTMLElement) {
    bringIntoView(target, {
      behavior: motion.matches ? "instant" : "smooth",
      block: "start"
    });
  }
  // The site header covers the top of the window.
  const viewTop = () =>
    parseFloat(window.getComputedStyle(root).getPropertyValue("--guide-top")) ||
    0;
  function keepVisible() {
    const bounds = simulator.getBoundingClientRect();
    const top = viewTop();
    if (bounds.top < top - 10 && bounds.bottom > top - 230 && mobile.matches)
      moveToStart(simulator);
  }
  function setStage(next: number, instant = false) {
    stop();
    game = false;
    complete = false;
    solved = false;
    index = Math.max(0, Math.min(next, 6));
    update();
    animate(poses[index], 0, instant ? 0 : 540);
    if (!instant) keepVisible();
  }
  function startGame(n = 0) {
    stop();
    game = true;
    round = n;
    solved = false;
    hinted = false;
    complete = false;
    update();
    animate(poses[6], 1, 390);
    keepVisible();
  }
  function run(direction: number) {
    if (sequence !== null) {
      pause();
      return;
    }
    autoDirection = direction;
    pausedDirection = 0;
    function tick() {
      index = Math.min(6, Math.max(0, index + direction));
      if (index === 0 || index === 6) stop();
      update();
      animate(poses[index], 0, 545);
    }
    sequence = window.setInterval(tick, direction > 0 ? 1630 : 910);
    tick();
  }
  function interact(key: Part) {
    stop();
    if (game && !solved && !complete) {
      if (key === challenges[round].part) {
        solved = true;
        update();
        animate(poses[6], 0, 500);
      } else notice(copy.wrongPart + challenges[round].hint, true);
    } else if (!game && key === steps[index].part) setStage(index + 1);
    else {
      if (!game) update();
      const tip =
        key === "base" ? copy.baseDescription : steps[parts.indexOf(key)].tip;
      notice(tip, true);
      if (!game) hint.textContent = tip;
    }
  }
  build.addEventListener("click", () => setStage(index), { signal });
  quiz.addEventListener(
    "click",
    () => {
      if (!game) startGame();
    },
    { signal }
  );
  auto.addEventListener(
    "click",
    () => (game ? startGame() : run(pausedDirection || (index ? -1 : 1))),
    { signal }
  );
  back.addEventListener("click", () => setStage(game ? index : index - 1), {
    signal
  });
  advance.addEventListener(
    "click",
    () => {
      if (!game) {
        if (index < 6) setStage(index + 1);
        else startGame();
        return;
      }
      if (complete) {
        startGame();
        return;
      }
      if (!solved) {
        hinted = !hinted;
        update();
        return;
      }
      if (round < 3) startGame(round + 1);
      else {
        complete = true;
        update();
        animate(poses[6]);
      }
    },
    { signal }
  );
  function focusModel() {
    simulator.focus({ preventScroll: true });
    moveToStart(mobile.matches ? simulator : hero);
  }
  challenge.addEventListener(
    "click",
    () => {
      startGame();
      focusModel();
    },
    { signal }
  );
  stage.addEventListener(
    "click",
    () => {
      setStage(4, true);
      focusModel();
    },
    { signal }
  );
  reverse.addEventListener(
    "click",
    () => {
      setStage(6, true);
      focusModel();
      run(-1);
    },
    { signal }
  );

  function releaseDrag() {
    if (!drag) return;
    const { node, pointer } = drag;
    drag = null;
    if (node.hasPointerCapture(pointer)) node.releasePointerCapture(pointer);
    drawing.classList.remove("dragging");
  }
  onCleanup(releaseDrag);
  for (const key of parts) {
    const { piece, tag } = diagram[key];
    tag.addEventListener("click", () => interact(key), { signal });
    tag.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          interact(key);
        }
      },
      { signal }
    );
    tag.addEventListener("pointerenter", () => piece.classList.add("lit"), {
      signal
    });
    tag.addEventListener("pointerleave", () => piece.classList.remove("lit"), {
      signal
    });

    let blockClickUntil = 0;
    piece.addEventListener(
      "click",
      () => {
        if (performance.now() >= blockClickUntil) interact(key);
      },
      { signal }
    );
    piece.addEventListener(
      "pointerdown",
      (e) => {
        if (
          !e.isPrimary ||
          e.button !== 0 ||
          drag ||
          game ||
          key !== steps[index].part
        )
          return;
        stop();
        stopAnimation();
        blockClickUntil = Infinity;
        piece.setPointerCapture(e.pointerId);
        const ratio =
          640 / drawing.getBoundingClientRect().width / poses[index][0];
        drag = {
          pointer: e.pointerId,
          node: piece,
          step: index,
          ratio,
          startX: e.clientX,
          startY: e.clientY,
          travel: 0,
          moved: false
        };
        drawing.classList.add("dragging");
      },
      { signal }
    );
    // Chromium can start scrolling despite touch-action on an SVG group.
    if (key !== "base") {
      piece.addEventListener(
        "touchmove",
        (event) => {
          if (drag?.node === piece && event.cancelable) event.preventDefault();
        },
        { passive: false, signal }
      );
    }
    piece.addEventListener(
      "pointermove",
      (e) => {
        if (!drag || drag.node !== piece || drag.pointer !== e.pointerId)
          return;
        const x = e.clientX - drag.startX,
          y = e.clientY - drag.startY;
        if (!drag.moved && Math.hypot(x, y) < 5) return;
        drag.moved = true;
        const { step, ratio } = drag;
        const [u, v] = vectors[step];
        drag.travel = Math.max(
          0,
          Math.min(1, (ratio * (x * u + y * v)) / (u * u + v * v))
        );
        const next = poses[step].slice();
        for (const i of slots[step]) next[i] = poses[step + 1][i];
        paint(mix(poses[step], next, drag.travel));
      },
      { signal }
    );
    for (const type of [
      "pointerup",
      "pointercancel",
      "lostpointercapture"
    ] as const)
      piece.addEventListener(
        type,
        (e) => {
          if (!drag || drag.node !== piece || drag.pointer !== e.pointerId)
            return;
          blockClickUntil = performance.now() + 500;
          const { step, travel, moved } = drag;
          releaseDrag();
          if (index !== step || game) return;
          if (type === "pointerup" && (!moved || travel > 0.33))
            setStage(index + 1);
          else {
            animate(poses[index], 0, 265);
            notice(copy.dragAgain, true);
          }
        },
        { signal }
      );
  }
  function highlight() {
    const start = viewTop();
    const line = start + (window.innerHeight - start) * 0.3;
    let current = menu[0];
    for (const item of menu)
      if (item.section.getBoundingClientRect().top <= line) current = item;
    if (root.getBoundingClientRect().bottom < window.innerHeight + 3)
      current = menu[menu.length - 1];
    for (const item of menu) {
      if (item === current) item.link.setAttribute("aria-current", "location");
      else item.link.removeAttribute("aria-current");
    }
  }
  window.addEventListener("scroll", highlight, { passive: true, signal });
  window.addEventListener("resize", measure, { signal });
  document.fonts.ready.then(() => {
    if (!signal.aborted) measure();
  });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden && sequence !== null) pause();
    },
    { signal }
  );
  update();
  measure();
  highlight();
  root.classList.add("enhanced");
});
