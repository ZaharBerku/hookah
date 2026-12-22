import { SITE_NAME } from "@/utils/seo/openGraph";

export function brandListingMetadata({
  title,
  description,
  images,
  url,
  locale
}: {
  title: string;
  description: string;
  images: { url: string }[];
  url: string;
  locale: "uk" | "ru";
}) {
  return {
    title,
    description,
    twitter: {
      ...(images.length ? { card: "summary_large_image" as const } : {}),
      title,
      description,
      images
    },
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images,
      type: "website" as const,
      url,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
