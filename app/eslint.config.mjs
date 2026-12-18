import js from "@eslint/js";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import prettier from "eslint-config-prettier";
import unusedImports from "eslint-plugin-unused-imports";

const imageMessage =
  "Render the stored CMS files with <img>; the image optimizer is not used.";

const config = [
  ...nextCoreWebVitals,
  js.configs.recommended,
  prettier,
  {
    plugins: { "unused-imports": unusedImports },
    rules: {
      "no-duplicate-case": "off",
      "no-unused-vars": "warn",
      "no-func-assign": "error",
      "unused-imports/no-unused-imports": "error",
      "@next/next/no-img-element": "off",
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "next/image", message: imageMessage },
            { name: "next/legacy/image", message: imageMessage }
          ]
        }
      ]
    }
  }
];

export default config;
