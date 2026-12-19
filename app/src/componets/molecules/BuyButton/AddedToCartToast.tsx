"use client";

import toast from "react-hot-toast";

import { Link } from "@/utils/navigation";

export const ADDED_TO_CART_TOAST_ID = "added-to-cart";

export const showAddedToCartToast = ({
  added,
  goToCart
}: {
  added: string;
  goToCart: string;
}) =>
  toast.success(
    (current) => (
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>{added}</span>
        <Link
          href="/cart"
          onClick={() => toast.dismiss(current.id)}
          className="font-semibold text-primary-text underline underline-offset-2 whitespace-nowrap"
        >
          {goToCart}
        </Link>
      </span>
    ),
    { id: ADDED_TO_CART_TOAST_ID, duration: 3500 }
  );
