export function linkDensityAdvice(words, links) {
  if (words < 100)
    return links === 0
      ? `0 links in ${words} word${words === 1 ? "" : "s"} (guide: at least one link)`
      : null;
  if (links * 100 < words * 3 || links * 100 > words * 5)
    return `${links} link${links === 1 ? "" : "s"} in ${words} word${words === 1 ? "" : "s"} (guide: 3–5 per 100 words)`;
  return null;
}

export function faqLinksAdvice(links) {
  if (links < 2 || links > 5)
    return `${links} distinct FAQ link${links === 1 ? "" : "s"} (guide: 2–5)`;
  return null;
}
