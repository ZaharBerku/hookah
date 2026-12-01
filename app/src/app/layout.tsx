import { ReactNode } from "react";

import { InlineGlobalStyles } from "./InlineGlobalStyles";

export default function RootLayout({
  children
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <>
      <InlineGlobalStyles />
      {children}
    </>
  );
}
