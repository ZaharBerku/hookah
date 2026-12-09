const IMAGE_EXTENSION = /\.(avif|gif|jpe?g|png|svg|webp)$/i;

const withoutExtension = (name: string) => name.replace(IMAGE_EXTENSION, "");

/** True for alternative text that is only a file name or a slug, which says nothing about the image. */
export const isFileNameAlt = (alt: string, fileName?: string | null) => {
  const text = alt.trim();
  if (!text) return true;
  if (
    fileName &&
    withoutExtension(text) === withoutExtension(fileName.trim())
  ) {
    return true;
  }
  return !/\s/.test(text) && (/[-_]/.test(text) || IMAGE_EXTENSION.test(text));
};

/** The CMS alternative text when it describes the image, otherwise `fallback`. */
export const imageAlt = (
  alternativeText: string | null | undefined,
  fallback: string,
  fileName?: string | null
) =>
  alternativeText && !isFileNameAlt(alternativeText, fileName)
    ? alternativeText.trim()
    : fallback;
