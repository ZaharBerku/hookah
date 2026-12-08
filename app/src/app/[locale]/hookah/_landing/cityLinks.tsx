import Link from "next/link";
import { FC } from "react";

interface HookahCityLinksProps {
  locale: "uk" | "ru";
  label: string;
  cities: { slug: string; name: string }[];
}

export const HookahCityLinks: FC<HookahCityLinksProps> = ({
  locale,
  label,
  cities
}) => (
  <nav aria-label={label} className="-mt-6">
    <ul className="flex flex-wrap gap-x-4 gap-y-2 text-sm leading-relaxed">
      {cities.map(({ slug, name }) => (
        <li key={slug}>
          <Link
            href={`/${locale}/hookah/${slug}`}
            className="text-black text-opacity-70 underline"
          >
            {name}
          </Link>
        </li>
      ))}
    </ul>
  </nav>
);
