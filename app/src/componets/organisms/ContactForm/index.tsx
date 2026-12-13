"use client";

import { Field, FieldFormat, Typography } from "@/componets/atoms";
import { Autocomplete } from "@/componets/molecules";
import axios from "axios";
import clsx from "clsx";
import type { FormikValues } from "formik";
import { useLocale, useTranslations } from "next-intl";
import { type ChangeEvent, type FC, type Key, useId, useState } from "react";

import { useAsyncList } from "@/hooks/index";
import {
  ADDRESS_LIMITS,
  DELIVERY_TYPES,
  type DeliveryType
} from "@/lib/delivery";
import { UA_PHONE_FORMAT, normalizeUaPhoneDigits } from "@/lib/phone";
import type { OptionsType } from "@/utils/types";

interface ContactFormProps {
  formik: FormikValues;
}

const ADDRESS_AUTOCOMPLETE = {
  street: "address-line1",
  house: "off",
  apartment: "address-line2"
};

const ContactForm: FC<ContactFormProps> = ({ formik }) => {
  const currentLocation = useLocale();
  const t = useTranslations("ContactForm");
  // const localeUser = useGetLocaleUser()
  const [selectCityRef, setSlectCityRef] = useState<Key | null>("");
  const courierNoteId = useId();

  const fetchNovaPoshta = async (query: any) => {
    const { data } = await axios.get("/api/novaposhta", {
      params: query
    });

    return data;
  };

  const listWarehouses = useAsyncList<any>({
    initialQuery: {
      location: currentLocation,
      method: "getWarehouses"
    },
    asyncFunction: async (query) => {
      const { data } = await fetchNovaPoshta(query);
      const options = data.map((item: any) => {
        return { label: item.Description, value: item.Ref };
      });
      return options;
    }
  });

  const list = useAsyncList<any>({
    initialQuery: {
      location: currentLocation,
      cityName: formik.values.city
    },
    asyncFunction: async (query) => {
      const { data } = await fetchNovaPoshta(query);
      const options = data.at(0).Addresses.map((item: any) => {
        return { label: item.Present, value: item.Ref };
      });
      return options;
    }
  });

  const handleChangeCity = async (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    list.fetch({
      cityName: value,
      location: currentLocation
    });
    formik.setFieldValue("city", value);
  };

  const handleChangeWarehouses = async (
    event: ChangeEvent<HTMLInputElement>
  ) => {
    const value = event.target.value;
    listWarehouses.fetch({
      settlementRef: selectCityRef,
      findByString: value,
      location: currentLocation
    });
    formik.setFieldValue("warehouses", value);
  };

  const handleDeliveryType = (type: DeliveryType) => {
    if (type === formik.values.deliveryType) return;
    formik.setFieldValue("warehouses", "");
    formik.setFieldValue("deliveryType", type);
  };

  const isCourier = formik.values.deliveryType === "courier";

  const addressField = (
    field: keyof typeof ADDRESS_LIMITS,
    required = true
  ) => (
    <Field
      helperText={formik?.touched?.[field] && formik?.errors?.[field]}
      onChange={formik.handleChange}
      value={formik.values[field]}
      name={field}
      maxLength={ADDRESS_LIMITS[field]}
      placeholder={t(`placeholders.${field}`)}
      label={t(`labels.${field}`)}
      full
      isRequred={required}
      autoComplete={ADDRESS_AUTOCOMPLETE[field]}
    />
  );

  const handleOpenCity = () => {
    if (!formik.values.city) {
      list.fetch({
        cityName: "",
        location: currentLocation
      });
    }
  };

  const handleOpenWarehouse = () => {
    if (selectCityRef && !formik.values.warehouses) {
      listWarehouses.fetch({
        settlementRef: selectCityRef,
        findByString: "",
        location: currentLocation
      });
    }
  };

  return (
    <div className="flex flex-col justify-start w-full flex-[60%] gap-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Field
          helperText={formik?.touched?.name && formik?.errors?.name}
          onChange={formik.handleChange}
          name={"name"}
          autoComplete="given-name"
          placeholder={t("placeholders.name")}
          label={t("labels.name")}
          full
          isRequred
        />
        <Field
          helperText={formik?.touched?.lastName && formik?.errors?.lastName}
          onChange={formik.handleChange}
          name={"lastName"}
          autoComplete="family-name"
          placeholder={t("placeholders.lastName")}
          label={t("labels.lastName")}
          full
          isRequred
        />
        <FieldFormat
          helperText={formik?.touched?.phone && formik?.errors?.phone}
          allowEmptyFormatting
          onChange={formik.handleChange}
          value={formik.values.phone}
          name={"phone"}
          type="tel"
          placeholder={t("placeholders.phone")}
          format={UA_PHONE_FORMAT}
          normalizeDigits={normalizeUaPhoneDigits}
          mask={"_"}
          label={t("labels.phone")}
          full
          isRequred
        />
      </div>

      <Typography
        className="!text-lg text-black font-bold"
        tag="h2"
        text={t("sections.deliveryInfo")}
      />

      <fieldset
        className="flex flex-col gap-2"
        aria-describedby={isCourier ? courierNoteId : undefined}
      >
        <legend className="sr-only">{t("labels.deliveryType")}</legend>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {DELIVERY_TYPES.map((type) => (
            <label
              key={type}
              className={clsx(
                "flex items-center gap-3 rounded-md border bg-white px-4 py-3 min-h-12 cursor-pointer text-black focus-within:ring-2 focus-within:ring-inset focus-within:ring-primary-text",
                formik.values.deliveryType === type
                  ? "border-primary-text"
                  : "border-secondary"
              )}
            >
              <input
                type="radio"
                name="deliveryType"
                value={type}
                checked={formik.values.deliveryType === type}
                onChange={() => handleDeliveryType(type)}
                className="h-4 w-4 shrink-0 accent-primary-text outline-none"
              />
              {t(`deliveryTypes.${type}`)}
            </label>
          ))}
        </div>
        {isCourier && (
          <p id={courierNoteId} className="text-sm text-black text-opacity-60">
            {t("courierCost")}
          </p>
        )}
      </fieldset>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Autocomplete
          helperText={formik?.touched?.city && formik?.errors?.city}
          name="city"
          autoComplete="off"
          placeholder={t("placeholders.city")}
          label={t("labels.city")}
          isLoading={list.isLoading}
          full
          options={list.data}
          emptyText={t("nothingFound")}
          isRequred
          onChange={handleChangeCity}
          setOpen={(open) => {
            if (open) {
              handleOpenCity();
            }
          }}
          handleOptionClick={(option: OptionsType) => {
            formik.setFieldValue("city", option.label);
            setSlectCityRef(option.value);
          }}
        />
        {isCourier ? (
          <>
            {addressField("street")}
            <div className="grid grid-cols-2 gap-4">
              {addressField("house")}
              {addressField("apartment", false)}
            </div>
          </>
        ) : (
          <Autocomplete
            helperText={
              formik?.touched?.warehouses && formik?.errors?.warehouses
            }
            name="warehouses"
            autoComplete="off"
            placeholder={t("placeholders.warehouses")}
            label={t("labels.warehouses")}
            isLoading={listWarehouses.isLoading}
            full
            options={listWarehouses.data}
            emptyText={t("nothingFound")}
            isRequred
            setOpen={(open) => {
              if (open) {
                handleOpenWarehouse();
              }
            }}
            onChange={handleChangeWarehouses}
            handleOptionClick={(option: OptionsType) => {
              formik.setFieldValue("warehouses", option.label);
            }}
          />
        )}
      </div>
    </div>
  );
};

export { ContactForm };
