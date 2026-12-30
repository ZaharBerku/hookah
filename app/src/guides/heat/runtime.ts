import { defineMount } from "../mount";
import type content from "./uk.json";

type Drag = {
  target: SVGGElement;
  side: string;
  count: number;
  id: number;
  initial: number;
  moved: boolean;
  t: number;
  startX: number;
  startY: number;
  scale: number;
};

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export const mount = defineMount(({ root, strings, signal, onCleanup }) => {
  const find = <T extends Element>(selector: string): T => {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`The guide has no ${selector}`);
    return element;
  };
  const all = <T extends Element>(selector: string) => {
    const elements = Array.from(root.querySelectorAll<T>(selector));
    if (!elements.length) throw new Error(`The guide has no ${selector}`);
    return elements;
  };

  const lab = find<HTMLElement>(".lab");
  const graphic = find<SVGSVGElement>(".lab #vessel");
  const simulator = find<HTMLElement>(".lab #simulator");
  const placement = find<HTMLFieldSetElement>(".lab fieldset.placement");
  const freeze = find<HTMLInputElement>(".lab input#freeze[type=checkbox]");
  const description = find("#diagram-description");
  const messages = all(".lab .response strong");
  const lid = find(".lab #vessel .lid");
  if (all(".lid").length !== 1) throw new Error("The guide has no unique .lid");
  const blocks = ["first", "second", "third"].map((side) => {
    const block = find<SVGGElement>(`.lab #vessel .block.${side}`);
    if (block.dataset.coal !== side)
      throw new Error(`The guide has no data-coal for .block.${side}`);
    return { block, side };
  });
  if (all(".block").length !== blocks.length)
    throw new Error("The guide has no unique .block for each coal");

  const radio = (name: string, id: string, value = id) =>
    find<HTMLInputElement>(
      `.lab input#${id}[type=radio][name=${name}][value="${value}"]`
    );
  const counts = ["none", "one", "two", "three"].map((id, index) =>
    radio("count", id, String(index))
  );
  const edge = radio("position", "edge");
  const center = radio("position", "center");
  const open = radio("cover", "open");
  const closed = radio("cover", "closed");
  const presets = all<HTMLElement>(".show").map((button) => {
    const values = button.dataset.preset?.split(" ");
    const inputs = [counts, [edge, center], [open, closed]].map(
      (group, index) => {
        const input = group.find((item) => item.value === values?.[index]);
        if (!input || values?.length !== 3)
          throw new Error("The guide has no valid data-preset");
        return input;
      }
    );
    return { button, inputs };
  });
  const anchors = all<HTMLAnchorElement>(".toc a");
  const sections = anchors.map((link) => {
    const id = link.hash.slice(1);
    if (!id) throw new Error("The guide has no href for .toc a");
    return find(`#${CSS.escape(id)}`);
  });

  const text = strings as typeof content.strings;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const count = () => counts.findIndex((item) => item.checked);
  const refresh = () => {
    const quantity = count();
    placement.disabled = quantity === 0;
    const message = messages.find((node) => node.getClientRects().length);
    description.textContent = [
      `${text.counts[quantity]}.`,
      open.checked ? text.open : text.closed,
      message ? `${message.textContent}.` : "",
      text.legend
    ].join(" ");
  };
  const resetMotion = () => {
    freeze.checked = motion.matches;
    lab.classList.add("force-motion");
  };
  resetMotion();
  motion.addEventListener?.("change", resetMotion, { signal });
  lab.addEventListener("change", refresh, { signal });
  window.addEventListener("pageshow", refresh, { signal });
  refresh();

  lid.addEventListener(
    "click",
    () => {
      open.checked = true;
      refresh();
    },
    { signal }
  );

  let drag: Drag | null = null;
  const release = () => {
    const current = drag;
    if (!current) return;
    drag = null;
    if (current.target.hasPointerCapture(current.id))
      current.target.releasePointerCapture(current.id);
    lab.classList.remove("dragging");
    for (const key of ["--first", "--second", "--depth"])
      lab.style.removeProperty(key);
  };
  onCleanup(release);
  const finish = (event: PointerEvent, cancelled: boolean) => {
    if (!drag || drag.id !== event.pointerId) return;
    if (!cancelled) {
      const nextEdge = drag.moved ? drag.t >= 0.5 : !drag.initial;
      (nextEdge ? edge : center).checked = true;
    }
    release();
    refresh();
  };
  const move = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    lab.classList.add("dragging");
    drag.moved = true;
    const span = [0, 146, 87, 35][drag.count];
    let amount = dx * (drag.side === "first" ? -1 : 1);
    if (drag.side === "third") {
      amount =
        Math.abs(dy) > Math.abs(dx)
          ? -dy
          : Math.abs(dx) * (drag.initial ? -1 : 1);
    }
    drag.t = clamp(drag.initial + (amount * drag.scale) / span);
    const x = 146 - span + span * drag.t;
    lab.style.setProperty("--first", `${320 - x}px`);
    lab.style.setProperty("--second", `${320 + x}px`);
    lab.style.setProperty("--depth", String(1 - 0.14 * drag.t));
  };

  for (const { block, side } of blocks) {
    block.addEventListener(
      "pointerdown",
      (event) => {
        if (
          !event.isPrimary ||
          event.button !== 0 ||
          drag ||
          placement.disabled
        )
          return;
        event.preventDefault();
        block.setPointerCapture(event.pointerId);
        const initial = edge.checked ? 1 : 0;
        drag = {
          target: block,
          side,
          count: count(),
          id: event.pointerId,
          initial,
          moved: false,
          t: initial,
          startX: event.clientX,
          startY: event.clientY,
          scale: 640 / graphic.getBoundingClientRect().width
        };
      },
      { signal }
    );
    // Chromium can scroll instead of honoring touch-action on a group inside an SVG.
    block.addEventListener(
      "touchmove",
      (event) => {
        if (drag?.target === block && event.cancelable) event.preventDefault();
      },
      { passive: false, signal }
    );
    block.addEventListener("pointermove", move, { signal });
    block.addEventListener("pointerup", (event) => finish(event, false), {
      signal
    });
    block.addEventListener("pointercancel", (event) => finish(event, true), {
      signal
    });
    block.addEventListener(
      "lostpointercapture",
      (event) => finish(event, true),
      { signal }
    );
  }

  for (const { button, inputs } of presets) {
    button.addEventListener(
      "click",
      () => {
        for (const input of inputs) input.checked = true;
        refresh();
        simulator.focus({ preventScroll: true });
        simulator.scrollIntoView({
          behavior: motion.matches ? "instant" : "smooth",
          block: window.innerWidth < 768 ? "start" : "center"
        });
      },
      { signal }
    );
  }

  let frame: number | null = null;
  const markSection = () => {
    const header =
      parseFloat(
        window.getComputedStyle(root).getPropertyValue("--guide-top")
      ) || 0;
    const cursor = header + (window.innerHeight - header) * 0.32;
    let index = 0;
    sections.forEach((section, i) => {
      if (section.getBoundingClientRect().top < cursor) index = i;
    });
    const height = root.ownerDocument.scrollingElement?.scrollHeight;
    if (
      height !== undefined &&
      window.innerHeight + window.scrollY >= height - 2
    )
      index = sections.length - 1;
    anchors.forEach((link, i) => {
      if (i === index) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    });
    frame = null;
  };
  window.addEventListener(
    "scroll",
    () => {
      frame ??= window.requestAnimationFrame(markSection);
    },
    { passive: true, signal }
  );
  onCleanup(() => {
    if (frame !== null) window.cancelAnimationFrame(frame);
  });
  markSection();
  root.classList.add("enhanced");
});
