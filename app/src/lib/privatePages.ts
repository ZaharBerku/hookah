const privatePage =
  /^((?:https?:\/\/[^/?#]+)?(?:\/(?:uk|ru))?\/(?:account(?:\/profile)?|orders|cart\/checkout))(?:[/?#].*)?$/;

export const isPrivatePage = (address: string) => privatePage.test(address);

/** Drops the query, the hash and nested identifiers from the address of a private page. */
export const publicAddress = (address: string) =>
  address.replace(privatePage, "$1");
