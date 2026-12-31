import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const switchToRu = (
  t,
  { alternate, blog = false, pathname, search = "", variant }
) => {
  const calls = [];
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  t.after(() => {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  });
  globalThis.document = {
    head: {
      querySelector: (selector) => {
        assert.equal(selector, 'link[rel="alternate"][hreflang="ru"]');
        return alternate ? { href: alternate } : null;
      }
    },
    querySelector: (selector) => {
      assert.equal(selector, "[data-blog-article]");
      return blog ? {} : null;
    }
  };
  globalThis.window = { location: { search } };
  const { SwitchLanguage } = createLoader({
    "next-intl": {
      useLocale: () => "uk",
      useTranslations: () => (key) => key
    },
    "@/utils/navigation": {
      locales: ["uk", "ru"],
      usePathname: () => pathname,
      useRouter: () => ({ replace: (...args) => calls.push(args) })
    }
  })(join(src, "componets/molecules/SwitchLanguage/index.tsx"));
  const view = SwitchLanguage({ variant });
  const group =
    variant === "segmented" ? view : view.props.children.props.children;
  group.props.children.find(({ props }) => props.lang === "ru").props.onClick();
  return calls;
};

test("language switching uses the actual alternate slug, not a colliding foreign article", (t) => {
  assert.deepEqual(
    switchToRu(t, {
      pathname: "/blog/a",
      blog: true,
      alternate: "https://hookahstore.com.ua/ru/blog/b",
      search: "?utm_source=source"
    }),
    [["/blog/b?utm_source=source", { locale: "ru" }]]
  );
});

test("an untranslated article switches to the other blog index even if its slug exists there", (t) => {
  assert.deepEqual(switchToRu(t, { pathname: "/blog/a", blog: true }), [
    ["/blog", { locale: "ru" }]
  ]);
});

test("a non-blog page also follows its own alternate and retains the search", (t) => {
  assert.deepEqual(
    switchToRu(t, {
      pathname: "/hookah/brand",
      alternate: "https://hookahstore.com.ua/ru/hookah/other-brand",
      search: "?page=2"
    }),
    [["/hookah/other-brand?page=2", { locale: "ru" }]]
  );
});

test("a non-blog page with no alternate uses the existing locale switch behavior", (t) => {
  assert.deepEqual(switchToRu(t, { pathname: "/cart", search: "?foo=bar" }), [
    ["/cart", { locale: "ru" }]
  ]);
});

test("a search with square brackets is dropped so the pathname compiler cannot fail", (t) => {
  assert.deepEqual(
    switchToRu(t, {
      pathname: "/hookah/brand",
      alternate: "https://hookahstore.com.ua/ru/hookah/brand",
      search: "?filter[brand]=x"
    }),
    [["/hookah/brand", { locale: "ru" }]]
  );
});

test("the sign-in page keeps only a checked way back in the other language", (t) => {
  for (const variant of ["inline", "segmented"])
    for (const [search, address] of [
      ["?returnTo=/uk/cart/checkout", "/account?returnTo=%2Fcart%2Fcheckout"],
      [
        "?email=a%40example.test&returnTo=%2Fuk%2Fhookah%3Ffilter%5Bbrand%5D%3Dx%26page%3D2",
        "/account?returnTo=%2Fhookah%3Ffilter%255Bbrand%255D%3Dx%26page%3D2"
      ],
      ["?email=a%40example.test", "/account"],
      ["?returnTo=//evil.test", "/account"],
      ["?returnTo=//", "/account"],
      ["?returnTo=/uk/cart&returnTo=/uk", "/account"],
      ["", "/account"]
    ])
      assert.deepEqual(
        switchToRu(t, { pathname: "/account", search, variant }),
        [[address, { locale: "ru" }]],
        variant + search
      );
  assert.deepEqual(
    switchToRu(t, { pathname: "/account/profile", search: "?returnTo=/uk" }),
    [["/account/profile", { locale: "ru" }]]
  );
});
