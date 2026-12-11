import { FC } from "react";

import Link from "@/utils/navigation/link";

interface CityMenuProps {
  summary: string;
  links: { href: string; name: string }[];
}

const CityMenu: FC<CityMenuProps> = ({ summary, links }) =>
  links.length > 1 ? (
    <details className="text-sm text-black text-opacity-70">
      <summary className="cursor-pointer w-fit font-medium text-black">
        {summary}
      </summary>
      <ul className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
        {links.map(({ href, name }) => (
          <li key={href}>
            <Link href={href} className="underline">
              {name}
            </Link>
          </li>
        ))}
      </ul>
    </details>
  ) : null;

export { CityMenu };
