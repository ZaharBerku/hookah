"use client";

import { Icon } from "@/componets/atoms/Icon";
import clsx from "clsx";
import { useState } from "react";

import type { Profile } from "@/lib/accountClient";

interface CustomerAvatarProps {
  profile: Pick<Profile, "avatarVersion" | "name" | "lastName">;
  alt?: string;
  className?: string;
}

export function CustomerAvatar({
  profile: { avatarVersion, name, lastName },
  alt = "",
  className
}: CustomerAvatarProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const shape = clsx("shrink-0 rounded-full bg-custom-accent-base", className);
  if (avatarVersion && failed !== avatarVersion) {
    return (
      <img
        src={"/api/account/avatar?v=" + avatarVersion}
        width={256}
        height={256}
        alt={alt}
        className={clsx("object-cover", shape)}
        onError={() => setFailed(avatarVersion)}
      />
    );
  }
  const initials = [name, lastName]
    .map((value) => Array.from(value ?? "")[0] ?? "")
    .join("")
    .toLocaleUpperCase("uk");
  return (
    <span
      aria-hidden="true"
      className={clsx(
        "flex items-center justify-center text-base-xl text-primary-content",
        shape
      )}
    >
      {initials || (
        <Icon
          type="UserIcon"
          className="h-1/2 w-1/2 [&_path]:stroke-secondary-base"
        />
      )}
    </span>
  );
}
