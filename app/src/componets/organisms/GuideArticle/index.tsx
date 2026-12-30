import type { GuideContent } from "@/guides/content";
import type { FC } from "react";

import { GuideRuntime } from "./GuideRuntime";

interface GuideArticleProps {
  content: GuideContent;
  html: string;
}

const GuideArticle: FC<GuideArticleProps> = ({ content, html }) => (
  <article data-blog-article>
    <style dangerouslySetInnerHTML={{ __html: content.css }} />
    <GuideRuntime id={content.id} html={html} strings={content.strings} />
  </article>
);

export { GuideArticle };
