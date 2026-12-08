import clsx from "clsx";
import { FC } from "react";

import Link from "@/utils/navigation/link";

interface CityLinksProps {
  label: string;
  links: { href: string; name: string }[];
  className?: string;
}

export const CityLinks: FC<CityLinksProps> = ({
  label,
  links,
  className = "-mt-6"
}) => (
  <nav aria-label={label} className={clsx(className)}>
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
