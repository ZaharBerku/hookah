import { lazy, Suspense } from "react";

import { Link } from "@/utils/navigation";

const Card = lazy(() => import("./Card"));

export const assemblyPath = "/game/assembly";
export const isSecretArticle = (query: string) => query.trim() === "000";

export const SecretArticle = () => (
  <Suspense fallback={<span>№ 000</span>}>
    <Card />
  </Suspense>
);

export const SecretArticleLink = ({ onClick }: { onClick?: () => void }) => (
  <Link
    href={assemblyPath}
    prefetch={false}
    onClick={onClick}
    className="block"
    style={{ maxWidth: 480 }}
  >
    <SecretArticle />
  </Link>
);
