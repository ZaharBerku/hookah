import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const load = createLoader({});
const { Skeleton } = load(resolve(src, "componets/atoms/Skeleton/index.tsx"));

const render = (props) =>
  renderToStaticMarkup(
    React.createElement(
      Skeleton,
      props,
      React.createElement("span", null, "Price")
    )
  );

test("the skeleton keeps its box and animates the gradient over hidden content", () => {
  const html = render({ className: "w-7 h-7 md:w-9 md:h-9 rounded-full" });
  assert.doesNotMatch(html, /data-loaded=/);
  const classes = html.match(/^<div class="([^"]+)"/)[1].split(" ");
  for (const name of [
    "relative",
    "overflow-hidden",
    "w-7",
    "h-7",
    "md:w-9",
    "md:h-9",
    "rounded-full",
    "bg-zinc-200",
    "dark:bg-zinc-100",
    "before:-translate-x-full",
    "before:animate-[shimmer_2s_infinite]",
    "before:via-zinc-300",
    "dark:before:via-zinc-700/10",
    "after:bg-zinc-200"
  ]) {
    assert.ok(classes.includes(name), name);
  }
  assert.match(
    html,
    /<div class="opacity-0 [^"]*"><span>Price<\/span><\/div><\/div>$/
  );
  const config = load(resolve(src, "../tailwind.config.ts")).default;
  assert.equal(
    config.theme.extend.keyframes.shimmer["100%"].transform,
    "translateX(100%)"
  );
});

test("the card image skeleton fills its positioned parent", () => {
  const { CardHeader } = load(
    resolve(src, "componets/organisms/CardSkeleton/CardHeader.tsx")
  );
  const html = renderToStaticMarkup(React.createElement(CardHeader));
  const classes = html
    .match(/<div class="([^"]+)"><div class="([^"]+)"/)[2]
    .split(" ");
  assert.ok(!classes.includes("relative"));
  for (const name of ["absolute", "h-full", "inset-0", "rounded-lg"]) {
    assert.ok(classes.includes(name), name);
  }
});

test("loading reveals the same children and stops the shimmer", () => {
  const html = render({ isLoaded: true });
  assert.match(html, /^<div data-loaded="true" class="group /);
  for (const name of [
    "data-[loaded=true]:!bg-transparent",
    "data-[loaded=true]:before:animate-none",
    "data-[loaded=true]:before:opacity-0",
    "data-[loaded=true]:after:opacity-0",
    "group-data-[loaded=true]:opacity-100"
  ]) {
    assert.ok(html.includes(name), name);
  }
  assert.match(html, /<span>Price<\/span><\/div><\/div>$/);
});

test("Tailwind preserves the default duration and custom transitions", async () => {
  const postcss = appRequire("postcss");
  const tailwind = appRequire("tailwindcss");
  const config = load(resolve(src, "../tailwind.config.ts")).default;
  const { root } = await postcss([
    tailwind({
      ...config,
      content: [{ raw: "transition transition-background transition-height" }]
    })
  ]).process("@tailwind utilities;", { from: undefined });

  const declaration = (selector, property) =>
    root.nodes
      .find((rule) => rule.selector === selector)
      ?.nodes.find((node) => node.prop === property)?.value;

  assert.equal(declaration(".transition", "transition-duration"), "250ms");
  assert.equal(
    declaration(".transition-background", "transition"),
    "background 250ms ease"
  );
  assert.equal(
    declaration(".transition-height", "transition"),
    "height 250ms ease"
  );
});
