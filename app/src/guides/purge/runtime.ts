import { defineMount } from "../mount";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const NARROW_SCREEN = "(max-width: 767px)";

export const mount = defineMount(({ root, signal }) => {
  const find = <T extends Element>(selector: string): T => {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`The guide has no ${selector}`);
    return element;
  };
  const byId = <T extends Element>(id: string | undefined) =>
    find<T>(`#${CSS.escape(id ?? "")}`);

  const diagram = byId("model");
  const finder = find(".finder");
  const answers = new Map(
    Array.from(
      finder.querySelectorAll<HTMLElement>("button[data-mode]"),
      (button) => [
        button,
        {
          mode: byId<HTMLInputElement>(button.dataset.mode),
          ball: byId<HTMLInputElement>(button.dataset.ball)
        }
      ]
    )
  );
  const links = Array.from(root.querySelectorAll<HTMLAnchorElement>(".toc a"));
  if (!links.length) throw new Error("The guide has no .toc a");
  const sections = links.map((link) => byId(link.hash.slice(1)));
  const reduced = window.matchMedia(REDUCED_MOTION);

  finder.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLElement>("button[data-mode]");
      const answer = button && answers.get(button);
      if (!answer) return;
      answer.mode.checked = answer.ball.checked = true;
      answer.mode.focus({ preventScroll: true });
      diagram.scrollIntoView({
        behavior: reduced.matches ? "instant" : "smooth",
        block: window.matchMedia(NARROW_SCREEN).matches ? "start" : "center"
      });
    },
    { signal }
  );

  let previous = -1;
  const indicate = () => {
    const cursor = Math.min(180, window.innerHeight * 0.32);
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
