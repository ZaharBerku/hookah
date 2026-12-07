import type { ChipGroup } from "@/lib/bongNav";

export const LandingChips = ({
  label,
  groups
}: {
  label: string;
  groups: ChipGroup[];
}) =>
  groups.length ? (
    <nav aria-label={label} className="flex flex-col gap-1 px-2">
      {groups.map((group) => (
        <div key={group.group} className="flex flex-wrap items-center gap-1">
          <span className="text-xs text-gray-600">{group.label}</span>
          {group.items.map(({ slug, name, href }) => (
            <a
              key={slug}
              href={href}
              className="rounded-full border border-light-dark-accent bg-white px-2 py-0.5 text-xs text-black active:bg-gray-200 md:hover:bg-gray-200"
            >
              {name}
            </a>
          ))}
        </div>
      ))}
    </nav>
  ) : null;
