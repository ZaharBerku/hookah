"use strict";

const { ParseError, attribute, openingTags, textOf } = require("../html");

const VARIANT_LABEL = "Вид";

const sectionBetween = (page, startPattern, endMarkers) => {
  const start = startPattern.exec(page);
  if (!start) return null;
  const ends = endMarkers.map((marker) => page.indexOf(marker, start.index)).filter((index) => index !== -1);
  return page.slice(start.index, ends.length ? Math.min(...ends) : undefined);
};

const fieldValue = (info, label) => {
  const match = new RegExp(`${label}\\s*<\\/span>\\s*<span[^>]*>([\\s\\S]*?)<\\/span>`).exec(info);
  return match ? textOf(match[1]) : null;
};

const variantOptions = (info) => {
  const options = [];
  for (const block of info.split(/(?=<div class="one-card__color")/).slice(1)) {
    const label = /<span[^>]*>([\s\S]*?)<\/span>/.exec(block);
    if (!label || textOf(label[1]) !== VARIANT_LABEL) continue;
    const list = block.slice(0, block.indexOf("</ul>") === -1 ? undefined : block.indexOf("</ul>"));
    for (const [, item] of list.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)) {
      const swatch = openingTags(item, "a")[0];
      const input = openingTags(item, "input").find(([tag]) => attribute(tag, "type") === "radio");
      const name = swatch ? (attribute(swatch[0], "title") ?? "").trim() : "";
      if (!name) throw new ParseError("variant without a name");
      options.push({ name, id: input ? attribute(input[0], "value") : null });
    }
  }
  return options;
};

const productImages = (page, baseUrl) => {
  const images = [];
  for (const [, inner] of page.matchAll(/<div class="big-image">\s*(<a\b[^>]*>)/g)) {
    const href = attribute(inner, "href");
    if (!href) continue;
    const absolute = new URL(href, baseUrl).href;
    if (!images.includes(absolute)) images.push(absolute);
  }
  return images;
};

module.exports = { fieldValue, productImages, sectionBetween, variantOptions };
