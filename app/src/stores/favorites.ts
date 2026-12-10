import { action, computed, makeObservable, observable } from "mobx";

import { forgetLikes, getLikeStorage, readLikedOdIds } from "@/lib/likes";
import { localStorageKeys } from "@/utils/variables";

export class Favorites {
  ids: number[] = [];

  constructor() {
    makeObservable(this, {
      ids: observable.ref,
      count: computed,
      sync: action
    });
    if (typeof window === "undefined") return;
    this.sync();
    window.addEventListener("storage", (event) => {
      if (event.key === null || event.key === localStorageKeys.likes) {
        this.sync();
      }
    });
  }

  get count() {
    return this.ids.length;
  }

  sync = () => {
    const ids = readLikedOdIds(getLikeStorage(), localStorageKeys.likes);
    if (ids.join() !== this.ids.join()) this.ids = ids;
  };

  forget = (odIds: number[]) => {
    forgetLikes(getLikeStorage(), localStorageKeys.likes, odIds);
    this.sync();
  };
}
