import AssemblyGame from "@/games/assembly/AssemblyGame";
import ru from "@/games/assembly/ru.json";
import css from "@/games/assembly/styles.inline-css";
import uk from "@/games/assembly/uk.json";
import { unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";

import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

export const dynamic = "force-dynamic";

const messages = { uk, ru };
type Props = { params: Promise<{ locale: "uk" | "ru" }> };

async function gameLocale({ params }: Props) {
  const { locale } = await params;
  if (locale !== "uk" && locale !== "ru") notFound();
  return locale;
}

export async function generateMetadata(props: Props) {
  const locale = await gameLocale(props);
  const ui = messages[locale];
  const title = [ui.verb, ui.noun, "•", SITE_NAME].join(" ");
  return {
    title,
    openGraph: {
      title,
      siteName: SITE_NAME,
      images: SITE_OPEN_GRAPH_IMAGES,
      type: "website",
      locale: locale === "uk" ? "uk_UA" : "ru_UA",
      url:
        (process.env.NEXT_PUBLIC_BASE_URL || "https://hookahstore.com.ua") +
        "/" +
        locale +
        "/game/assembly"
    },
    robots: { index: false, follow: false, noarchive: true }
  };
}

export default async function Page(props: Props) {
  const locale = await gameLocale(props);
  unstable_setRequestLocale(locale);
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <AssemblyGame key={locale} ui={messages[locale]} />
    </>
  );
}
