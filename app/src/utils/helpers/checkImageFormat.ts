const checkImageFormat = (url?: string | null) => {
  if (url?.endsWith(".svg")) {
    return "svg";
  } else if (url?.endsWith(".png")) {
    return "png";
  } else {
    return "unknown";
  }
};
export { checkImageFormat };
