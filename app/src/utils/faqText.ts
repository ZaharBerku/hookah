type FaqPart = string | { text: string; href: string };

const isInternalPath = (path: string) =>
  path.startsWith("/") &&
  !path.includes("//") &&
  !/[\\\s\p{Cc}]/u.test(path) &&
  !/[a-z][a-z0-9+.-]*:/i.test(path);

const parseParagraph = (paragraph: string, locale: "uk" | "ru"): FaqPart[] => {
  const parts: FaqPart[] = [];
  const linkStart = /(?<!!)\[([^\]\n]+)\]\(/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = linkStart.exec(paragraph)) !== null) {
    const start = linkStart.lastIndex;
    let end = start;
    let depth = 1;

    for (; end < paragraph.length && paragraph[end] !== "\n"; end++) {
      if (paragraph[end] === "(") depth++;
      if (paragraph[end] === ")" && --depth === 0) break;
    }
    if (depth !== 0) continue;

    if (cursor < match.index) parts.push(paragraph.slice(cursor, match.index));
    const text = match[1];
    const path = paragraph.slice(start, end);
    if (isInternalPath(path)) {
      const href = /^\/(uk|ru)(?:\/|[?#]|$)/.test(path)
        ? path
        : `/${locale}${path === "/" ? "" : path}`;
      parts.push({ text, href });
    } else {
      parts.push(text);
    }
    cursor = end + 1;
    linkStart.lastIndex = cursor;
  }

  if (cursor < paragraph.length) parts.push(paragraph.slice(cursor));
  return parts;
};

export const parseFaqText = (text: string, locale: "uk" | "ru"): FaqPart[][] =>
  text.split(/\n{2,}/).map((paragraph) => parseParagraph(paragraph, locale));

export const faqPlainText = (text: string): string =>
  parseFaqText(text, "uk")
    .map((parts) =>
      parts
        .map((part) => (typeof part === "string" ? part : part.text))
        .join("")
    )
    .join("\n\n");
