import { FC, Fragment } from "react";

import { parseFaqText } from "@/utils/faqText";
import Link from "@/utils/navigation/link";

interface TextLinksProps {
  text: string;
  locale: "uk" | "ru";
  className?: string;
}

const TextLinks: FC<TextLinksProps> = ({
  text,
  locale,
  className = "underline"
}) => (
  <>
    {parseFaqText(text, locale)
      .flat()
      .map((part, index) =>
        typeof part === "string" ? (
          <Fragment key={index}>{part}</Fragment>
        ) : (
          <Link key={index} href={part.href} className={className}>
            {part.text}
          </Link>
        )
      )}
  </>
);

export { TextLinks };
