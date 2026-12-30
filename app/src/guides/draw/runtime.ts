import { defineMount } from "../mount";
import type content from "./uk.json";

type Strings = (typeof content)["strings"];
type QuestionId = keyof Strings["questions"];
type FindingId = keyof Strings["findings"];
type StepId = QuestionId | FindingId;
type Part = (typeof PARTS)[number];
type Toggle = "hose" | "seal" | "bowl";
type Target = Toggle | "diffuser" | "valve";
type Changeable = Target | "water";

interface State extends Record<Toggle, boolean> {
  level: number;
  diffuser: "off" | "clean" | "clog";
  valve: "normal" | "open" | "shut";
}

interface Tip {
  title: string;
  body: string;
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const NARROW_SCREEN = "(max-width:767px)";
const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const DRAWING = "#model svg#airflow";

const PARTS = [
  "bowl",
  "diffuser",
  "hose",
  "mouth",
  "seal",
  "stem",
  "valve",
  "water"
] as const;
const SHAPES: Record<Target, "rect" | "ellipse" | "path"> = {
  bowl: "rect",
  valve: "ellipse",
  seal: "rect",
  diffuser: "rect",
  hose: "path"
};
const USUAL: State = {
  level: 2,
  diffuser: "off",
  valve: "normal",
  bowl: false,
  hose: false,
  seal: false
};
const LEVELS = [0, 1, 2, 3.5, 5];
const DIFFUSERS: readonly State["diffuser"][] = ["off", "clean", "clog"];
const VALVES: readonly State["valve"][] = ["normal", "open", "shut"];
const GRADES = 5;

// The next steps follow the order of the answers in the strings.
const QUESTIONS: Record<QuestionId, { part?: Part; next: readonly StepId[] }> =
  {
    symptom: { next: ["cup", "visible", "afterWash", "heatLeak", "purging"] },
    cup: { part: "bowl", next: ["emptyCup", "bareHose", "checkCup"] },
    emptyCup: { part: "bowl", next: ["cupChannel", "packing", "checkCup"] },
    bareHose: {
      part: "hose",
      next: ["stemTest", "mouthTest", "hose", "testHose"]
    },
    mouthTest: { part: "mouth", next: ["mouth", "hose", "testHose"] },
    stemTest: { part: "stem", next: ["depthTest", "diffTest", "testStem"] },
    diffTest: { part: "diffuser", next: ["clog", "stem", "stem", "testStem"] },
    depthTest: { part: "water", next: ["deep", "assembly", "checkDepth"] },
    visible: { part: "water", next: ["quiet", "under", "under"] },
    under: { part: "water", next: ["sealed", "low", "checkDepth"] },
    sealed: { part: "seal", next: ["leakTest", "quietCheck", "testSeal"] },
    leakTest: {
      part: "seal",
      next: ["gap", "connector", "openValve", "testSeal"]
    },
    afterWash: {
      part: "hose",
      next: ["residual", "splash", "purging", "waterCheck"]
    },
    splash: { part: "water", next: ["high", "waterCheck", "waterCheck"] },
    heatLeak: { part: "seal", next: ["heat", "leakTest", "testSeal"] },
    purging: {
      part: "valve",
      next: ["stuck", "waterCheck", "openValve", "testValve"]
    }
  };

// Each finding uses a visual example and specific checks, not a measured or certain diagnosis.
const FINDINGS: Record<FindingId, { part: Part; example?: Partial<State> }> = {
  checkCup: { part: "bowl" },
  cupChannel: { part: "bowl", example: { bowl: true } },
  packing: { part: "bowl", example: { bowl: true } },
  testHose: { part: "hose" },
  mouth: { part: "mouth" },
  hose: { part: "hose", example: { hose: true } },
  testStem: { part: "stem" },
  clog: { part: "diffuser", example: { diffuser: "clog" } },
  stem: { part: "stem" },
  deep: { part: "water", example: { level: 4.5 } },
  assembly: { part: "seal" },
  checkDepth: { part: "water" },
  quiet: { part: "diffuser", example: { diffuser: "clean" } },
  low: { part: "water", example: { level: 0 } },
  gap: { part: "seal", example: { seal: true } },
  connector: { part: "hose" },
  openValve: { part: "valve", example: { valve: "open" } },
  testSeal: { part: "seal" },
  quietCheck: { part: "water" },
  residual: { part: "hose" },
  high: { part: "water", example: { level: 5 } },
  waterCheck: { part: "water", example: { level: 4 } },
  heat: { part: "bowl" },
  stuck: { part: "valve", example: { valve: "shut" } },
  testValve: { part: "valve" },
  mixed: { part: "seal", example: { seal: true, bowl: true } }
};

const hasKey = <T extends object>(table: T, key: unknown): key is keyof T =>
  typeof key === "string" && Object.prototype.hasOwnProperty.call(table, key);
const isQuestion = (step: StepId): step is QuestionId =>
  hasKey(QUESTIONS, step);
const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));
const after = <T>(items: readonly T[], value: T) =>
  items[(items.indexOf(value) + 1) % items.length];
const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
const element = (tag: string, text: string) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};

const describe = (state: State, { titles, notes, reports }: Strings) => {
  const { level, diffuser, valve, hose, seal, bowl } = state;
  const exposed = level === 0 || (diffuser !== "off" && level < 1);
  const leak = seal || valve === "open";
  const clogged = diffuser === "clog";
  // Relative, unitless steps to compare situations, not physical pressure or flow.
  let resistance = exposed ? 0.6 : 1 + level * 0.6;
  if (bowl) resistance += 1.6;
  if (clogged) resistance += 1.9;
  if (leak) resistance = Math.min(1, resistance * 0.32);
  if (hose) resistance += 2.3;
  const grade = clamp(Math.round(resistance), 1, GRADES);

  const active = new Set<Part>();
  const found: string[] = [];
  const point = (part: Part, note: string) => {
    active.add(part);
    found.push(note);
  };
  if (seal) point("seal", notes.seal);
  if (valve === "open") point("valve", notes.valveOpen);
  if (hose) point("hose", notes.hose);
  if (exposed) {
    point("water", level === 0 ? notes.tubeAboveWater : notes.holesAboveWater);
  } else if (level >= 3.5) point("water", notes.deep);
  else if (level < 1.5) point("water", notes.shallow);
  if (bowl) point("bowl", notes.bowl);
  if (clogged) point("diffuser", notes.clogged);
  if (valve === "shut") point("valve", notes.valveShut);

  const report = (): Tip => {
    if (!found.length) {
      return diffuser === "clean" ? reports.clean : reports.usual;
    }
    let title = titles.valveShut;
    if (leak && hose) title = titles.leakAndBend;
    else if (leak && (bowl || clogged)) title = titles.leakMasksNarrowing;
    else if (leak) title = titles.leak;
    else if (hose) title = titles.bend;
    else if (exposed) title = titles.exposed;
    else if (bowl && clogged) title = titles.twoNarrowings;
    else if (bowl) title = titles.bowl;
    else if (clogged) title = titles.clogged;
    else if (level >= 3.5) title = titles.deep;
    else if (level < 1.5) title = titles.shallow;
    const masked = leak && (bowl || clogged) && !hose;
    const message = masked ? [notes.masked] : found.slice(0, 2);
    if (found.length > 2) message.push(notes.more);
    return { title, body: message.join(" ") };
  };
  return { grade, active, exposed, leak, clogged, ...report() };
};

export const mount = defineMount((guide) => {
  const { root, strings, signal, onCleanup, bringIntoView } = guide;
  const select = <T extends Element>(selector: string, namespace: string) => {
    const found = Array.from(root.querySelectorAll<T>(selector));
    if (
      !found.length ||
      found.some(({ namespaceURI }) => namespaceURI !== namespace)
    ) {
      throw new Error(`The guide has no ${selector}`);
    }
    return found;
  };
  // A node the guide drives has one role: a second lookup that gives it stops the mount.
  const claimed = new Set<Element>();
  const drive = <T extends Element>(
    selector: string,
    namespace: string,
    single = false
  ) => {
    const found = select<T>(selector, namespace);
    const driven = single ? found.slice(0, 1) : found;
    for (const node of driven) {
      if (claimed.has(node)) {
        throw new Error(
          `The guide has no single use for its ${node.localName} among ${selector}`
        );
      }
      claimed.add(node);
    }
    return driven;
  };
  const findAll = <T extends HTMLElement = HTMLElement>(selector: string) =>
    drive<T>(selector, HTML);
  const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
    drive<T>(selector, HTML, true)[0];
  const drawnAll = (selector: string) =>
    drive<SVGElement>(`${DRAWING} ${selector}`, SVG);
  const drawn = (selector: string) =>
    drive<SVGElement>(`${DRAWING} ${selector}`, SVG, true)[0];
  // What the stylesheet marks as live has to be driven, all of it.
  const only = (selector: string, driven: readonly Element[]) => {
    for (const node of root.querySelectorAll(selector)) {
      if (!driven.includes(node)) {
        throw new Error(
          `The guide has no use for its ${node.localName} among ${selector}`
        );
      }
    }
  };
  const demand = (node: Element, name: string, ...rules: string[]) => {
    for (const rule of rules) {
      if (!node.matches(rule)) {
        throw new Error(`The guide has no ${rule} on ${name}`);
      }
    }
  };
  const push = (selector: string) => {
    const button = find<HTMLButtonElement>(selector);
    demand(button, selector, 'button[type="button"]', ":enabled");
    return button;
  };
  const input = (selector: string, ...rules: string[]) => {
    const field = find<HTMLInputElement>(selector);
    demand(field, selector, ...rules, ":enabled");
    if (!field.labels?.length) {
      throw new Error(`The guide has no label for ${selector}`);
    }
    return field;
  };

  const settings = find<HTMLFormElement>("form#settings");
  const owned = <T extends HTMLInputElement | HTMLButtonElement>(
    control: T,
    selector: string
  ) => {
    if (control.form !== settings) {
      throw new Error(`The guide has no form#settings for ${selector}`);
    }
    return control;
  };
  const setting = (own: string, ...rules: string[]) => {
    const selector = `#settings input${own}`;
    return owned(input(selector, ...rules), selector);
  };
  const choice = <T extends string>(
    name: string,
    values: readonly T[],
    usual: T
  ) => {
    const inputs = values.map((value) =>
      setting(
        `[name="${name}"][value="${value}"]`,
        '[type="radio"]',
        value === usual ? "[checked]" : ":not([checked])"
      )
    );
    if (inputs.filter(({ checked }) => checked).length !== 1) {
      throw new Error(
        `The guide has no single :checked on #settings input[name="${name}"]`
      );
    }
    return {
      inputs,
      read: () => values.find((_, index) => inputs[index].checked) ?? usual,
      write: (value: T) =>
        inputs.forEach((radio, index) => {
          radio.checked = values[index] === value;
        })
    };
  };
  const toggle = (name: Toggle) =>
    setting(`[name="${name}"]`, '[type="checkbox"]');
  const tag = (part: Changeable) => {
    const button = push(`.tag[data-change="${part}"]`);
    if (!button.getAttribute("aria-label")) {
      throw new Error(`The guide has no aria-label on the .tag of ${part}`);
    }
    return button;
  };

  const lab = find(".lab");
  const modes = find(".modes");
  const simulate = push(".modes #simulate");
  const diagnose = push(".modes #diagnose");
  const panel = find("#control-panel");
  const model = find('#model[tabindex="-1"]');
  const [svg] = drive<SVGSVGElement>(DRAWING, SVG);
  const airSummary = drawn("#air-desc");
  const waterHandle = drawn("#handle");
  const bubbles = drawn("#bubbles");
  const liquids = drawnAll(".liquid");
  const chamberPaths = drawnAll("#chamber path");
  const intakePaths = [
    ...drawnAll(".intake path.track"),
    ...drawnAll(".intake path.current")
  ];
  const bypassPaths = drawnAll(".bypass-water path");
  const valveBall = drawn(".valve-ball");
  const leader = (part: Target) => ({
    line: drawn(`.leaders path.${part}-tag`),
    dot: drawn(`.leaders circle.${part}-tag`)
  });
  const leaders = {
    bowl: leader("bowl"),
    valve: leader("valve"),
    seal: leader("seal"),
    hose: leader("hose"),
    diffuser: leader("diffuser")
  };
  only(
    ".leaders path, .leaders circle",
    Object.values(leaders).flatMap(({ line, dot }) => [line, dot])
  );
  const marks = PARTS.map((part) => drawn(`g.focus[data-focus="${part}"]`));
  only(".focus", marks);

  const resetSelector = '#settings button[type="reset"]';
  const reset = owned(find<HTMLButtonElement>(resetSelector), resetSelector);
  demand(reset, resetSelector, ":enabled");
  const levelInput = setting(
    "#level",
    '[type="range"]',
    '[min="0"]',
    '[max="5"]',
    '[step="0.5"]',
    `[value="${USUAL.level}"]`,
    '[aria-describedby="scale-note"]'
  );
  find("#settings #scale-note");
  const depthOutput = find<HTMLOutputElement>(
    '#settings output#depth[for="level"]'
  );
  const diffuserInput = choice("diffuser", DIFFUSERS, USUAL.diffuser);
  const valveInput = choice("valve", VALVES, USUAL.valve);
  const toggles: Record<Toggle, HTMLInputElement> = {
    hose: toggle("hose"),
    seal: toggle("seal"),
    bowl: toggle("bowl")
  };
  const pause = input("input#pause-motion", '[type="checkbox"]');

  const resistance = find("#resistance");
  const bars = findAll(".bars i");
  if (bars.length !== GRADES) {
    throw new Error(`The guide has no .bars i for the resistance ${GRADES}`);
  }
  const reportTitle = find("#report-title");
  const report = find("#report");

  const quiz = find("#quiz");
  const stepNumber = find("#quiz #q-number");
  const questionBody = find("#quiz #q-body");
  const choices = find("#quiz #choices");
  const startOver = push("#quiz #start-over");
  const previous = push("#quiz #previous");
  const tryIt = push("#quiz #try-it");

  const tags: Record<Changeable, HTMLButtonElement> = {
    bowl: tag("bowl"),
    valve: tag("valve"),
    seal: tag("seal"),
    hose: tag("hose"),
    diffuser: tag("diffuser"),
    water: tag("water")
  };
  const changeables = Object.entries(tags).map(([key, button]) => ({
    part: key as Changeable,
    button,
    pointers: hasKey(leaders, key) ? Object.values(leaders[key]) : []
  }));
  only(".tag", Object.values(tags));
  const targets = Object.entries(SHAPES).map(([part, kind]) => ({
    shape: drawn(`> g > g.targets > ${kind}[data-part="${part}"]`),
    trigger: tags[part as Target]
  }));
  only(
    "[data-part]",
    targets.map(({ shape }) => shape)
  );
  const examples = findAll(".example").map((button) => {
    const id = button.dataset.case;
    if (!hasKey(FINDINGS, id)) {
      throw new Error(`The guide has no example for data-case="${id}"`);
    }
    demand(
      button,
      `.example[data-case="${id}"]`,
      'button[type="button"]',
      ":enabled"
    );
    return { button, id };
  });

  const handled = new Set<Element>([
    ...[simulate, diagnose, reset, levelInput, pause],
    ...[...diffuserInput.inputs, ...valveInput.inputs],
    ...[...Object.values(toggles), ...Object.values(tags)],
    ...[startOver, previous, tryIt],
    ...examples.map(({ button }) => button)
  ]);
  for (const control of root.querySelectorAll("button, input")) {
    if (handled.has(control)) continue;
    const name = `${control.localName}#${control.id}`;
    throw new Error(`The guide has no use for its control ${name}`);
  }

  const links = findAll<HTMLAnchorElement>(".toc a");
  const sections = links.map((link) => {
    const { hash } = link;
    if (hash.length < 2 || link.getAttribute("href") !== hash) {
      throw new Error('The guide has no href="#…" on a .toc a');
    }
    return select<HTMLElement>(`#${CSS.escape(hash.slice(1))}`, HTML)[0];
  });

  const texts = strings as Strings;
  const reducedMotion = window.matchMedia(REDUCED_MOTION);
  const path: StepId[] = ["symptom"];
  let inspecting = false;
  let selectedExample: FindingId | null = null;

  const readForm = (): State => ({
    level: levelInput.valueAsNumber,
    diffuser: diffuserInput.read(),
    valve: valveInput.read(),
    hose: toggles.hose.checked,
    seal: toggles.seal.checked,
    bowl: toggles.bowl.checked
  });
  const setForm = (example?: Partial<State>) => {
    const { level, diffuser, valve, ...switches } = { ...USUAL, ...example };
    levelInput.value = String(level);
    diffuserInput.write(diffuser);
    valveInput.write(valve);
    toggles.hose.checked = switches.hose;
    toggles.seal.checked = switches.seal;
    toggles.bowl.checked = switches.bowl;
  };

  const paint = (state: State, focus?: Part, tip?: Tip) => {
    const { level, diffuser, valve, hose, seal, bowl } = state;
    const { grade, active, title, body, exposed, leak, clogged } = describe(
      state,
      texts
    );
    if (focus) active.add(focus);

    const depth = fill(texts.depth, { depth: String(level).replace(".", ",") });
    depthOutput.value = depth;
    levelInput.setAttribute("aria-valuetext", depth);
    levelInput.style.setProperty("--filled", `${level * 20}%`);
    tags.water.textContent = depth;

    const surface = level === 0 ? 541 : 535 - level * 14.22;
    const handleY = 533 + 1.48 * (surface - 573);
    for (const liquid of liquids) {
      liquid.setAttribute(
        "transform",
        `translate(0 ${(surface - 506.56) / 0.37})`
      );
    }
    waterHandle.setAttribute("transform", `translate(0 ${handleY})`);
    tags.water.style.top = `${(handleY / 555) * 100}%`;
    const origin = diffuser === "off" ? 534 : 526;
    bubbles.setAttribute("transform", `translate(267 ${origin})`);
    bubbles.style.setProperty("--rise", `${Math.min(-3, surface - origin)}px`);
    for (const line of chamberPaths) {
      line.setAttribute(
        "d",
        `M284 ${surface} Q288 ${(surface + 456) / 2} 284 456 Q279 435 285 414`
      );
    }
    const inletEnd = diffuser !== "off" && exposed ? 524 : 535;
    for (const line of intakePaths) {
      line.setAttribute("d", `M267 219 V${inletEnd}`);
    }
    for (const line of bypassPaths) {
      line.setAttribute(
        "d",
        `M267 ${inletEnd} Q292 ${inletEnd} 293 508 L284 456 Q278 427 285 414`
      );
    }
    valveBall.setAttribute(
      "transform",
      valve === "open" ? "translate(-4 -8)" : "translate(0 0)"
    );
    leaders.hose.line.setAttribute(
      "d",
      hose ? "M410 155V175L390 196" : "M410 155V198L390 238"
    );
    leaders.hose.dot.setAttribute("cy", hose ? "196" : "238");

    const flags = {
      bent: hose,
      leak,
      open: valve === "open",
      shut: valve === "shut",
      gap: seal,
      blocked: bowl,
      clogged,
      diffused: diffuser !== "off",
      exposed
    };
    for (const [flag, on] of Object.entries(flags)) {
      svg.classList.toggle(`is-${flag}`, on);
    }
    const speed = 0.21 + grade * 0.105;
    const bubbleSpeed =
      (0.62 + level * 0.23 + grade * 0.065) * (leak ? 2.15 : 1);
    const properties = {
      "--speed": `${speed}s`,
      "--inlet-speed": `${speed * (leak ? 2.9 : 1)}s`,
      "--inlet": leak ? "0.32" : "1",
      "--bubble-speed": `${bubbleSpeed}s`,
      "--bubble-size": diffuser === "off" ? "1.35" : "0.72"
    };
    for (const [name, value] of Object.entries(properties)) {
      svg.style.setProperty(name, value);
    }

    for (const mark of marks) {
      mark.classList.toggle("lit", active.has(mark.dataset.focus as Part));
    }
    const { states } = texts;
    const values: Record<Changeable, string> = {
      valve: states.valve[valve],
      diffuser: states.diffuser[diffuser],
      seal: states.seal[seal ? "on" : "off"],
      hose: states.hose[hose ? "on" : "off"],
      bowl: states.bowl[bowl ? "on" : "off"],
      water: depth
    };
    for (const { part, button, pointers } of changeables) {
      button.dataset.label ||= button.getAttribute("aria-label") ?? "";
      button.setAttribute(
        "aria-label",
        fill(texts.partState, {
          part: button.dataset.label,
          state: values[part]
        })
      );
      const lit = active.has(part);
      button.classList.toggle("lit", lit);
      for (const pointer of pointers) pointer.classList.toggle("lit", lit);
    }

    const scale = texts.resistance[grade - 1];
    resistance.textContent = scale;
    bars.forEach((bar, index) => bar.classList.toggle("lit", index < grade));
    reportTitle.textContent = tip ? tip.title : title;
    report.textContent = tip ? tip.body : body;
    airSummary.textContent = fill(texts.summary, {
      title,
      body,
      resistance: scale.toLowerCase()
    });
  };

  const update = () => {
    if (!selectedExample) return paint(readForm());
    const { part, example } = FINDINGS[selectedExample];
    const { title, checks } = texts.findings[selectedExample];
    paint(readForm(), part, example ? undefined : { title, body: checks[0] });
  };

  // The site header covers the top of the window.
  const viewTop = () =>
    parseFloat(window.getComputedStyle(root).getPropertyValue("--guide-top")) ||
    0;
  const reveal = (target: Element, force = false) => {
    const { top } = target.getBoundingClientRect();
    if (force || top < viewTop() || top > window.innerHeight * 0.62) {
      bringIntoView(target, {
        block: "start",
        behavior: reducedMotion.matches ? "instant" : "smooth"
      });
    }
  };

  let options: HTMLButtonElement[] = [];
  // The answers would be foreign controls to another mount on the same nodes.
  onCleanup(() => options.forEach((option) => option.remove()));

  const showQuestion = (moveFocus: boolean) => {
    const step = path[path.length - 1];
    const title = element(
      "h2",
      isQuestion(step)
        ? texts.questions[step].title
        : texts.findings[step].title
    );
    title.tabIndex = -1;
    questionBody.replaceChildren(title);
    choices.replaceChildren();
    options = [];
    startOver.hidden = path.length === 1;
    previous.hidden = path.length === 1;
    tryIt.hidden = isQuestion(step);
    if (isQuestion(step)) {
      const { hint, answers } = texts.questions[step];
      const { part, next } = QUESTIONS[step];
      stepNumber.textContent = fill(texts.quiz.step, { step: path.length });
      questionBody.append(element("p", hint));
      next.forEach((following, index) => {
        const option = document.createElement("button");
        option.type = "button";
        option.textContent = answers[index];
        option.addEventListener(
          "click",
          () => {
            path.push(following);
            showQuestion(true);
          },
          { signal }
        );
        options.push(option);
        choices.append(option);
      });
      paint(USUAL, part, part ? texts.tips.question : texts.tips.start);
    } else {
      const { part, example } = FINDINGS[step];
      const list = document.createElement("ol");
      for (const check of texts.findings[step].checks) {
        list.append(element("li", check));
      }
      stepNumber.textContent = texts.quiz.result;
      questionBody.append(list);
      paint(
        { ...USUAL, ...example },
        part,
        example ? undefined : texts.tips.place
      );
    }
    if (moveFocus) {
      title.focus({ preventScroll: true });
      const { top } = panel.getBoundingClientRect();
      if (top < viewTop() || top > window.innerHeight * 0.48) {
        reveal(panel, true);
      }
    }
  };

  const setMode = (diagnosing: boolean) => {
    inspecting = diagnosing;
    lab.classList.toggle("testing", diagnosing);
    diagnose.setAttribute("aria-pressed", String(diagnosing));
    simulate.setAttribute("aria-pressed", String(!diagnosing));
    settings.hidden = diagnosing;
    quiz.hidden = !diagnosing;
    if (diagnosing) showQuestion(false);
    else update();
  };
  const openExample = (id: FindingId) => {
    selectedExample = id;
    setForm(FINDINGS[id].example);
    setMode(false);
    model.focus({ preventScroll: true });
    reveal(window.matchMedia(NARROW_SCREEN).matches ? modes : lab, true);
  };
  const beginChanges = () => {
    if (inspecting) {
      const step = path[path.length - 1];
      setForm(isQuestion(step) ? undefined : FINDINGS[step].example);
      setMode(false);
    }
    selectedExample = null;
  };

  diagnose.addEventListener(
    "click",
    () => {
      setMode(true);
      if (panel.getBoundingClientRect().top > window.innerHeight * 0.55) {
        reveal(modes, true);
      }
    },
    { signal }
  );
  simulate.addEventListener(
    "click",
    () => {
      setMode(false);
      reveal(modes);
    },
    { signal }
  );
  previous.addEventListener(
    "click",
    () => {
      if (path.length > 1) path.pop();
      showQuestion(true);
    },
    { signal }
  );
  startOver.addEventListener(
    "click",
    () => {
      path.length = 1;
      showQuestion(true);
    },
    { signal }
  );
  tryIt.addEventListener(
    "click",
    () => {
      const step = path[path.length - 1];
      if (!isQuestion(step)) openExample(step);
    },
    { signal }
  );
  for (const { button, id } of examples) {
    button.addEventListener("click", () => openExample(id), { signal });
  }

  settings.addEventListener(
    "input",
    () => {
      selectedExample = null;
      update();
    },
    { signal }
  );
  settings.addEventListener(
    "reset",
    (event) => {
      event.preventDefault();
      selectedExample = null;
      setForm();
      update();
    },
    { signal }
  );

  const change = (part: Changeable) => {
    if (part === "water") {
      levelInput.value = String(after(LEVELS, levelInput.valueAsNumber));
    } else if (part === "valve") {
      valveInput.write(after(VALVES, valveInput.read()));
    } else if (part === "diffuser") {
      diffuserInput.write(after(DIFFUSERS, diffuserInput.read()));
    } else {
      toggles[part].checked = !toggles[part].checked;
    }
  };
  for (const { part, button } of changeables) {
    button.addEventListener(
      "click",
      () => {
        const fromQuiz = inspecting;
        beginChanges();
        change(part);
        update();
        if (fromQuiz) reveal(model, true);
      },
      { signal }
    );
  }
  for (const { shape, trigger } of targets) {
    shape.addEventListener("click", () => trigger.click(), { signal });
    shape.addEventListener(
      "pointerenter",
      () => trigger.classList.add("hover"),
      { signal }
    );
    shape.addEventListener(
      "pointerleave",
      () => trigger.classList.remove("hover"),
      { signal }
    );
  }

  let tracking: number | null = null;
  // A mouse and a touch can hold the handle at once; the last one moves it.
  const captured = new Set<number>();
  waterHandle.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.isPrimary || event.button !== 0 || inspecting) return;
      event.preventDefault();
      beginChanges();
      tracking = event.pointerId;
      waterHandle.setPointerCapture(tracking);
      captured.add(tracking);
    },
    { signal }
  );
  onCleanup(() => {
    captured.forEach((pointer) => {
      if (waterHandle.hasPointerCapture(pointer)) {
        waterHandle.releasePointerCapture(pointer);
      }
    });
  });
  waterHandle.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerId !== tracking) return;
      const box = svg.getBoundingClientRect();
      const height = ((event.clientY - box.top) * 555) / box.height;
      const amount = (535 - ((height - 533) / 1.48 + 573)) / 14.22;
      levelInput.value = String(clamp(Math.round(amount * 2) / 2, 0, 5));
      update();
    },
    { signal }
  );
  for (const type of [
    "pointerup",
    "pointercancel",
    "lostpointercapture"
  ] as const) {
    waterHandle.addEventListener(
      type,
      (event) => {
        captured.delete(event.pointerId);
        if (tracking === event.pointerId) tracking = null;
      },
      { signal }
    );
  }

  // Chromium ignores touch-action inside an SVG and would scroll the page instead.
  waterHandle.addEventListener(
    "touchmove",
    (event) => {
      if (tracking !== null && event.cancelable) event.preventDefault();
    },
    { passive: false, signal }
  );

  pause.checked = reducedMotion.matches;
  reducedMotion.addEventListener?.(
    "change",
    (event) => {
      pause.checked = event.matches;
    },
    { signal }
  );

  const highlight = () => {
    const start = viewTop();
    const line = start + (window.innerHeight - start) * 0.3;
    let current = links[0];
    links.forEach((link, index) => {
      if (sections[index].getBoundingClientRect().top <= line) current = link;
    });
    if (root.getBoundingClientRect().bottom < window.innerHeight + 3) {
      current = links[links.length - 1];
    }
    for (const link of links) {
      if (link === current) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  };
  window.addEventListener("scroll", highlight, { passive: true, signal });

  setMode(false);
  highlight();
  root.classList.add("enhanced");
});
