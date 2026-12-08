import { FC } from "react";

import Link from "@/utils/navigation/link";

interface CityLinksProps {
  label: string;
  links: { href: string; name: string }[];
}

export const CityLinks: FC<CityLinksProps> = ({ label, links }) => (
  <nav aria-label={label} className="-mt-6">
    <ul className="flex flex-wrap gap-x-4 gap-y-2 text-sm leading-relaxed">
      {links.map(({ href, name }) => (
        <li key={href}>
          <Link href={href} className="text-black text-opacity-70 underline">
            {name}
          </Link>
        </li>
      ))}
    </ul>
  </nav>
);
