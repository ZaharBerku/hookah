export const LIST_VIEWS = ["grid", "large", "list"] as const;
export type ListView = (typeof LIST_VIEWS)[number];
export const LIST_VIEW_KEY = "hookah.listView";
export const LIST_VIEW_ATTRIBUTE = "data-list-view";
export const LIST_VIEW_EVENT = "store:list-view";

export const isListView = (value: unknown): value is ListView =>
  LIST_VIEWS.includes(value as ListView);

export const LIST_VIEW_SCRIPT = `try{var v=localStorage.getItem(${JSON.stringify(
  LIST_VIEW_KEY
)});if(v==="large"||v==="list")document.documentElement.setAttribute(${JSON.stringify(
  LIST_VIEW_ATTRIBUTE
)},v)}catch(e){}`;

export const currentListView = (): ListView => {
  const value = document.documentElement.getAttribute(LIST_VIEW_ATTRIBUTE);
  return isListView(value) ? value : "grid";
};

export const applyListView = (view: ListView) => {
  const root = document.documentElement;
  if (view === "grid") root.removeAttribute(LIST_VIEW_ATTRIBUTE);
  else root.setAttribute(LIST_VIEW_ATTRIBUTE, view);
  try {
    if (view === "grid") window.localStorage.removeItem(LIST_VIEW_KEY);
    else window.localStorage.setItem(LIST_VIEW_KEY, view);
  } catch {
    // The choice still applies for this visit when storage is blocked.
  }
  window.dispatchEvent(new Event(LIST_VIEW_EVENT));
};
