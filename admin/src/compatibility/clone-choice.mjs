const prefix = "clone-choice:";

export const encodeCloneChoice = (id) => (id ? prefix + id : null);
export const decodeCloneChoice = (value) =>
  typeof value === "string" && value.startsWith(prefix) ? value.slice(prefix.length) || null : null;
