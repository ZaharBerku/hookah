"use client";

import { useServerInsertedHTML } from "next/navigation";
import { useRef } from "react";

// Server only: the client bundle never carries the stylesheet text.
const css: string =
  typeof window === "undefined" ? require("./global-styles.inline-css") : "";

export function InlineGlobalStyles() {
  const inserted = useRef(false);
  useServerInsertedHTML(() => {
    if (inserted.current) return null;
    inserted.current = true;
    return <style id="global-css" dangerouslySetInnerHTML={{ __html: css }} />;
  });
  return null;
}
