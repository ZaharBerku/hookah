import Link from "next/link";

import { baseUrl } from "@/utils/seo/alternates";
import { JsonLd } from "@/utils/seo/jsonLd";

interface PageBreadcrumbsProps {
  label: string;
  items: { name: string; path: string }[];
}

export function PageBreadcrumbs({ label, items }: PageBreadcrumbsProps) {
  const current = items.length - 1;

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
      <nav aria-label={label} className="mb-6 md:mb-10">
        <ol className="flex flex-wrap items-center gap-2 text-sm text-muted">
          {items.map(({ name, path }, index) =>
            index === current ? (
              <li key={path} aria-current="page" className="flex gap-2">
                <span aria-hidden="true">/</span>
                {name}
              </li>
            ) : (
              <li key={path} className="flex gap-2">
                {index > 0 && <span aria-hidden="true">/</span>}
                <Link href={path} className="hover:text-primary-text underline">
                  {name}
                </Link>
              </li>
            )
          )}
        </ol>
      </nav>
    </>
  );
}
