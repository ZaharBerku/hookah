import { defineMount } from "../mount";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const NARROW_SCREEN = "(max-width: 767px)";

export const mount = defineMount(({ root, signal, bringIntoView }) => {
  const find = <T extends Element>(selector: string): T => {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`The guide has no ${selector}`);
    return element;
  };
  const byId = <T extends Element>(id: string | undefined) =>
    find<T>(`#${CSS.escape(id ?? "")}`);

  const diagram = byId("model");
  const finder = find(".finder");
  const buttons = Array.from(finder.querySelectorAll<HTMLElement>(".show"));
  if (!buttons.length) throw new Error("The guide has no .finder .show");
  if (root.querySelectorAll(".show").length !== buttons.length) {
    throw new Error("The guide has a .show outside .finder");
  }
  const input = (button: HTMLElement, name: "mode" | "ball") => {
    const id = button.dataset[name];
    if (!id) throw new Error(`The guide has a .show without data-${name}`);
    return find<HTMLInputElement>(`input#${CSS.escape(id)}`);
  };
  const answers = new Map(
    buttons.map((button) => [
      button,
      { mode: input(button, "mode"), ball: input(button, "ball") }
    ])
  );
  const links = Array.from(root.querySelectorAll<HTMLAnchorElement>(".toc a"));
  if (!links.length) throw new Error("The guide has no .toc a");
  const sections = links.map((link) => byId(link.hash.slice(1)));
  const reduced = window.matchMedia(REDUCED_MOTION);

  finder.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLElement>(".show");
      const answer = button && answers.get(button);
      if (!answer) return;
      answer.mode.checked = answer.ball.checked = true;
      answer.mode.focus({ preventScroll: true });
      bringIntoView(diagram, {
        behavior: reduced.matches ? "instant" : "smooth",
        block: window.matchMedia(NARROW_SCREEN).matches ? "start" : "center"
      });
    },
    { signal }
  );

  // The site header covers the top of the window.
  const viewTop = () =>
    parseFloat(window.getComputedStyle(root).getPropertyValue("--guide-top")) ||
    0;
  let previous = -1;
  const indicate = () => {
    const start = viewTop();
    const cursor = start + Math.min(180, (window.innerHeight - start) * 0.32);
    const active = sections.reduce(
      (current, section, index) =>
        section.getBoundingClientRect().top <= cursor ? index : current,
      0
    );
    if (previous === active) return;
    if (previous !== -1) links[previous].removeAttribute("aria-current");
    links[active].setAttribute("aria-current", "location");
    previous = active;
  };
  window.addEventListener("scroll", indicate, { passive: true, signal });
  window.addEventListener("resize", indicate, { signal });
  indicate();
  root.classList.add("enhanced");
});
