const imageTypes = new Map([
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["svg", "image/svg+xml"],
  ["webp", "image/webp"]
]);

export const checkImageFormat = (url?: string | null) => {
  const path = url?.split(/[?#]/, 1)[0];
  const extension = path?.match(/\.([a-z0-9]+)$/i)?.[1];
  return imageTypes.get(extension?.toLowerCase() ?? "");
};
