"use client";

import { Field, FieldFormat, Icon, Typography } from "@/componets/atoms";
import { Autocomplete } from "@/componets/molecules";
import axios from "axios";
import clsx from "clsx";
import type { FormikState, FormikValues } from "formik";
import { useLocale, useTranslations } from "next-intl";
import {
  type ChangeEvent,
  type Dispatch,
  type FC,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState
} from "react";

import { useAsyncList, useMediaQuery } from "@/hooks/index";
import {
  type City,
  type Settlement,
  branchCity,
  branchLabel,
  branchRef,
  cityOf,
  listedMapCity,
  settlementCity
} from "@/lib/branchMap";
import {
  LOOKUP_LAST_PAGE,
  LOOKUP_PAGE_SIZE,
  LOOKUP_TEXT_LIMIT
} from "@/lib/carrierLookup";
import type { CheckoutField, CheckoutFormValues } from "@/lib/checkoutForm";
import { warehouseOption, warehouseUnavailable } from "@/lib/customerDelivery";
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
import { POPULAR_CITIES } from "@/lib/popularCities";
import { trackBranchMap } from "@/lib/storefrontAnalytics";
import { withReadDeadline } from "@/lib/withTimeout";
import type { OptionsType } from "@/utils/types";

import { PickerField } from "./PickerField";
import { PickerSheet } from "./PickerSheet";
import { useBranchMap } from "./useBranchMap";
import { useDeliveryEstimate } from "./useDeliveryEstimate";
import { type WarehouseQuery, useWarehouses } from "./useWarehouses";

interface ContactFormProps {
  formik: FormikValues;
  sending?: boolean;
  reviewPending?: boolean;
  submitButton?: RefObject<HTMLButtonElement | null>;
  deliveryOnly?: boolean;
  privateLookup?: boolean;
  onEdit?: Dispatch<CheckoutField>;
}

type CityOption = City & { fromMap?: boolean };
type Sheet = "city" | "branch";

const PHONE = "(max-width: 767px)";
const MAP_READ_TIMEOUT_MS = 8_000;

const isCityOption = (option: OptionsType): option is CityOption =>
  "deliveryCity" in option;

const fetchDeliveryRange = async (
  cityRef: string,
  type: DeliveryType,
  signal: AbortSignal
) => {
  const { data } = await axios.get<DeliveryRange>("/api/delivery-date", {
    params: { cityRef, type },
    signal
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

const ContactForm: FC<ContactFormProps> = ({
  formik,
  sending,
  reviewPending,
  submitButton,
  deliveryOnly,
  privateLookup,
  onEdit
}) => {
  const currentLocation = useLocale();
  const t = useTranslations("ContactForm");
  const locked = !deliveryOnly && (sending || formik.isSubmitting);
  const mapCheck: CheckoutFormValues["mapCheck"] = formik.values.mapCheck;
  const selectedCity: CityOption | null = formik.values.selectedCity ?? null;
  const setSelectedCity = (city: CityOption | null) =>
    formik.setFieldValue("selectedCity", city, false);
  const selectedBranch: OptionsType | null =
    formik.values.selectedBranch ?? null;
  const setSelectedBranch = (branch: OptionsType | null) =>
    formik.setFieldValue("selectedBranch", branch, false);
  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    onEdit?.(event.target.name as CheckoutField);
    formik.handleChange(event);
  };
  const selectCityRef = selectedCity?.value ?? null;
  const [mapBranch, setMapBranch] = useState("");
  const [mapCityText, setMapCityText] = useState("");
  const pickedBranch = selectedBranch?.label;
  const cityLookup = useRef<AbortController | null>(null);
  const mapLock = useRef<{ apply?: () => void } | null>(null);
  const mapButton = useRef<HTMLButtonElement | null>(null);
  const cityField = useRef<HTMLButtonElement | null>(null);
  const branchField = useRef<HTMLButtonElement | null>(null);
  const retryBranch = useRef<HTMLButtonElement | null>(null);
  const errorLabel = useRef<HTMLSpanElement | null>(null);
  const mapStatusId = useId();
  const branchDescription = !deliveryOnly && mapCheck ? mapStatusId : undefined;
  const courierNoteId = useId();
  const isPhone = useMediaQuery(PHONE);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [search, setSearch] = useState("");
  const afterSheet = useRef<Sheet | "map" | null>(null);
  const wasPhone = useRef(false);

  const fetchNovaPoshta = async (
    query: Record<string, string | undefined>,
    signal?: AbortSignal
  ) => {
    const params = Object.fromEntries(
      Object.entries(query).map(([name, value]) => [
        name,
        value?.slice(0, LOOKUP_TEXT_LIMIT)
      ])
    );
    const { data } =
      deliveryOnly || privateLookup
        ? await axios.post("/api/novaposhta", params, { signal })
        : await axios.get("/api/novaposhta", { params, signal });
    return data;
  };

  const warehouses = useWarehouses(
    async ({ settlementRef, search }: WarehouseQuery, signal) => {
      const response = await fetchNovaPoshta(
        {
          location: currentLocation,
          method: "getWarehouses",
          settlementRef,
          findByString: search
        },
        signal
      );
      if (!response?.success || !Array.isArray(response.data)) {
        throw new Error("Nova Poshta warehouses request failed");
      }
      return response.data
        .filter(
          (item: Record<string, string>) =>
            !item.SettlementRef || item.SettlementRef === settlementRef
        )
        .map((item: Record<string, string>) =>
          warehouseOption(item, currentLocation)
        )
        .filter(Boolean);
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

  const cancelMapCheck = () => {
    cityLookup.current?.abort();
    cityLookup.current = null;
    formik.setFieldValue("mapCheck", null, false);
  };

  const forgetCity = () => {
    setMapBranch("");
    setSelectedBranch(null);
    setMapCityText("");
    setSelectedCity(null);
    warehouses.reset();
    formik.setFieldValue("warehouses", "");
  };

  const handleChangeCity = (event: ChangeEvent<HTMLInputElement>) => {
    onEdit?.("city");
    const value = event.target.value;
    cancelMapCheck();
    list.fetch({
      cityName: value,
      location: currentLocation
    });
    formik.setFieldValue("city", value);
    if (selectCityRef || mapBranch || formik.values.warehouses) forgetCity();
  };

  const handleClearCity = () => {
    onEdit?.("city");
    list.cancel();
    cancelMapCheck();
    formik.setFieldValue("city", "");
    if (selectCityRef || mapBranch || formik.values.warehouses) forgetCity();
  };

  const handleSelectCity = (option: OptionsType) => {
    if (!isCityOption(option)) return;
    onEdit?.("city");
    list.cancel();
    cancelMapCheck();
    formik.setFieldValue("city", option.label);
    if (option.value === selectCityRef) {
      setSelectedCity(option);
      return;
    }
    forgetCity();
    setSelectedCity(option);
    if (formik.values.deliveryType !== "courier") {
      warehouses.load(String(option.value));
    }
  };

  const changeBranch = (value: string) => {
    onEdit?.("warehouses");
    cancelMapCheck();
    setMapBranch("");
    setSelectedBranch(null);
    formik.setFieldValue("warehouses", value);
  };

  const handleChangeWarehouses = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    if (selectCityRef) warehouses.load(selectCityRef, value);
    changeBranch(value);
  };

  const handleDeliveryType = (type: DeliveryType) => {
    if (type === formik.values.deliveryType) return;
    onEdit?.("deliveryType");
    cancelMapCheck();
    warehouses.reset();
    setSheet(null);
    setMapBranch("");
    setSelectedBranch(null);
    formik.setFieldValue("warehouses", "");
    formik.setFieldValue("deliveryType", type);
  };

  const isCourier = formik.values.deliveryType === "courier";

  const readMapData = <T,>(
    signal: AbortSignal,
    read: Parameters<typeof withReadDeadline<T>>[0]
  ) =>
    withReadDeadline(
      read,
      MAP_READ_TIMEOUT_MS,
      "Carrier lookup timed out",
      signal
    ).catch(() => null);

  const listedCity = (city: City, signal: AbortSignal) =>
    readMapData(signal, async (request) => {
      const matches: Settlement[] = [];
      const seen = new Set<string>();
      let total: number | undefined;
      for (let page = 1; page <= LOOKUP_LAST_PAGE; page++) {
        request.throwIfAborted();
        const response = await fetchNovaPoshta(
          { cityName: city.name, location: "uk", page: String(page) },
          request
        );
        const result = response?.success ? response.data?.[0] : undefined;
        if (!Array.isArray(result?.Addresses)) return null;
        if (result.TotalCount != null) {
          const count = Number(result.TotalCount);
          if (
            !Number.isSafeInteger(count) ||
            count < 0 ||
            (total !== undefined && total !== count)
          )
            return null;
          total = count;
        }
        const before = seen.size;
        for (const row of result.Addresses) {
          if (!row?.Ref) return null;
          seen.add(JSON.stringify([row.Ref, row.DeliveryCity, row.Present]));
          if (row.Ref === city.value) matches.push(row);
        }
        if (total !== undefined && seen.size > total) break;
        const complete =
          total === undefined
            ? result.Addresses.length < LOOKUP_PAGE_SIZE
            : seen.size === total;
        if (
          complete ||
          matches.some((row) => row.DeliveryCity === city.deliveryCity)
        )
          return listedMapCity(city, matches);
        if (seen.size === before) break;
      }
      return null;
    });

  const updateMapAddress = (patch: Partial<CheckoutFormValues>) => {
    // Formik's setValues callback reads the last render, before batched edits.
    let values: CheckoutFormValues | undefined;
    formik.setFormikState((state: FormikState<CheckoutFormValues>) => {
      values = { ...state.values, ...patch };
      return { ...state, values };
    });
    if (formik.validateOnChange) void formik.validateForm(values);
  };

  const checkMapBranch = async (ref: string, label: string) => {
    cityLookup.current?.abort();
    const lookup = new AbortController();
    cityLookup.current = lookup;
    const { signal } = lookup;
    formik.setFieldValue("mapCheck", { ref, status: "checking" }, false);
    const response = await readMapData(signal, (request) =>
      fetchNovaPoshta(
        {
          method: "getWarehouses",
          location: currentLocation,
          warehouseRef: ref
        },
        request
      )
    );
    if (signal.aborted) return;
    const records: Record<string, string>[] | null =
      response?.success && Array.isArray(response.data) ? response.data : null;
    const record =
      records?.find((item) => item?.Ref === ref) ??
      (records?.length === 1 && !records[0]?.Ref ? records[0] : null);
    const unavailable = records && (!record || warehouseUnavailable(record));
    const found = settlementCity(record);
    const city = !found
      ? null
      : found.value === selectedCity?.value &&
          found.deliveryCity === selectedCity.deliveryCity
        ? selectedCity
        : await listedCity(found, signal);
    if (signal.aborted) return;
    const option =
      !unavailable && city && record?.Ref === ref
        ? warehouseOption(record, currentLocation) ?? { label, value: ref }
        : null;
    const apply = () => {
      if (signal.aborted) return;
      if (city) setMapCityText("");
      if (unavailable || option) setMapBranch("");
      updateMapAddress({
        ...(city && { city: city.label }),
        selectedCity: city ? { ...city, fromMap: true } : null,
        warehouses: unavailable ? "" : option?.label ?? label,
        selectedBranch: option,
        mapCheck: option
          ? null
          : { ref, status: unavailable ? "unavailable" : "offline" }
      });
    };
    if (mapLock.current) mapLock.current.apply = apply;
    else apply();
  };

  useEffect(
    () => () => {
      cityLookup.current?.abort();
    },
    []
  );

  const branchMap = useBranchMap({
    enabled: !isCourier && !locked,
    city: selectedCity && {
      key: selectedCity.value,
      name: selectedCity.name,
      fromMap: Boolean(selectedCity.fromMap)
    },
    onSelect: (division) => {
      const label = branchLabel(division);
      if (!label) return;
      onEdit?.("warehouses");
      list.cancel();
      if (!deliveryOnly) trackBranchMap("select");
      const text = branchCity(division);
      const ref = branchRef(division);
      warehouses.reset();
      setMapCityText(text);
      setMapBranch(label);
      updateMapAddress({
        city: text,
        warehouses: label,
        selectedCity: null,
        selectedBranch: null
      });
      if (ref) void checkMapBranch(ref, label);
      else cancelMapCheck();
    },
    onClear: () => changeBranch(""),
    onClose: () => (mapButton.current ?? branchField.current)?.focus()
  });

  const handleOpenMap = () => {
    if (!deliveryOnly) trackBranchMap("open");
    void branchMap.open();
  };
  const openBranchMap = branchMap.open;
  const { status: branchesStatus, load: loadBranches } = warehouses;

  if ((!isPhone || locked) && sheet) setSheet(null);
  const shownSheet = isPhone && !locked ? sheet : null;

  useEffect(() => {
    if (locked) {
      mapLock.current = {};
      afterSheet.current = null;
    } else {
      // Formik locks before validation. Keep this selection's result until unlock.
      mapLock.current?.apply?.();
      mapLock.current = null;
    }
  }, [locked]);

  const { submitCount, isValid, isSubmitting } = formik;
  const handledSubmit = useRef(submitCount);
  const lookingUp = useRef<{ submit: number; ref: string } | null>(null);
  const invalidField =
    !deliveryOnly && submitCount && !isValid
      ? [
          "name",
          "lastName",
          "phone",
          "city",
          "warehouses",
          "street",
          "house",
          "apartment"
        ].find((field) => formik.errors[field])
      : undefined;
  const fieldLabel = (field: string) => {
    const label = t("labels." + field);
    return field === invalidField ? (
      <span
        ref={errorLabel}
        tabIndex={-1}
        role="group"
        aria-label={label + ". " + formik.errors[field]}
      >
        {label}
      </span>
    ) : (
      label
    );
  };
  useEffect(() => {
    if (handledSubmit.current === submitCount) return;
    if (sending) {
      if (mapCheck?.status === "checking")
        lookingUp.current = { submit: submitCount, ref: mapCheck.ref };
      else handledSubmit.current = submitCount;
      return;
    }
    if (isSubmitting) return;
    const lookup =
      lookingUp.current?.submit === submitCount ? lookingUp.current : null;
    const unresolved = lookup && reviewPending && mapCheck?.ref === lookup.ref;
    if (unresolved && mapCheck?.status === "checking") return;
    handledSubmit.current = submitCount;
    lookingUp.current = null;
    if (lookup && !unresolved) return;
    const branch = branchField.current ?? mapButton.current;
    let control: HTMLElement | null = null;
    if (deliveryOnly) {
      if (!mapCheck || isValid) return;
      control = retryBranch.current ?? branch;
    } else if (invalidField && invalidField !== "warehouses") {
      control =
        invalidField === "city" && cityField.current
          ? cityField.current
          : errorLabel.current;
    } else if (
      unresolved ||
      mapCheck?.status === "unavailable" ||
      (mapCheck?.status === "checking" && isValid)
    ) {
      control = branch;
    } else if (invalidField === "warehouses") {
      control = branchField.current ?? errorLabel.current;
    }
    if (!control) return;
    const { activeElement, body } = control.ownerDocument;
    if (activeElement !== body && activeElement !== submitButton?.current)
      return;
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: "center" });
  }, [
    deliveryOnly,
    invalidField,
    isSubmitting,
    isValid,
    mapCheck,
    reviewPending,
    sending,
    submitCount,
    submitButton
  ]);

  useEffect(() => {
    const becamePhone = isPhone && !wasPhone.current;
    wasPhone.current = isPhone;
    if (!becamePhone || locked) return;
    const { city, warehouses: branch } = formik.values;
    if (city && !selectedCity && city !== mapCityText) {
      formik.setFieldValue("city", "");
      formik.setFieldValue("warehouses", "");
    } else if (
      branch &&
      branch !== pickedBranch &&
      branch !== mapBranch &&
      !warehouses.options.some((option) => option.label === branch)
    ) {
      formik.setFieldValue("warehouses", "");
    }
  });

  useEffect(() => {
    if (shownSheet !== "branch" || !selectCityRef) return;
    if (branchesStatus === "idle") loadBranches(String(selectCityRef), search);
  }, [shownSheet, selectCityRef, branchesStatus, loadBranches, search]);

  useEffect(() => {
    if (sheet) return;
    const next = afterSheet.current;
    afterSheet.current = null;
    if (next === "map") {
      branchField.current?.focus();
      if (!deliveryOnly) trackBranchMap("open");
      void openBranchMap();
    } else if (next === "city") cityField.current?.focus();
    else if (next === "branch") branchField.current?.focus();
  }, [sheet, openBranchMap, deliveryOnly]);

  const branch: string = formik.values.warehouses;
  const keptBranch =
    branch && (branch === pickedBranch || branch === mapBranch) ? branch : "";
  const branchOptions =
    keptBranch &&
    !warehouses.options.some((option) => option.label === keptBranch)
      ? [
          selectedBranch ?? { label: keptBranch, value: keptBranch },
          ...warehouses.options.filter(
            (option) => option.value !== selectedBranch?.value
          )
        ]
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
    deliveryOnly ? null : selectedCity?.deliveryCity || null,
    formik.values.deliveryType
  );

  const addressField = (
    field: keyof typeof ADDRESS_LIMITS,
    required = true
  ) => (
    <Field
      helperText={formik?.touched?.[field] && formik?.errors?.[field]}
      onChange={handleChange}
      value={formik.values[field]}
      name={field}
      maxLength={ADDRESS_LIMITS[field]}
      placeholder={t(`placeholders.${field}`)}
      label={fieldLabel(field)}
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

  const openSheet = (kind: Sheet) => {
    branchMap.cancel();
    setSearch("");
    setSheet(kind);
    if (kind === "city") {
      list.cancel();
      return;
    }
    if (!selectCityRef) return;
    const settlementRef = String(selectCityRef);
    if (
      warehouses.status === "error" ||
      warehouses.query?.settlementRef !== settlementRef ||
      warehouses.query.search
    ) {
      warehouses.load(settlementRef);
    }
  };

  const closeSheet = (focus: Sheet | "map" | null = sheet) => {
    afterSheet.current = focus;
    setSheet(null);
  };

  const handleSheetSearch = (value: string) => {
    onEdit?.(sheet === "city" ? "city" : "warehouses");
    setSearch(value);
    if (sheet === "city") {
      const cityName = value.trim();
      if (cityName) list.fetch({ cityName, location: currentLocation });
      else list.cancel();
    } else if (selectCityRef) {
      warehouses.load(String(selectCityRef), value);
    }
  };

  const handleSheetCity = (option: OptionsType) => {
    if (isCourier) {
      handleSelectCity(option);
      closeSheet("city");
    } else if (option.value === selectCityRef) {
      handleSelectCity(option);
      openSheet("branch");
    } else {
      handleSelectCity(option);
      setSearch("");
      setSheet("branch");
    }
  };

  const pickBranch = (option: OptionsType) => {
    if (
      option.label === mapBranch &&
      !selectedBranch &&
      option.value === mapBranch
    )
      return;
    onEdit?.("warehouses");
    cancelMapCheck();
    setMapBranch("");
    setSelectedBranch(option);
    formik.setFieldValue("warehouses", option.label);
  };

  const handleSheetBranch = (option: OptionsType) => {
    pickBranch(option);
    closeSheet("branch");
  };

  const citySearch = search.trim();
  const cityFailed =
    Boolean(citySearch) && Boolean(list.error) && !list.isPending;

  const warehouseEmptyContent = !selectCityRef ? (
    t("warehouseStatus.chooseCity")
  ) : warehouses.status === "error" ? (
    <span className="flex flex-col items-start gap-2">
      {t("warehouseStatus.error")}
      <button
        type="button"
        className="min-h-11 underline font-medium text-primary-text"
        onClick={warehouses.retry}
      >
        {t("warehouseStatus.retry")}
      </button>
    </span>
  ) : warehouses.status === "ready" && !warehouses.query?.search ? (
    t("warehouseStatus.noBranches")
  ) : undefined;

  return (
    <div className="flex min-w-0 flex-col justify-start w-full flex-[60%] gap-6">
      {!deliveryOnly && (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Field
              helperText={formik?.touched?.name && formik?.errors?.name}
              onChange={handleChange}
              name="name"
              value={formik.values.name}
              autoComplete="given-name"
              placeholder={t("placeholders.name")}
              label={fieldLabel("name")}
              full
              isRequred
            />
            <Field
              helperText={formik?.touched?.lastName && formik?.errors?.lastName}
              onChange={handleChange}
              name="lastName"
              value={formik.values.lastName}
              autoComplete="family-name"
              placeholder={t("placeholders.lastName")}
              label={fieldLabel("lastName")}
              full
              isRequred
            />
            <FieldFormat
              helperText={formik?.touched?.phone && formik?.errors?.phone}
              allowEmptyFormatting
              onChange={handleChange}
              value={formik.values.phone}
              name={"phone"}
              type="tel"
              placeholder={t("placeholders.phone")}
              format={UA_PHONE_FORMAT}
              normalizeDigits={normalizeUaPhoneDigits}
              mask={"_"}
              label={fieldLabel("phone")}
              full
              isRequred
            />
          </div>

          <Typography
            className="!text-lg text-black font-bold"
            tag="h2"
            text={t("sections.deliveryInfo")}
          />
        </>
      )}

      <fieldset
        className="flex flex-col gap-2"
        aria-describedby={isCourier ? courierNoteId : undefined}
      >
        <legend className="sr-only">{t("labels.deliveryType")}</legend>
        <div
          className={clsx(
            "grid grid-cols-1 gap-4",
            !deliveryOnly && "lg:grid-cols-2"
          )}
        >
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

      <div
        className={clsx(
          "grid grid-cols-1 gap-4",
          !deliveryOnly && "lg:grid-cols-2"
        )}
      >
        {isPhone ? (
          <PickerField
            ref={cityField}
            label={t("labels.city")}
            placeholder={t("placeholders.city")}
            value={formik.values.city}
            helperText={formik?.touched?.city && formik?.errors?.city}
            isRequred
            expanded={shownSheet === "city"}
            onOpen={() => openSheet("city")}
            onClear={handleClearCity}
          />
        ) : (
          <Autocomplete
            helperText={formik?.touched?.city && formik?.errors?.city}
            name="city"
            autoComplete="off"
            placeholder={t("placeholders.city")}
            label={fieldLabel("city")}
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
        )}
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
            {isPhone ? (
              <PickerField
                ref={branchField}
                aria-describedby={branchDescription}
                label={t("labels.warehouses")}
                placeholder={t("placeholders.warehouses")}
                value={formik.values.warehouses}
                helperText={
                  formik?.touched?.warehouses && formik?.errors?.warehouses
                }
                isRequred
                expanded={shownSheet === "branch"}
                onOpen={() => openSheet("branch")}
                onClear={() => changeBranch("")}
              />
            ) : (
              <Autocomplete
                helperText={
                  formik?.touched?.warehouses && formik?.errors?.warehouses
                }
                name="warehouses"
                autoComplete="off"
                placeholder={t("placeholders.warehouses")}
                label={fieldLabel("warehouses")}
                isLoading={warehouses.status === "loading"}
                loadingText={t("warehouseStatus.loading")}
                full
                options={branchOptions}
                currentValue={formik.values.warehouses}
                setCurrentValue={(value) => {
                  if (!value) changeBranch("");
                }}
                emptyText={t("nothingFound")}
                emptyContent={warehouseEmptyContent}
                isRequred
                setOpen={(open) => {
                  if (open) {
                    handleOpenWarehouse();
                  }
                }}
                onChange={handleChangeWarehouses}
                handleOptionClick={pickBranch}
              />
            )}
            {isPhone ? (
              branchMap.status === "loading" && (
                <p role="status" className="text-sm text-black text-opacity-60">
                  {t("branchMap.loading")}
                </p>
              )
            ) : (
              <button
                ref={mapButton}
                aria-describedby={branchDescription}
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
            )}
            {branchMap.status === "error" && (
              <p role="alert" className="text-sm text-accent-content">
                {t("branchMap.error")}
              </p>
            )}
            {mapCheck && (
              <p
                id={mapStatusId}
                role={mapCheck.status === "unavailable" ? "alert" : "status"}
                className="mt-2 text-sm md:mt-0"
              >
                {t(
                  deliveryOnly && mapCheck.status === "offline"
                    ? "branchMap.profileOffline"
                    : `branchMap.${mapCheck.status}`
                )}
              </p>
            )}
            {mapCheck?.status === "offline" && (
              <button
                ref={retryBranch}
                aria-describedby={mapStatusId}
                type="button"
                className="min-h-11 self-start text-sm font-medium text-primary-text underline underline-offset-4"
                onClick={() => void checkMapBranch(mapCheck.ref, mapBranch)}
              >
                {t("warehouseStatus.retry")}
              </button>
            )}
          </div>
        )}
      </div>
      {shownSheet === "city" && (
        <PickerSheet
          title={t("labels.city")}
          searchLabel={t("sheet.citySearch")}
          search={search}
          onSearch={handleSheetSearch}
          onClose={() => closeSheet()}
          options={!citySearch ? POPULAR_CITIES : cityFailed ? [] : list.data}
          caption={citySearch ? undefined : t("sheet.regionalCentres")}
          selected={formik.values.city}
          onSelect={handleSheetCity}
          isLoading={Boolean(citySearch) && list.isPending}
          empty={
            cityFailed ? (
              <span className="flex flex-col items-center gap-3">
                {t("sheet.cityError")}
                <button
                  type="button"
                  className="min-h-11 font-medium text-primary-text underline"
                  onClick={() =>
                    list.fetch({
                      cityName: citySearch,
                      location: currentLocation
                    })
                  }
                >
                  {t("warehouseStatus.retry")}
                </button>
              </span>
            ) : (
              t("nothingFound")
            )
          }
        />
      )}
      {shownSheet === "branch" && (
        <PickerSheet
          title={t("sheet.branchTitle")}
          searchLabel={t("sheet.branchSearch")}
          search={search}
          onSearch={handleSheetSearch}
          onClose={() => closeSheet()}
          options={
            search || !selectedBranch ? warehouses.options : branchOptions
          }
          selected={formik.values.warehouses}
          onSelect={handleSheetBranch}
          isLoading={
            warehouses.status === "loading" ||
            (Boolean(selectCityRef) && warehouses.status === "idle")
          }
          loadingText={t("warehouseStatus.loading")}
          empty={
            selectCityRef ? (
              warehouseEmptyContent ?? t("nothingFound")
            ) : (
              <span className="flex flex-col items-center gap-3">
                {t("sheet.cityFirst")}
                <button
                  type="button"
                  className="min-h-11 font-medium text-primary-text underline"
                  onClick={() => openSheet("city")}
                >
                  {t("sheet.chooseCity")}
                </button>
              </span>
            )
          }
          leading={
            <button
              type="button"
              onClick={() => closeSheet("map")}
              className="flex min-h-[56px] w-full shrink-0 items-center gap-3 rounded-md border border-primary-text px-3 py-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-text"
            >
              <Icon
                type="MapPinIcon"
                className="h-6 w-6 shrink-0 fill-primary-text"
              />
              <span className="flex flex-1 flex-col font-bold text-black">
                {t("branchMap.open")}
                <span className="text-sm font-normal text-black text-opacity-60">
                  {t("sheet.mapHint")}
                </span>
              </span>
              <Icon
                type="ChevronRightIcon"
                className="h-4 w-4 shrink-0 fill-black"
              />
            </button>
          }
        />
      )}
      {!deliveryOnly && selectedCity && (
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
