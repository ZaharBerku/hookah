import { ModalType } from "@/componets/molecules/Modals";
import { ModalTypes } from "@/componets/molecules/Modals";
import { getCookie } from "cookies-next";
import { makeObservable, observable, action } from "mobx";

import { subscribeCheckoutChange } from "@/lib/accountChanges";
import type { OrderConfirmation } from "@/lib/customerDelivery";
import { cookiesKeys, modalNames } from "@/utils/variables";

type ModalState = Partial<Record<ModalType, boolean>>;
type ModalData = Partial<Record<ModalType, any>>;
type ModalsProps = Partial<Record<ModalType, ModalTypes>>;

export class Modal {
  types: ModalState | null = null;
  data: ModalData | null = null;
  props: ModalsProps | null = null;
  isShowSpinner: boolean = false;
  private stopCompletion?: () => void;

  constructor() {
    makeObservable(this, {
      props: observable,
      types: observable,
      data: observable,
      isShowSpinner: observable,
      closeModal: action,
      openModal: action,
      showSpinner: action,
      hideSpinner: action
    });
  }

  openCookieModal = () => {
    const isCookies = getCookie(cookiesKeys.isCookies);
    if (!isCookies) {
      this.types = { ...this.types, ModalCookies: true };
      this.props = {
        [modalNames.ModalCookies]: {
          isStopScroll: true
        }
      };
    }
  };

  private clearCompletion() {
    this.stopCompletion?.();
    this.stopCompletion = undefined;
    if (this.data) delete this.data[modalNames.ModalCompletionOrder];
  }

  closeModal = (name: ModalType) => {
    if (name === modalNames.ModalCompletionOrder) this.clearCompletion();
    if (this.types) {
      const copyTypes = { ...this.types };
      delete copyTypes[name];
      this.types = `${copyTypes}` === "{}" ? null : copyTypes;
    }
    if (this.data) {
      const copyData = { ...this.data };
      delete copyData[name];
      this.data = `${copyData}` === "{}" ? null : copyData;
    }

    if (this.props) {
      const copyProps = { ...this.props };
      delete copyProps[name];
      this.props = `${copyProps}` === "{}" ? null : copyProps;
    }
  };

  openModal = (name: ModalType, completion?: OrderConfirmation) => {
    if (name === modalNames.ModalCompletionOrder) {
      this.clearCompletion();
      if (completion) {
        let local = false;
        let guest = !completion.details?.owner;
        this.data = {
          ...this.data,
          [name]: {
            ...completion,
            signingIn: () => {
              local = true;
            }
          }
        };
        this.stopCompletion = subscribeCheckoutChange(
          action((change) => {
            if (guest && change === "guestLogout") return;
            if (guest && local && change === "login") {
              guest = false;
              local = false;
              return;
            }
            this.clearCompletion();
          })
        );
      }
    }
    this.types = { [name]: true, ...this.types };
  };

  showSpinner = () => {
    this.isShowSpinner = true;
  };

  hideSpinner = () => {
    this.isShowSpinner = false;
  };
}
