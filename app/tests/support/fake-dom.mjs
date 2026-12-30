// The few parts of a page that a guide runtime touches, with listeners that can be counted.
export class FakeTarget {
  listeners = new Map();
  addEventListener(type, listener, options) {
    const signal = options?.signal;
    if (signal?.aborted) return;
    const list = this.listeners.get(type) ?? new Set();
    this.listeners.set(type, list.add(listener));
    signal?.addEventListener("abort", () => list.delete(listener));
  }
  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type, event = {}) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener({ type, target: this, ...event });
    }
  }
  count() {
    return [...this.listeners.values()].reduce(
      (total, list) => total + list.size,
      0
    );
  }
}

export class FakeElement extends FakeTarget {
  attributes = new Map();
  classes = new Set();
  dataset = {};
  found = new Map();
  top = 0;
  ownerDocument = {
    get defaultView() {
      return globalThis.window;
    }
  };
  classList = { add: (name) => this.classes.add(name) };
  constructor(props = {}) {
    super();
    Object.assign(this, props);
  }
  setAttribute(name, value) {
    this.attributes.set(name, value);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  getBoundingClientRect() {
    return { top: this.top };
  }
  querySelector(selector) {
    return this.found.get(selector)?.[0] ?? null;
  }
  querySelectorAll(selector) {
    return this.found.get(selector) ?? [];
  }
  closest(selector) {
    return this.matches?.includes(selector) ? this : null;
  }
  focus() {
    this.focused = true;
  }
  scrollIntoView(options) {
    this.scrolledWith = options;
  }
}

export const installPage = ({
  innerHeight = 800,
  narrow = false,
  guideTop = ""
} = {}) => {
  const view = new FakeTarget();
  view.innerHeight = innerHeight;
  view.getComputedStyle = () => ({
    getPropertyValue: (name) => (name === "--guide-top" ? guideTop : "")
  });
  view.matchMedia = (query) => ({
    matches: narrow && query.includes("max-width")
  });
  Object.assign(globalThis, {
    window: view,
    Element: FakeElement,
    CSS: { escape: (value) => value }
  });
  return view;
};
