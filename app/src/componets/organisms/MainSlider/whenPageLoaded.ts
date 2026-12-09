interface CarouselEvents {
  on(event: "pointerDown" | "select", callback: () => void): unknown;
  off(event: "pointerDown" | "select", callback: () => void): unknown;
}

export const whenPageLoaded = (
  win: Pick<Window, "addEventListener" | "removeEventListener"> & {
    document: Pick<Document, "readyState">;
  },
  carousel: CarouselEvents | undefined,
  callback: () => void
) => {
  if (win.document.readyState === "complete") {
    callback();
    return () => {};
  }
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    cleanup();
    callback();
  };
  const cleanup = () => {
    win.removeEventListener("load", run);
    carousel?.off("pointerDown", run);
    carousel?.off("select", run);
  };
  win.addEventListener("load", run);
  carousel?.on("pointerDown", run);
  carousel?.on("select", run);
  return cleanup;
};
