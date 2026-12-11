import { Button } from "@/componets/atoms/Button";
import { Field } from "@/componets/atoms/Field";
import { CHECK_PROMOCODE } from "@/query/promocode";
import { useLazyQuery } from "@apollo/client";
import clsx from "clsx";
import { setCookie, getCookie, deleteCookie } from "cookies-next";
import { when } from "mobx";
import { useTranslations } from "next-intl";
import { ChangeEvent, FC, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import { cookiesKeys } from "@/utils/variables";

interface PromocodeFieldProps {}

const PromocodeField: FC<PromocodeFieldProps> = () => {
  const { cart } = useStores();
  const [checkPromocode, { loading }] = useLazyQuery(CHECK_PROMOCODE);
  const t = useTranslations("Button.Promocode");
  const messages = useCheckoutReadMessages();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isPromocodeActive, setIsPromocodeActive] = useState(false);
  const [value, setValue] = useState("");
  const activeCheck = useRef<AbortController | null>(null);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    activeCheck.current?.abort();
    if (isPromocodeActive) {
      setIsPromocodeActive(false);
    }
    if (errorMessage) {
      setErrorMessage(null);
    }
    const value = event.target.value;
    setValue(value);
  };

  const handleCheckPromocode = async (initValue?: string) => {
    const code = initValue ?? value;
    activeCheck.current?.abort();
    const check = new AbortController();
    activeCheck.current = check;
    const result = await checkPromocode({ variables: { name: code } }).catch(
      () => null
    );
    if (result?.data && cart.loading) {
      try {
        await when(() => !cart.loading, { signal: check.signal });
      } catch {
        return;
      }
    }
    if (check.signal.aborted) return;
    const rows = result?.data?.promocodes?.data;
    if (result?.error || !Array.isArray(rows)) {
      setErrorMessage(messages.promocode);
      return;
    }
    const promocode = rows.at(0)?.attributes;
    const now = Date.now();
    if (
      !promocode?.numberOfUses ||
      !(
        Date.parse(promocode.dateStart) <= now &&
        now <= Date.parse(promocode.dateEnd)
      )
    ) {
      cart.setPromocode(null);
      deleteCookie(cookiesKeys.promocode);
      setIsPromocodeActive(false);
      setErrorMessage(t("invalid"));
      return;
    }
    if (cart.refreshFailed) {
      setErrorMessage(messages.promocode);
      return;
    }
    if (promocode.minAmount > cart.promocodeAmount) {
      cart.setPromocode(null);
      deleteCookie(cookiesKeys.promocode);
      setIsPromocodeActive(false);
      setErrorMessage(t("minAmount", { amount: String(promocode.minAmount) }));
      return;
    }
    setCookie(cookiesKeys.promocode, code, { maxAge: 60 * 60 });
    cart.setPromocode(promocode);
    setIsPromocodeActive(true);
    setErrorMessage(null);
    if (!initValue) toast.success(t("activatedToast"));
  };

  useEffect(() => {
    const savedCode = getCookie(cookiesKeys.promocode);
    if (savedCode) {
      setValue(savedCode);
      handleCheckPromocode(savedCode);
    }
    return () => activeCheck.current?.abort();
  }, []);

  return (
    <Field
      value={value}
      onChange={handleChange}
      name={"name"}
      isError={Boolean(errorMessage)}
      helperText={
        errorMessage ? errorMessage : isPromocodeActive ? t("activated") : ""
      }
      placeholder={t("placeholder")}
      classes={{
        containerInput: clsx("gap-3 pr-0 !rounded-md", {
          "!border-sour": value && isPromocodeActive
        }),
        label: clsx({ "!text-sour-text": value && isPromocodeActive }),
        helperText: clsx({ "!text-sour-text": value && isPromocodeActive })
      }}
      sideElements={{
        right: (
          <Button
            onClick={() => handleCheckPromocode()}
            color="accent"
            disabled={loading}
            type="button"
            rounded="none"
            className="!h-12 md:!h-full -mr-px md:mr-0 px-3 !text-base md:px-6 !rounded-r-md"
          >
            {t("text")}
          </Button>
        )
      }}
      label={t("label")}
      full
    />
  );
};

export { PromocodeField };
