const privatePage =
  /^((?:https?:\/\/[^/?#]+)?(?:\/(?:uk|ru))?\/(?:account(?:\/profile)?|orders|cart\/checkout))(?:[/?#].*)?$/;

export const isPrivatePage = (address: string) => privatePage.test(address);

/** Drops the query, the hash and nested identifiers from the address of a private page. */
export const publicAddress = (address: string) =>
  address.replace(privatePage, "$1");

/** The same for a request, where the store's own API gets a city or a photo version in the query. */
export const publicRequest = (address: string) =>
  publicAddress(address).replace(
    /^((?:https?:\/\/[^/?#]+)?\/api\/[^?#]*).*$/,
    "$1"
  );
