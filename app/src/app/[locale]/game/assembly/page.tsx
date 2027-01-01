import AssemblyGame from "@/games/assembly/AssemblyGame";
import ru from "@/games/assembly/ru.json";
import css from "@/games/assembly/styles.inline-css";
import uk from "@/games/assembly/uk.json";
import { unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

const messages = { uk, ru };
type Props = { params: Promise<{ locale: "uk" | "ru" }> };

async function gameLocale({ params }: Props) {
  const { locale } = await params;
  if (locale !== "uk" && locale !== "ru") notFound();
  return locale;
}

export async function generateMetadata(props: Props) {
  const ui = messages[await gameLocale(props)];
  return {
    title: [ui.verb, ui.noun, "• Hookah Store"].join(" "),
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
