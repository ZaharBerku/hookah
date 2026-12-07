import type { TypeTile } from "@/lib/bongNav";

export const BongTypeTiles = ({
  label,
  tiles
}: {
  label: string;
  tiles: TypeTile[];
}) =>
  tiles.length ? (
    <nav aria-label={label} className="flex flex-wrap gap-1 px-2">
      {tiles.map(({ slug, name, href, countText }) => (
        <a
          key={slug}
          href={href}
          className="flex grow items-baseline justify-between gap-2 rounded-xl border border-light-dark-accent bg-white px-2 py-1 text-xs text-black active:bg-gray-200 md:grow-0 md:hover:bg-gray-200"
        >
          <span className="font-bold">{name}</span>
          <span className="text-gray-600">{countText}</span>
        </a>
      ))}
    </nav>
  ) : null;
