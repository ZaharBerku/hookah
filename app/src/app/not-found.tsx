"use client";

import { ErrorPage } from "@/componets/pages";

export default function NotFound() {
  return (
    <html lang="uk">
      <body>
        <ErrorPage
          title="Упппс... Сторінку не знайдено."
          homeLabel="На головну сторінку"
          homeHref="/uk"
        />
      </body>
    </html>
  );
}
