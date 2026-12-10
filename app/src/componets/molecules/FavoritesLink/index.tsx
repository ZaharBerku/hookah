"use client";

import { Icon } from "@/componets/atoms";
import { observer } from "mobx-react-lite";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { useStores } from "@/hooks";
import { Link } from "@/utils/navigation";

const FavoritesLink = observer(() => {
  const t = useTranslations("A11y");
  const { favorites } = useStores();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const count = mounted ? favorites.count : 0;

  return (
    <Link
      href="/favorites"
      prefetch={false}
      aria-label={count ? t("favoritesWithCount", { count }) : t("favorites")}
      className="relative hidden p-2 md:block"
    >
      <Icon type="LikeIcon" className="h-8 w-8 [&_path]:stroke-white" />
      {count > 0 && (
        <span
          aria-hidden="true"
          className="absolute right-0 top-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-xs font-semibold text-black"
        >
          {count > 99 ? "99+" : count}
        </span>
      )}
    </Link>
  );
});

export { FavoritesLink };
