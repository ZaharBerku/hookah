import { Typography } from "@/componets/atoms/Typography";
import Image from "next/image";
import Link from "next/link";

interface ErrorPageProps {
  title: string;
  homeLabel: string;
  homeHref: string;
}

const ErrorPage = ({ title, homeLabel, homeHref }: ErrorPageProps) => {
  return (
    <div className="text-center flex flex-col justify-center items-center">
      <div className="relative w-64 h-72">
        <Image
          fill
          loading="lazy"
          unoptimized
          src={"/images/oops-grass-avatar.webp"}
          sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
          alt=""
          aria-hidden="true"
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
