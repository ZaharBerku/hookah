"use client";

import { Icon, Button } from "@/componets/atoms";
import { CHANGE_LIKES_MUTATION } from "@/query/schema";
import { useMutation } from "@apollo/client";
import cx from "clsx";
import { useTranslations } from "next-intl";
import { FC, useEffect, useRef, useState, MouseEvent } from "react";
import toast from "react-hot-toast";

import { useStores } from "@/hooks";
import {
  getLikeStorage,
  isLiked,
  LikeState,
  toggleLike,
  toLikesCount
} from "@/lib/likes";
import { localStorageKeys } from "@/utils/variables";

interface LikerPops {
  likes: string | number;
  id: string;
  odId: string | number;
}

const Liker: FC<LikerPops> = ({ likes, odId, id }) => {
  const [state, setState] = useState<LikeState>(() => ({
    liked: false,
    count: toLikesCount(likes)
  }));
  const pending = useRef(false);
  const { favorites } = useStores();
  const [changeLikes] = useMutation(CHANGE_LIKES_MUTATION);
  const t = useTranslations("Toaster");
  const tA11y = useTranslations("A11y");

  const handleToggleLike = async (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (pending.current) return;
    pending.current = true;
    try {
      const delta = await toggleLike({
        odId,
        count: state.count,
        storage: getLikeStorage(),
        key: localStorageKeys.likes,
        send: (change) =>
          changeLikes({ variables: { odId: Number(odId), delta: change } }),
        render: (next) => {
          setState(next);
          favorites.sync();
        }
      });
      if (delta !== null) toast.success(delta === 1 ? t("like") : t("dislike"));
    } finally {
      pending.current = false;
    }
  };

  useEffect(() => {
    setState({
      liked: isLiked(getLikeStorage(), localStorageKeys.likes, odId),
      count: toLikesCount(likes)
    });
  }, [likes, odId]);

  return (
    <Button
      data-like={id}
      type="button"
      onClick={handleToggleLike}
      aria-label={tA11y("like", { count: state.count })}
      aria-pressed={state.liked}
      color="second"
      className="flex justify-between overflow-hidden !border-custom-accent-base hover:!border-black md:hover:bg-white group active:bg-white h-10 min-w-16 md:!min-w-23"
    >
      <span className="flex justify-center items-center px-1 flex-[60%] md:flex-[50%]">
        <Icon
          type="LikeIcon"
          className={cx("w-6 h-6 stroke-black md:group-hover:fill-black", {
            "fill-black": state.liked
          })}
        />
      </span>
      <span className="bg-custom-accent-base flex justify-center items-center h-full py-2.5 px-1 w-full flex-[40%] md:flex-[50%] text-xxs leading-5 font-bold text-black">
        {state.count}
      </span>
    </Button>
  );
};

export { Liker };
