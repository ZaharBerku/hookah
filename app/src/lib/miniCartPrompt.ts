const DISMISSED_KEY = "mini-cart-dismissed";

let dismissed = false;

export const isMiniCartDismissed = () => {
  if (dismissed) return true;
  try {
    return window.sessionStorage.getItem(DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
};

export const dismissMiniCart = () => {
  dismissed = true;
  try {
    window.sessionStorage.setItem(DISMISSED_KEY, "1");
  } catch {
    /* sessionStorage may be unavailable */
  }
};
