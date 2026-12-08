import { Icon } from "@/componets/atoms/Icon";
import clsx from "clsx";

import Link from "@/utils/navigation/link";
import { baseUrl } from "@/utils/seo/alternates";
import type { BreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { JsonLd } from "@/utils/seo/jsonLd";

export function Breadcrumb({ label, items }: BreadcrumbProps) {
  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: items.map(({ name, path }, index) => ({
            "@type": "ListItem",
            position: index + 1,
            name,
            item: `${baseUrl()}${path}`
          }))
        }}
      />
      <nav aria-label={label} className="mb-10 min-w-0 max-w-full">
        <ol className="flex gap-1 items-center mb-2 md:mb-8 overflow-hidden">
          {items.map(({ name, path }, index) => {
            const current = index === items.length - 1;
            return (
              <li
                key={path}
                className={clsx(
                  "text-muted font-medium group gap-1 items-center",
                  current
                    ? "hidden md:flex min-w-0"
                    : index === 0
                      ? "flex shrink-0"
                      : index === items.length - 2
                        ? "flex min-w-0 md:shrink-0"
                        : "hidden md:flex shrink-0"
                )}
              >
                {current ? (
                  <span aria-current="page" className="p-1 truncate">
                    {name}
                  </span>
                ) : (
                  <>
                    <Link
                      className="p-1 text-inherit truncate hover:text-primary-hover"
                      href={path}
                      aria-label={index === 0 ? name : undefined}
                    >
                      {index === 0 ? (
                        <Icon
                          className="w-6 h-6 fill-primary-base active:fill-primary-hover md:group-hover:fill-primary-hover"
                          type="HomeIcon"
                        />
                      ) : (
                        name
                      )}
                    </Link>
                    <Icon
                      type="ChevronRightIcon"
                      className={clsx(
                        "stroke-primary-base stroke-2 w-4 h-4 group-hover:stroke-primary-hover shrink-0",
                        (index === items.length - 2 || items.length === 2) &&
                          "hidden md:block"
                      )}
                    />
                  </>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
    </>
  );
}
