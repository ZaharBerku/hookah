import { FC } from "react";

import Link from "@/utils/navigation/link";

interface CityLinksBlockProps {
  block?: {
    id: string;
    lead: string;
    links: { href: string; name: string }[];
  };
}

const CityLinksBlock: FC<CityLinksBlockProps> = ({ block }) => {
  if (!block) return null;
  const { id, lead, links } = block;
  return (
    <nav
      aria-labelledby={id}
      className="w-full mt-12 text-sm leading-relaxed text-black text-opacity-70"
    >
      <span id={id} className="mr-3">
        {lead}
      </span>
      <ul className="inline">
        {links.map(({ href, name }) => (
          <li key={href} className="inline-block mr-3">
            <Link href={href} className="underline">
              {name}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
};

export { CityLinksBlock };
