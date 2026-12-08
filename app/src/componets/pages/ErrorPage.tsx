import { Typography } from "@/componets/atoms/Typography";

import Link from "@/utils/navigation/link";

interface ErrorPageProps {
  title: string;
  homeLabel: string;
  homeHref: string;
}

const ErrorPage = ({ title, homeLabel, homeHref }: ErrorPageProps) => {
  return (
    <div className="text-center flex flex-col justify-center items-center">
      <div className="relative w-64 h-72">
        <img
          loading="lazy"
          decoding="async"
          className="absolute inset-0 h-full w-full"
          src="/images/oops-grass-avatar.webp"
          alt=""
        />
      </div>
      <Typography tag={"h1"}>{title}</Typography>
      <Link
        href={homeHref}
        className="text-sm text-primary-text underline-offset-1 underline"
      >
        {homeLabel}
      </Link>
    </div>
  );
};

export { ErrorPage };
