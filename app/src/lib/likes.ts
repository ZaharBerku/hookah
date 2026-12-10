export type LikeDelta = 1 | -1;

export type LikeStorage = Pick<Storage, "getItem" | "setItem">;

export type LikeState = { liked: boolean; count: number };

type ToggleLikeOptions = {
  odId: string | number;
  count: number;
  storage: LikeStorage | null;
  key: string;
  send: (delta: LikeDelta) => Promise<unknown>;
  render: (state: LikeState) => void;
};

const sameId = (left: unknown, right: unknown) =>
  String(left) === String(right);

export const getLikeStorage = (): LikeStorage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export const toLikesCount = (value: unknown) => {
  const count = Math.round(Number(value));
  return Number.isFinite(count) && count > 0 ? count : 0;
};

const readLikedIds = (storage: LikeStorage | null, key: string): unknown[] => {
  try {
    const value = JSON.parse(storage?.getItem(key) || "null");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};

export const MAX_FAVORITES = 100;

export const readLikedOdIds = (
  storage: LikeStorage | null,
  key: string
): number[] => {
  const ids = readLikedIds(storage, key)
    .map((id) => (typeof id === "string" && id.trim() ? Number(id) : id))
    .filter(
      (id): id is number => Number.isSafeInteger(id) && (id as number) >= 0
    );
  return Array.from(new Set(ids));
};

export const latestFavorites = (ids: number[], max = MAX_FAVORITES) =>
  ids.slice(-max).reverse();

export const forgetLikes = (
  storage: LikeStorage | null,
  key: string,
  odIds: number[]
) => {
  if (!odIds.length) return true;
  const kept = readLikedIds(storage, key).filter(
    (id) => !odIds.some((odId) => sameId(id, odId))
  );
  try {
    storage?.setItem(key, JSON.stringify(kept));
    return true;
  } catch {
    return false;
  }
};

export const isLiked = (
  storage: LikeStorage | null,
  key: string,
  odId: string | number
) => readLikedIds(storage, key).some((id) => sameId(id, odId));

const setLiked = (
  storage: LikeStorage | null,
  key: string,
  odId: string | number,
  liked: boolean
) => {
  const others = readLikedIds(storage, key).filter((id) => !sameId(id, odId));
  try {
    storage?.setItem(key, JSON.stringify(liked ? [...others, odId] : others));
    return true;
  } catch {
    return false;
  }
};

export const readLikesResult = (result: unknown): number | null => {
  const likes = (
    result as { data?: { changeProductLikesByOdId?: { likes?: unknown } } }
  )?.data?.changeProductLikesByOdId?.likes;
  return Number.isInteger(likes) && (likes as number) >= 0
    ? (likes as number)
    : null;
};

export const toggleLike = async ({
  odId,
  count,
  storage,
  key,
  send,
  render
}: ToggleLikeOptions): Promise<LikeDelta | null> => {
  const liked = !isLiked(storage, key, odId);
  const delta: LikeDelta = liked ? 1 : -1;
  setLiked(storage, key, odId, liked);
  render({ liked, count: Math.max(0, count + delta) });
  let likes: number | null;
  try {
    likes = readLikesResult(await send(delta));
  } catch {
    likes = null;
  }
  if (likes === null) {
    setLiked(storage, key, odId, !liked);
    render({ liked: !liked, count });
    return null;
  }
  render({ liked, count: likes });
  return delta;
};
