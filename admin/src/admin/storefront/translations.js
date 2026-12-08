const en = {
  "storefront.refresh.button": "Refresh site",
  "storefront.refresh.button.product": "Refresh this product on the site",
  "storefront.refresh.success.product": "Product refreshed on the site",
  "storefront.refresh.widget.title": "Site",
  "storefront.refresh.widget.description":
    "The site keeps the catalog in its cache. Press the button after editing products to show the changes now.",
  "storefront.refresh.panel.title": "Site",
  "storefront.refresh.success": "Site refreshed",
  "storefront.refresh.error.NOT_CONFIGURED":
    "Site refresh is not set up in Strapi: set STOREFRONT_REVALIDATE_URL and STOREFRONT_REVALIDATE_SECRET.",
  "storefront.refresh.error.STOREFRONT_NOT_CONFIGURED":
    "The site is not set up to be refreshed: REVALIDATE_SECRET is missing on the site.",
  "storefront.refresh.error.UNAUTHORIZED":
    "The site refused the request: the secret in Strapi does not match the site's secret.",
  "storefront.refresh.error.TIMEOUT": "The site did not answer in time. Try again in a minute.",
  "storefront.refresh.error.UNREACHABLE": "Could not reach the site. Try again later.",
  "storefront.refresh.error.BAD_STATUS":
    "The site answered with an error (HTTP {status}). Try again later.",
  "storefront.refresh.error.REQUEST_FAILED": "Could not send the refresh request to Strapi.",
  "storefront.refresh.error.NOT_PUBLISHED":
    "This product is not published, so the site does not show it. Publish it, and the site updates on its own.",
};

const uk = {
  "storefront.refresh.button": "Оновити сайт",
  "storefront.refresh.button.product": "Оновити цей товар на сайті",
  "storefront.refresh.success.product": "Товар на сайті оновлено",
  "storefront.refresh.widget.title": "Сайт",
  "storefront.refresh.widget.description":
    "Сайт тримає каталог у кеші. Після змін у товарах натисніть кнопку, щоб сайт показав їх одразу.",
  "storefront.refresh.panel.title": "Сайт",
  "storefront.refresh.success": "Сайт оновлено",
  "storefront.refresh.error.NOT_CONFIGURED":
    "Оновлення сайту не налаштоване в Strapi: задайте STOREFRONT_REVALIDATE_URL і STOREFRONT_REVALIDATE_SECRET.",
  "storefront.refresh.error.STOREFRONT_NOT_CONFIGURED":
    "Сайт не налаштований для оновлення: на сайті немає REVALIDATE_SECRET.",
  "storefront.refresh.error.UNAUTHORIZED":
    "Сайт відхилив запит: секрет у Strapi не збігається із секретом сайту.",
  "storefront.refresh.error.TIMEOUT": "Сайт не відповів вчасно. Спробуйте ще раз за хвилину.",
  "storefront.refresh.error.UNREACHABLE": "Не вдалося з'єднатися із сайтом. Спробуйте пізніше.",
  "storefront.refresh.error.BAD_STATUS":
    "Сайт відповів помилкою (HTTP {status}). Спробуйте пізніше.",
  "storefront.refresh.error.REQUEST_FAILED": "Не вдалося надіслати запит на оновлення до Strapi.",
  "storefront.refresh.error.NOT_PUBLISHED":
    "Цей товар не опубліковано, тому сайт його не показує. Опублікуйте його, і сайт оновиться сам.",
};

export const translations = { en, uk };

export const message = (id) => ({ id: `storefront.refresh.${id}`, defaultMessage: uk[`storefront.refresh.${id}`] });
