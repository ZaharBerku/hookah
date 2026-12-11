import { FC } from "react";

import Link from "@/utils/navigation/link";

export interface BrandLinkGroup {
  name: string;
  href: string;
  brands: { name: string; href: string }[];
}

interface BrandLinksProps {
  title: string;
  groups: BrandLinkGroup[];
}

const BrandLinks: FC<BrandLinksProps> = ({ title, groups }) => {
  if (!groups.length) return null;
  return (
    <nav
      aria-label={title}
      className="flex flex-col w-full max-w-4xl gap-4 mt-12 mx-auto"
    >
      <p className="text-base-lg font-bold text-black">{title}</p>
      {groups.map(({ name, href, brands }) => (
        <div key={href} className="flex flex-col gap-2">
          <Link href={href} className="text-sm font-bold text-black underline">
            {name}
          </Link>
          {brands.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {brands.map((brand) => (
                <li key={brand.href}>
                  <Link
                    href={brand.href}
                    className="inline-flex min-h-9 items-center rounded-full bg-light px-3 text-sm text-black md:hover:bg-black md:hover:text-white"
                  >
                    {brand.name}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </nav>
  );
};

export { BrandLinks };
