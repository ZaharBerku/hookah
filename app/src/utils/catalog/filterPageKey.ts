// The key travels in the page HTML, where a path-shaped value reads as a link to crawl.
export const encodeFilterPage = (page: string) =>
  page.replace(/^\//, "").replace(/\//g, ":");

export const decodeFilterPage = (key: string) =>
  key.startsWith("/") ? key : `/${key.replace(/:/g, "/")}`;
