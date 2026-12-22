"use client";

import { Field, FieldFormat, Typography } from "@/componets/atoms";
import { Autocomplete } from "@/componets/molecules";
import axios from "axios";
import clsx from "clsx";
import type { FormikValues } from "formik";
import { useLocale, useTranslations } from "next-intl";
import { type ChangeEvent, type FC, useId, useRef, useState } from "react";

import { useAsyncList } from "@/hooks/index";
import {
  type City,
  type MapDivision,
  type Settlement,
  branchCity,
  branchLabel,
  branchRef,
  cityOf,
  settlementCity
} from "@/lib/branchMap";
import {
  ADDRESS_LIMITS,
  DELIVERY_TYPES,
  type DeliveryType
} from "@/lib/delivery";
import {
  type DeliveryRange,
  formatRange,
  isCalendarDay
} from "@/lib/deliveryEstimate";
import { UA_PHONE_FORMAT, normalizeUaPhoneDigits } from "@/lib/phone";
import { trackBranchMap } from "@/lib/storefrontAnalytics";
import type { OptionsType } from "@/utils/types";

import { useBranchMap } from "./useBranchMap";
import { useDeliveryEstimate } from "./useDeliveryEstimate";
import { type WarehouseQuery, useWarehouses } from "./useWarehouses";

interface ContactFormProps {
  formik: FormikValues;
}

type CityOption = City & { fromMap?: boolean };

const isCityOption = (option: OptionsType): option is CityOption =>
  "deliveryCity" in option;

const fetchDeliveryRange = async (cityRef: string, type: DeliveryType) => {
  const { data } = await axios.get<DeliveryRange>("/api/delivery-date", {
    params: { cityRef, type }
  });
  if (!isCalendarDay(data?.from) || !isCalendarDay(data?.to)) {
    throw new Error("Delivery date request failed");
  }
  return data;
};

const ADDRESS_AUTOCOMPLETE = {
  street: "address-line1",
  house: "off",
  apartment: "address-line2"
};

const ContactForm: FC<ContactFormProps> = ({ formik }) => {
  const currentLocation = useLocale();
  const t = useTranslations("ContactForm");
  // const localeUser = useGetLocaleUser()
  const [selectedCity, setSelectedCity] = useState<CityOption | null>(null);
  const selectCityRef = selectedCity?.value ?? null;
  const [mapBranch, setMapBranch] = useState("");
  const [mapCityText, setMapCityText] = useState("");
  const cityLookup = useRef(0);
  const mapButton = useRef<HTMLButtonElement | null>(null);
  const courierNoteId = useId();

  const fetchNovaPoshta = async (query: any) => {
    const { data } = await axios.get("/api/novaposhta", {
      params: query
    });

    return data;
  };

  const warehouses = useWarehouses(
    async ({ settlementRef, search }: WarehouseQuery) => {
      const response = await fetchNovaPoshta({
        location: currentLocation,
        method: "getWarehouses",
        settlementRef,
        findByString: search
      });
      if (!response?.success || !Array.isArray(response.data)) {
        throw new Error("Nova Poshta warehouses request failed");
      }
      return response.data.map((item: any) => ({
        label: item.Description,
        value: item.Ref
      }));
    }
  );

  const list = useAsyncList<any>({
    initialQuery: {
      location: currentLocation,
      cityName: formik.values.city
    },
    asyncFunction: async (query) => {
      const { data } = await fetchNovaPoshta(query);
      return data.at(0).Addresses.map(cityOf);
    }
  });

  const forgetCity = () => {
    setMapBranch("");
    setMapCityText("");
    setSelectedCity(null);
    warehouses.reset();
    formik.setFieldValue("warehouses", "");
  };

  const handleChangeCity = async (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    cityLookup.current += 1;
    list.fetch({
      cityName: value,
      location: currentLocation
    });
    formik.setFieldValue("city", value);
    if (selectCityRef || mapBranch || formik.values.warehouses) forgetCity();
  };

  const handleClearCity = () => {
    cityLookup.current += 1;
    formik.setFieldValue("city", "");
    if (selectCityRef || mapBranch || formik.values.warehouses) forgetCity();
  };

  const handleSelectCity = (option: OptionsType) => {
    if (!isCityOption(option)) return;
    cityLookup.current += 1;
    formik.setFieldValue("city", option.label);
    if (option.value === selectCityRef) return;
    forgetCity();
    setSelectedCity(option);
    if (formik.values.deliveryType !== "courier") {
      warehouses.load(String(option.value));
    }
  };

  const handleChangeWarehouses = async (
    event: ChangeEvent<HTMLInputElement>
  ) => {
    const value = event.target.value;
    if (selectCityRef) warehouses.load(String(selectCityRef), value);
    formik.setFieldValue("warehouses", value);
  };

  const handleDeliveryType = (type: DeliveryType) => {
    if (type === formik.values.deliveryType) return;
    setMapBranch("");
    formik.setFieldValue("warehouses", "");
    formik.setFieldValue("deliveryType", type);
  };

  const isCourier = formik.values.deliveryType === "courier";

  const moveToMapCity = (city: CityOption) => {
    setMapCityText("");
    setSelectedCity({ ...city, fromMap: true });
    warehouses.reset();
    formik.setFieldValue("city", city.label);
  };

  const listedCity = async (city: City) => {
    try {
      const { data } = await fetchNovaPoshta({
        location: currentLocation,
        cityName: city.name
      });
      const addresses: Settlement[] | undefined = data?.[0]?.Addresses;
      const listed = addresses?.find((address) => address.Ref === city.value);
      return listed?.Present ? { ...city, label: listed.Present } : city;
    } catch {
      return city;
    }
  };

  const adoptMapCity = async (division: MapDivision) => {
    const lookup = ++cityLookup.current;
    const before = selectedCity;
    const text = branchCity(division);
    setSelectedCity(null);
    warehouses.reset();
    setMapCityText(text);
    formik.setFieldValue("city", text);
    const ref = branchRef(division);
    if (!ref) return;
    try {
      const response = await fetchNovaPoshta({
        location: currentLocation,
        method: "getWarehouses",
        warehouseRef: ref
      });
      const found = settlementCity(response?.data?.[0]);
      if (!found || lookup !== cityLookup.current) return;
      if (found.value === before?.value) {
        moveToMapCity(before);
        return;
      }
      const city = await listedCity(found);
      if (lookup === cityLookup.current) moveToMapCity(city);
    } catch {
      // The branch and the city text from the map are already in the form.
    }
  };

  const branchMap = useBranchMap({
    enabled: !isCourier,
    city: selectedCity && {
      key: selectedCity.value,
      name: selectedCity.name,
      fromMap: Boolean(selectedCity.fromMap)
    },
    onSelect: (division) => {
      const label = branchLabel(division);
      if (!label) return;
      trackBranchMap("select");
      setMapBranch(label);
      formik.setFieldValue("warehouses", label);
      void adoptMapCity(division);
    },
    onClear: () => {
      setMapBranch("");
      formik.setFieldValue("warehouses", "");
    },
    onClose: () => mapButton.current?.focus()
  });

  const handleOpenMap = () => {
    trackBranchMap("open");
    void branchMap.open();
  };

  const branchOptions =
    mapBranch &&
    mapBranch === formik.values.warehouses &&
    !warehouses.options.some((option) => option.label === mapBranch)
      ? [{ label: mapBranch, value: mapBranch }, ...warehouses.options]
      : warehouses.options;

  const shownCity =
    selectedCity ??
    (mapCityText ? { label: mapCityText, value: mapCityText } : null);
  const cityOptions: OptionsType[] =
    shownCity &&
    shownCity.label === formik.values.city &&
    !list.data.some((option: OptionsType) => option.label === shownCity.label)
      ? [
          shownCity,
          ...list.data.filter(
            (option: OptionsType) => option.value !== shownCity.value
          )
        ]
      : list.data;

  const estimate = useDeliveryEstimate(
    fetchDeliveryRange,
    selectedCity?.deliveryCity || null,
    formik.values.deliveryType
  );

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
    if (!selectCityRef) return;
    const settlementRef = String(selectCityRef);
    if (
      warehouses.status === "error" ||
      warehouses.query?.settlementRef !== settlementRef ||
      (warehouses.query.search && !formik.values.warehouses)
    ) {
      warehouses.load(settlementRef);
    }
  };

  const warehouseEmptyContent = !selectCityRef ? (
    t("warehouseStatus.chooseCity")
  ) : warehouses.status === "error" ? (
    <span className="flex flex-col items-start gap-2">
      {t("warehouseStatus.error")}
      <button
        type="button"
        className="underline font-medium text-primary-text"
        onClick={warehouses.retry}
      >
        {t("warehouseStatus.retry")}
      </button>
    </span>
  ) : warehouses.status === "ready" && !warehouses.query?.search ? (
    t("warehouseStatus.noBranches")
  ) : undefined;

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
          options={cityOptions}
          emptyText={t("nothingFound")}
          isRequred
          currentValue={formik.values.city}
          setCurrentValue={(value) => {
            if (!value) handleClearCity();
          }}
          onChange={handleChangeCity}
          setOpen={(open) => {
            if (open) {
              handleOpenCity();
            }
          }}
          handleOptionClick={handleSelectCity}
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
          <div className="flex flex-col gap-2">
            <Autocomplete
              helperText={
                formik?.touched?.warehouses && formik?.errors?.warehouses
              }
              name="warehouses"
              autoComplete="off"
              placeholder={t("placeholders.warehouses")}
              label={t("labels.warehouses")}
              isLoading={warehouses.status === "loading"}
              loadingText={t("warehouseStatus.loading")}
              full
              options={branchOptions}
              currentValue={formik.values.warehouses}
              setCurrentValue={(value) =>
                formik.setFieldValue("warehouses", value)
              }
              emptyText={t("nothingFound")}
              emptyContent={warehouseEmptyContent}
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
            <button
              ref={mapButton}
              type="button"
              aria-haspopup="dialog"
              disabled={branchMap.status === "loading"}
              onClick={handleOpenMap}
              className="inline-flex min-h-11 items-center self-start text-left font-medium text-primary-text underline disabled:opacity-60"
            >
              {t(
                branchMap.status === "loading"
                  ? "branchMap.loading"
                  : "branchMap.open"
              )}
            </button>
            {branchMap.status === "error" && (
              <p role="alert" className="text-sm text-accent-content">
                {t("branchMap.error")}
              </p>
            )}
          </div>
        )}
      </div>
      {selectedCity && (
        <p
          className="min-h-10 text-sm text-black text-opacity-60 sm:min-h-5"
          aria-live="polite"
        >
          {estimate &&
            t("deliveryEstimate", {
              dates: formatRange(estimate, currentLocation)
            })}
        </p>
      )}
    </div>
  );
};

export { ContactForm };
