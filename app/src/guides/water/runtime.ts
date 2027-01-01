import { defineMount } from "../mount";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const NARROW_SCREEN_PX = 760;

// Heights are whole millimetres above the bottom; the drawing has 2.4 units per millimetre.
const VIEW_WIDTH = 622;
const VIEW_HEIGHT = 606;
const FLOOR_Y = 532;
const UNITS_PER_MM = 2.4;
const FULL_MM = 100;
const AXIS_X = 274;

const PROFILES = {
  diffuser: { height: 45, min: 10, max: 20, initial: 60, edge: 301 },
  plain: { height: 30, min: 20, max: 30, initial: 50, edge: 292 }
};
type Mode = keyof typeof PROFILES;

const RIGHT_WALL = [
  [292, 354],
  [310, 378],
  [330, 400],
  [353, 423],
  [374, 443],
  [397, 460],
  [414, 470],
  [430, 477],
  [452, 483],
  [477, 487],
  [502, 487],
  [515, 483],
  [525, 465],
  [529, 406],
  [532, 274]
];

const BUBBLE_COUNT = 30;
const BUBBLING_MS = 2400;

const CYLINDER_DIAMETERS_CM = { a: 10, b: 16 };
const TUBE_END_CM = 3;

const MESSAGE_KEYS = [
  "measurement",
  "depthPositive",
  "depthNegative",
  "depthZero",
  "empty",
  "emptyHint",
  "dryPlain",
  "dryPlainHint",
  "dryDiffuser",
  "dryDiffuserHint",
  "exposed",
  "exposedHint",
  "edgePlain",
  "edgeDiffuser",
  "edgeHint",
  "lowPlain",
  "lowDiffuser",
  "lowHint",
  "coveredPlain",
  "coveredPlainHint",
  "coveredDiffuser",
  "coveredDiffuserHint",
  "high",
  "highHint",
  "wideDry",
  "wideWet",
  "printAmount"
] as const;
type MessageKey = (typeof MESSAGE_KEYS)[number];

interface Explanation {
  title: MessageKey;
  hint: MessageKey;
  tone: "good" | "neutral" | "warn";
}

interface Drag {
  target: HTMLElement;
  id: number;
  startY: number;
  value: number;
  offset: number;
  moved: boolean;
  nearSurface: boolean;
}

const surfaceY = (height: number) => FLOOR_Y - UNITS_PER_MM * height;

const wallAt = (y: number) => {
  for (let i = 1; i < RIGHT_WALL.length; i++) {
    const [y1, x1] = RIGHT_WALL[i - 1];
    const [y2, x2] = RIGHT_WALL[i];
    if (y <= y2) return x1 + ((x2 - x1) * (y - y1)) / (y2 - y1);
  }
  return AXIS_X;
};

const explain = (height: number, mode: Mode, depth: number): Explanation => {
  const type = mode === "diffuser" ? "Diffuser" : "Plain";
  const { min, max } = PROFILES[mode];
  if (!height) return { title: "empty", hint: "emptyHint", tone: "warn" };
  if (depth < 0) {
    if (mode === "diffuser" && height > 32) {
      return { title: "exposed", hint: "exposedHint", tone: "warn" };
    }
    return { title: `dry${type}`, hint: `dry${type}Hint`, tone: "warn" };
  }
  if (depth === 0) {
    return { title: `edge${type}`, hint: "edgeHint", tone: "warn" };
  }
  if (depth < min) {
    return { title: `low${type}`, hint: "lowHint", tone: "neutral" };
  }
  if (depth > max) return { title: "high", hint: "highHint", tone: "warn" };
  return { title: `covered${type}`, hint: `covered${type}Hint`, tone: "good" };
};

export const mount = defineMount((guide) => {
  const { root, signal, onCleanup, bringIntoView } = guide;
  const find = <T extends Element>(selector: string): T => {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`The guide has no ${selector}`);
    return element;
  };
  const findAll = <T extends Element>(selector: string): T[] => {
    const elements = Array.from(root.querySelectorAll<T>(selector));
    if (!elements.length) throw new Error(`The guide has no ${selector}`);
    return elements;
  };
  const wholeNumber = (
    text: string | undefined,
    name: string,
    max = Infinity
  ) => {
    const value = Number(text);
    if (
      !text ||
      !/^\d+$/.test(text) ||
      !Number.isFinite(value) ||
      value > max
    ) {
      throw new Error(`The guide has no usable ${name}`);
    }
    return value;
  };
  const demand = (
    input: HTMLInputElement,
    selector: string,
    values: object
  ) => {
    for (const [name, value] of Object.entries(values)) {
      if (input[name as keyof HTMLInputElement] === value) continue;
      throw new Error(`The guide has no ${selector}[${name}="${value}"]`);
    }
  };
  const findRadios = (selector: string) => {
    const inputs = findAll<HTMLInputElement>(selector);
    for (const input of inputs) demand(input, selector, { type: "radio" });
    return inputs;
  };

  const diagram = find<SVGSVGElement>("#vessel");
  const model = find("#model");
  const start = find("#start");
  const handle = find<HTMLElement>("#grip");
  const waterZone = find<HTMLElement>("#water-zone");
  const waterHandle = find("#water-handle");
  const diffuser = find<SVGElement>("#diffuser");
  const waterMask = find("#water-mask");
  const waterBodies = [find("#water-fill"), find("#water-tint")];
  const waterLines = [
    find<SVGElement>("#surface"),
    find<SVGElement>("#water-back-line")
  ];
  const bubbleLayer = find<SVGElement>("#bubbles");
  const measure = find<SVGElement>("#measure");
  const referenceDot = find("#ref-dot");
  const referenceLine = find("#ref-line");
  const levelLine = find("#level-line");
  const bracket = find("#bracket");
  const depthLabel = find("#depth");
  const diagramNote = find("#diagram-note");

  const level = find<HTMLInputElement>("input#level");
  demand(level, "input#level", {
    type: "range",
    min: "0",
    max: String(FULL_MM),
    step: "1"
  });
  const heightValue = find("#height-value");
  const decrease = find<HTMLButtonElement>("button#decrease");
  const increase = find<HTMLButtonElement>("button#increase");
  const reset = find<HTMLButtonElement>("button#reset");
  const response = find<HTMLElement>("#response");
  const signalIcon = find("#signal");
  const state = find("#state");
  const hint = find("#hint");
  for (const symbol of ["#airBubble", "#check", "#info"]) find(symbol);

  const modes: Record<Mode, HTMLInputElement> = {
    diffuser: findRadios('input[name="mode"][value="diffuser"]')[0],
    plain: findRadios('input[name="mode"][value="plain"]')[0]
  };
  const presets = findRadios('input[name="preset"]').map((input) => ({
    input,
    height: wholeNumber(input.value, 'input[name="preset"]', FULL_MM)
  }));
  const demos = findAll<HTMLElement>(".demo-link").map((button) => {
    const mode = button.dataset.mode;
    if (mode !== "diffuser" && mode !== "plain") {
      throw new Error("The guide has no known data-mode on a .demo-link");
    }
    const height = wholeNumber(button.dataset.level, "data-level", FULL_MM);
    return { button, mode: modes[mode], height };
  });

  const amounts = findRadios('input[name="amount"]').map((input) => ({
    input,
    ml: wholeNumber(input.value, 'input[name="amount"]')
  }));
  if (!amounts.some(({ input }) => input.checked)) {
    throw new Error('The guide has no checked input[name="amount"]');
  }
  const cylinders = {
    a: { label: find("#level-a"), pool: find("#pool-a") },
    b: { label: find("#level-b"), pool: find("#pool-b") }
  };
  const result = find("#result");
  const volumeLegend = find(".amounts legend");

  const links = findAll<HTMLAnchorElement>(".toc a");
  const sections = links.map(({ hash }) => {
    if (hash.length < 2) throw new Error("The guide has no hash on a .toc a");
    return find(`#${CSS.escape(hash.slice(1))}`);
  });

  const texts = new Map(
    Array.from(
      find<HTMLTemplateElement>("template#messages").content.children,
      (element) => [element.getAttribute("data-id"), element.textContent]
    )
  );
  const messages = new Map(
    MESSAGE_KEYS.map((key) => {
      const text = texts.get(key);
      if (!text) throw new Error(`The guide has no message ${key}`);
      return [key, text];
    })
  );

  // Ukrainian and Russian write a decimal the same way.
  const oneDecimal = new Intl.NumberFormat("uk-UA", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1
  });
  const message = (
    key: MessageKey,
    data: Record<string, string | number> = {}
  ) =>
    (messages.get(key) ?? "").replace(/\{(\w+)\}/g, (_, token: string) =>
      String(data[token])
    );
  const centimetres = (value: number) =>
    message("measurement", { value: oneDecimal.format(value) });
  const reduced = window.matchMedia(REDUCED_MOTION);
  const currentMode = (): Mode =>
    modes.diffuser.checked ? "diffuser" : "plain";

  const bubbles = Array.from({ length: BUBBLE_COUNT }, (_, i) => {
    const item = root.ownerDocument.createElementNS(SVG_NAMESPACE, "use");
    item.setAttribute("href", "#airBubble");
    return {
      item,
      radius: 1.4 + (4.8 * ((i * 347) % 53)) / 53,
      side: i % 2 ? 1 : -1,
      phase: ((i * 113) % 83) / 83,
      drift: 16 + ((i * 23) % 43)
    };
  });
  bubbleLayer.replaceChildren(...bubbles.map(({ item }) => item));

  let animation = 0;
  onCleanup(() => window.cancelAnimationFrame(animation));

  const paintBubbles = (waterY: number, mode: Mode, animate: boolean) => {
    window.cancelAnimationFrame(animation);
    const diffused = mode === "diffuser";
    const active = diffused ? 26 : 12;
    const origin = diffused ? 424 : 460;
    const wet = origin - waterY > 2;
    bubbleLayer.style.display = wet ? "" : "none";
    if (!wet) return;
    const started = performance.now();
    const run = (now: number) => {
      const time = Math.min(BUBBLING_MS, Math.max(0, now - started));
      const moving = animate && !reduced.matches;
      const elapsed = moving ? time : 0;
      bubbles.forEach(({ item, phase, side, radius, drift }, i) => {
        if (i >= active) {
          item.style.display = "none";
          return;
        }
        item.style.display = "";
        const t = (phase + elapsed / (i % 3 === 0 ? 800 : 1200)) % 1;
        const y0 = diffused ? 428 + (i % 3) * 11.5 : 463;
        const y = y0 - (y0 - waterY) * Math.pow(t, 1.27);
        const spread =
          (diffused ? 25 : 12) +
          Math.sqrt(t) * drift +
          Math.sin(8 * t + phase * 5) * 4;
        const x = AXIS_X + side * spread;
        const size =
          (diffused ? 0.9 : 1.42) *
          radius *
          Math.min(1, 0.4 + 5 * t, 0.75 + 8 * (1 - t));
        item.setAttribute(
          "transform",
          `translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${size.toFixed(2)})`
        );
        item.setAttribute(
          "opacity",
          Math.min(1, 10 * t, 10 * (1 - t)).toFixed(2)
        );
      });
      if (moving && time < BUBBLING_MS) {
        animation = window.requestAnimationFrame(run);
      }
    };
    run(started);
  };

  const render = (animate = false) => {
    const height = Number(level.value);
    const mode = currentMode();
    const range = PROFILES[mode];
    const depth = height - range.height;
    const y = surfaceY(height);
    const referenceY = surfaceY(range.height);
    const x = wallAt(y);
    const translation = `translate(0 ${y})`;
    const depthText = centimetres(Math.abs(depth) / 10);
    const explanation = explain(height, mode, depth);
    const data = {
      depth: depthText,
      gap: centimetres((range.min - depth) / 10)
    };
    const measurement = centimetres(height / 10);

    for (const preset of presets) {
      preset.input.checked = preset.height === height;
    }
    heightValue.textContent = measurement;
    level.setAttribute("aria-valuetext", measurement);
    level.style.setProperty("--fraction", `${height}%`);
    decrease.disabled = height === 0;
    increase.disabled = height === FULL_MM;

    diffuser.style.display = mode === "diffuser" ? "" : "none";
    waterMask.setAttribute("y", String(y));
    waterMask.setAttribute("height", String(FLOOR_Y - y));
    for (const body of waterBodies) {
      body.setAttribute("transform", `${translation} scale(1 ${height / 60})`);
    }
    for (const line of waterLines) {
      line.setAttribute("transform", translation);
      line.style.display = height ? "" : "none";
    }
    const gripX = Math.max(108, 568 - Math.max(354, x));
    waterHandle.setAttribute("transform", `translate(${gripX} ${y})`);
    handle.style.left = `${(100 * gripX) / VIEW_WIDTH}%`;
    handle.style.top = `${(100 * y) / VIEW_HEIGHT}%`;

    measure.style.color = explanation.tone === "warn" ? "#ffb363" : "#ffffff";
    referenceDot.setAttribute("cx", String(range.edge));
    referenceDot.setAttribute("cy", String(referenceY));
    referenceLine.setAttribute("d", `M${range.edge} ${referenceY}H499`);
    levelLine.setAttribute("d", `M${x} ${y}H499`);
    bracket.setAttribute("d", `M498 ${y}h11V${referenceY}h-11`);
    depthLabel.setAttribute("y", String((y + referenceY) / 2));
    depthLabel.textContent = (depth < 0 ? "−" : "") + depthText;
    diagramNote.textContent = message(
      depth > 0 ? "depthPositive" : depth < 0 ? "depthNegative" : "depthZero"
    );

    response.dataset.tone = explanation.tone;
    signalIcon.setAttribute(
      "href",
      explanation.tone === "good" ? "#check" : "#info"
    );
    state.textContent = message(explanation.title, data);
    hint.textContent = message(explanation.hint, data);
    paintBubbles(y, mode, animate);
  };

  const setHeight = (next: number, animate = false) => {
    level.value = String(Math.min(FULL_MM, Math.max(0, Math.round(next))));
    render(animate);
  };

  level.addEventListener("input", () => render(), { signal });
  level.addEventListener("change", () => render(true), { signal });
  for (const input of Object.values(modes)) {
    input.addEventListener("change", () => render(true), { signal });
  }
  decrease.addEventListener(
    "click",
    () => setHeight(Number(level.value) - 1, true),
    { signal }
  );
  increase.addEventListener(
    "click",
    () => setHeight(Number(level.value) + 1, true),
    { signal }
  );
  reset.addEventListener(
    "click",
    () => setHeight(PROFILES[currentMode()].initial, true),
    { signal }
  );
  for (const { input, height } of presets) {
    input.addEventListener(
      "change",
      () => {
        if (input.checked) setHeight(height, true);
      },
      { signal }
    );
  }

  let drag: Drag | null = null;
  onCleanup(() => {
    if (drag?.target.hasPointerCapture(drag.id)) {
      drag.target.releasePointerCapture(drag.id);
    }
  });
  const heightAt = (event: PointerEvent) => {
    const { top, height } = diagram.getBoundingClientRect();
    const y = ((event.clientY - top) * VIEW_HEIGHT) / height;
    return (FLOOR_Y - y) / UNITS_PER_MM;
  };
  const startDrag = (event: PointerEvent, target: HTMLElement) => {
    if (event.button !== 0 || drag || !event.isPrimary) return;
    const pressed = heightAt(event);
    const value = Number(level.value);
    const nearSurface = target === handle || Math.abs(pressed - value) < 3;
    event.preventDefault();
    target.setPointerCapture(event.pointerId);
    drag = {
      target,
      id: event.pointerId,
      startY: event.clientY,
      value,
      offset: nearSurface ? value - pressed : 0,
      moved: false,
      nearSurface
    };
    if (!nearSurface) setHeight(pressed);
  };
  const moveDrag = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.moved && Math.abs(event.clientY - drag.startY) < 3) return;
    drag.moved = true;
    const next = Math.round(heightAt(event) + drag.offset);
    if (next !== Number(level.value)) setHeight(next);
  };
  const endDrag = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return;
    const { nearSurface, moved, value } = drag;
    drag = null;
    if (event.type === "pointerup" && nearSurface && !moved) {
      setHeight(value >= 55 ? 40 : 60, true);
    } else {
      render(true);
    }
  };
  for (const target of [handle, waterZone]) {
    target.addEventListener(
      "pointerdown",
      (event) => startDrag(event, target),
      {
        signal
      }
    );
    target.addEventListener("pointermove", moveDrag, { signal });
    target.addEventListener("pointerup", endDrag, { signal });
    target.addEventListener("pointercancel", endDrag, { signal });
    target.addEventListener("lostpointercapture", endDrag, { signal });
  }

  for (const { button, mode, height } of demos) {
    button.addEventListener(
      "click",
      () => {
        mode.checked = true;
        setHeight(height, true);
        level.focus({ preventScroll: true });
        const narrow = window.innerWidth <= NARROW_SCREEN_PX;
        bringIntoView(narrow ? model : start, {
          block: narrow ? "start" : "center",
          behavior: reduced.matches ? "instant" : "smooth"
        });
      },
      { signal }
    );
  }

  const currentAmount = () =>
    amounts.find(({ input }) => input.checked)?.ml ?? 0;
  const pour = (cylinder: keyof typeof cylinders) => {
    const radius = CYLINDER_DIAMETERS_CM[cylinder] / 2;
    const height = currentAmount() / (Math.PI * radius ** 2);
    const { label, pool } = cylinders[cylinder];
    label.textContent = centimetres(height);
    pool.setAttribute("y", String(210 - height * 16));
    return height;
  };
  const renderVolume = () => {
    const narrow = pour("a");
    const wide = pour("b");
    result.textContent = message(wide < TUBE_END_CM ? "wideDry" : "wideWet", {
      narrow: centimetres(narrow - TUBE_END_CM),
      wide: centimetres(Math.abs(wide - TUBE_END_CM))
    });
  };
  for (const { input } of amounts) {
    input.addEventListener("change", renderVolume, { signal });
  }

  const legendText = volumeLegend.textContent;
  window.addEventListener(
    "beforeprint",
    () => {
      volumeLegend.textContent = message("printAmount", {
        value: currentAmount()
      });
    },
    { signal }
  );
  window.addEventListener(
    "afterprint",
    () => {
      volumeLegend.textContent = legendText;
    },
    { signal }
  );

  // The site header covers the top of the window.
  const viewTop = () =>
    parseFloat(window.getComputedStyle(root).getPropertyValue("--guide-top")) ||
    0;
  let current = -1;
  const markSection = () => {
    const start = viewTop();
    const line = start + (window.innerHeight - start) * 0.35;
    const passed = sections.filter(
      (section) => section.getBoundingClientRect().top < line
    ).length;
    const next = Math.max(0, passed - 1);
    if (next === current) return;
    if (current !== -1) links[current].removeAttribute("aria-current");
    links[next].setAttribute("aria-current", "location");
    current = next;
  };
  window.addEventListener("scroll", markSection, { passive: true, signal });
  window.addEventListener("resize", markSection, { signal });
  window.addEventListener(
    "pageshow",
    () => {
      render();
      renderVolume();
    },
    { signal }
  );

  for (const link of links) link.removeAttribute("aria-current");
  markSection();
  renderVolume();
  render();
  root.classList.add("enhanced");
});
