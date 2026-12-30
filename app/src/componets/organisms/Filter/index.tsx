import { Button } from "@/componets/atoms/Button";
import { Icon } from "@/componets/atoms/Icon";
import { Typography } from "@/componets/atoms/Typography";
import { CloseButton } from "@/componets/molecules/CloseButton";
import {
  ComponentsFilter,
  ComponentsFilterKeys
} from "@/componets/organisms/ComponentsFilter";
import { GET_FILTER_QUERY } from "@/query/filter";
import { useQuery } from "@apollo/client";
import clsx from "clsx";
import debounce from "debounce";
import { Form, FormikValues, Formik, useFormikContext } from "formik";
import { useTranslations } from "next-intl";
import {
  FC,
  memo,
  useEffect,
  useId,
  useRef,
  useState,
  useCallback
} from "react";
import toast from "react-hot-toast";

import { useGetAllSearchParams, useStores } from "@/hooks";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useFilterFacets } from "@/hooks/useFilterFacets";
import { FilterUrlSyncContext } from "@/hooks/useFilterUrlSync";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useSheetDrag } from "@/hooks/useSheetDrag";
import type { FacetRequest } from "@/lib/filterFacets";
import { forgetPrice } from "@/lib/savedPrice";
import {
  type InitialFilter,
  brandFiltersForPage,
  withUnbrandedLabel
} from "@/utils/catalog/filterBrands";
import {
  FilterScope,
  FilterToggle,
  TOGGLE_VALUE,
  applyFacetCounts,
  facetFilters,
  facetRequestGroups,
  filterToggles,
  pageFilterGroups
} from "@/utils/catalog/filterFacets";
import { filterLandingPath } from "@/utils/catalog/filterLanding";
import { decodeFilterPage } from "@/utils/catalog/filterPageKey";
import {
  ListFilters,
  parseFilterParams,
  sameFilters,
  withFilterParams
} from "@/utils/catalog/filters";
import { SORT_PARAM } from "@/utils/catalog/sort";
import { usePathname, useRouter } from "@/utils/navigation";

import { FilterSkeleton } from "./FilterSkeleton";

interface FilterProps {
  fetchFilterProduct: any;
  scope?: FilterScope;
  defaultPageFilter?: string;
  initialFilter?: InitialFilter | null;
  onClose?: () => void;
  onMissingChange?: (missing: boolean) => void;
  className?: string;
  isMobile?: boolean;
  open?: boolean;
  isDesktopFilter?: boolean;
}

interface FieldsProps {
  id?: string;
  data: any;
  generalName: string;
  generalTypeFields: ComponentsFilterKeys;
  open: boolean;
}

const Fields: FC<FieldsProps> = memo(
  ({ id, data, generalName, generalTypeFields, open }) => {
    const Component = ComponentsFilter[generalTypeFields];
    return (
      <div
        id={id}
        className={clsx(
          "flex flex-col gap-2.5 max-h-74 h-full transition-all",
          {
            "!max-h-0 invisible": !open,
            "overflow-y-auto": data.length > 1
          }
        )}
      >
        {data.map((field: any) => {
          const { name, ...props } = field;
          return (
            <Component
              name={name || generalName}
              key={field.value}
              {...props}
            />
          );
        })}
      </div>
    );
  }
);

Fields.displayName = "Fields";

const DropDownFilter = ({ data }: any) => {
  const [open, setOpen] = useState(Boolean(data.defaultValueDropdown));
  const labelId = useId();
  const fieldsId = useId();

  const handleToggle = () => {
    setOpen((currentValue) => !currentValue);
  };

  return (
    <fieldset aria-labelledby={labelId}>
      <button
        onClick={handleToggle}
        type="button"
        aria-expanded={open}
        aria-controls={fieldsId}
        disabled={data.disabled}
        className={clsx(
          "flex justify-between items-center gap-4 w-full transition-all mb-0",
          {
            "!mb-4": open
          }
        )}
      >
        <span id={labelId} className="text-base font-bold text-start">
          {data.label}
        </span>
        {!data.disabled && (
          <Icon
            type="ChevronDownIcon"
            className={clsx("fill-black w-4 h-4 transition-all min-w-4", {
              "rotate-180": open
            })}
          />
        )}
      </button>
      <Fields
        id={fieldsId}
        data={data.data}
        open={open}
        generalName={data.generalName}
        generalTypeFields={data.generalTypeFields}
      />
    </fieldset>
  );
};

interface FilterFormProps {
  groups: any[];
  toggles: readonly FilterToggle[];
  scope: FilterScope;
  locale: FacetRequest["locale"];
  countsActive: boolean;
  isMobile?: boolean;
  initialValues: ListFilters;
  open?: boolean;
  onApply: (values: FormikValues) => void;
}

const appliedValues = (values: FormikValues): ListFilters =>
  parseFilterParams(withFilterParams("", values));

const FilterForm = ({
  groups,
  toggles,
  scope,
  locale,
  countsActive,
  isMobile,
  initialValues,
  open,
  onApply
}: FilterFormProps) => {
  const t = useTranslations("Filter");
  const isFirstMount = useRef(false);
  const { values, submitForm, isSubmitting, dirty, resetForm } =
    useFormikContext<FormikValues>();
  const applied = appliedValues(values);
  const { facets, stale } = useFilterFacets(
    countsActive
      ? {
          locale,
          filters: facetFilters(scope, applied),
          groups: facetRequestGroups(groups, toggles)
        }
      : null
  );
  const counts = facets?.counts ?? null;
  const data = applyFacetCounts(groups, counts, applied, stale);

  const handleResetForm = () => {
    resetForm({ values: {} });
    onApply({});
  };

  useEffect(() => {
    if (isFirstMount.current && !isMobile) {
      submitForm();
    } else {
      isFirstMount.current = true;
    }
  }, [JSON.stringify(values)]);

  useEffect(() => {
    resetForm({ values: initialValues });
  }, [JSON.stringify(initialValues)]);

  useEffect(() => {
    if (isMobile && !open) resetForm({ values: initialValues });
  }, [open]);

  return (
    <Form className="flex flex-col flex-1">
      <div className="flex-1 relative">
        <div className="flex flex-col gap-5 px-6 py-5 overflow-auto overscroll-contain max-h-full absolute inset-0">
          {toggles.length > 0 && (
            <div className="flex flex-col gap-1">
              {toggles.map(({ key, field }) => (
                <ComponentsFilter.Toggle
                  key={key}
                  name={field}
                  label={t(`toggles.${key}`)}
                  count={counts?.[field]?.[String(TOGGLE_VALUE)]}
                  countStale={stale}
                />
              ))}
            </div>
          )}
          {data.map((item: any) => {
            return (
              <DropDownFilter
                key={`${item.generalName}-${item.label}`}
                data={item}
              />
            );
          })}
        </div>
      </div>
      <div className="flex bg-white md:hidden gap-2 px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-black border-opacity-10">
        <Button onClick={handleResetForm} type={"button"} full color="second">
          {t("actions.reset")}
        </Button>
        <Button type="submit" disabled={isSubmitting || !dirty} full>
          {t("actions.submit")}
        </Button>
      </div>
    </Form>
  );
};

const NO_SCOPE: FilterScope = {};

const Filter: FC<FilterProps> = ({
  fetchFilterProduct,
  scope = NO_SCOPE,
  defaultPageFilter,
  initialFilter,
  className,
  onClose,
  onMissingChange,
  isMobile,
  open,
  isDesktopFilter
}) => {
  const t = useTranslations("Filter");
  const tUnbranded = useTranslations("Unbranded");
  const pathname = usePathname();
  const router = useRouter();
  const initialValues = useGetAllSearchParams();
  const { localization } = useStores();
  const titleId = useId();
  const drawerRef = useRef<HTMLDivElement>(null);
  const isDrawer = Boolean(onClose) && open !== undefined;

  const page = defaultPageFilter
    ? decodeFilterPage(defaultPageFilter)
    : pathname;
  const { data, loading } = useQuery(GET_FILTER_QUERY, {
    variables: {
      locale: localization.locale,
      page,
      brandFilters: brandFiltersForPage(page, scope.type, scope.subtype)
    },
    errorPolicy: "all",
    skip: Boolean(initialFilter)
  });
  const storedFilter =
    initialFilter?.filter ?? data?.filters?.data?.at(0)?.attributes?.filter;
  const drawerOpen = Boolean(isDrawer && open && storedFilter);
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const countsActive = isDesktopFilter
    ? isDesktop
    : isMobile
      ? Boolean(open)
      : true;
  useDialogFocus(drawerRef, drawerOpen, onClose);
  useSheetDrag(drawerRef, drawerOpen, isDrawer, onClose);

  const debouncedFetch = useCallback(
    debounce(async (values: any) => {
      toast.success(t("alert"));
      await fetchFilterProduct(values);
    }, 700),
    []
  );

  const applyInUrl = (values: FormikValues) => {
    const params = withFilterParams(window.location.search, values);
    onClose && onClose();
    const applied = parseFilterParams(
      new URLSearchParams(window.location.search)
    );
    if (sameFilters(parseFilterParams(params), applied)) return;
    const search = params.toString();
    const url = `${window.location.pathname}${search ? `?${search}` : ""}`;
    window.history.pushState(null, "", url);
    window.scrollTo(0, 0);
  };

  const openLanding = (values: FormikValues) => {
    const landing = filterLandingPath(pathname, appliedValues(values));
    if (!landing) return false;
    debouncedFetch.clear();
    onClose && onClose();
    const address = new URLSearchParams(window.location.search);
    // A landing is one choice alone, so a price this listing had was taken away. The sidebar takes
    // it out of the address first, and the listing is never rendered without it.
    const priced = [parseFilterParams(address), initialValues].some(
      (filters) => appliedValues(filters).price !== undefined
    );
    if (priced) forgetPrice(pathname);
    const sort = address.get(SORT_PARAM);
    router.push(
      sort
        ? `${landing}?${new URLSearchParams({ [SORT_PARAM]: sort })}`
        : landing
    );
    return true;
  };

  const handleSubmit = async (values: FormikValues) => {
    if (openLanding(values)) return;
    if (isMobile) {
      applyInUrl(values);
      return;
    }
    const applied = appliedValues(values);
    // A hidden sidebar only follows the URL the phone sheet wrote, so there are no clicks to batch.
    if (isDesktopFilter && !isDesktop) {
      debouncedFetch.clear();
      toast.success(t("alert"));
      await fetchFilterProduct(applied);
      return;
    }
    await debouncedFetch(applied);
  };

  const missing = !loading && !storedFilter;
  useEffect(() => {
    onMissingChange?.(missing);
  }, [missing]);

  const scrollLocked = Boolean(open && storedFilter);
  useEffect(() => {
    if (scrollLocked) {
      document.body.style.overflow = "hidden";
      document.body.style.touchAction = "none";
    } else {
      document.body.style.overflow = "visible";
      document.body.style.touchAction = "auto";
    }
    return () => {
      document.body.style.overflow = "visible";
      document.body.style.touchAction = "auto";
    };
  }, [scrollLocked]);

  if (loading && isDesktopFilter && !storedFilter) {
    return <FilterSkeleton />;
  }

  if (!storedFilter) {
    return null;
  }

  const groups = withUnbrandedLabel(
    pageFilterGroups(
      storedFilter,
      initialFilter?.brands ??
        data?.brands?.data?.map(({ attributes }: any) => attributes),
      scope,
      t("brand")
    ),
    tUnbranded("name")
  );

  return (
    <div
      className={clsx({
        "hidden md:block md:w-full md:max-w-74": isDesktopFilter
      })}
    >
      {open && (
        <div
          onClick={() => onClose && onClose()}
          className={clsx(
            "fixed inset-0 backdrop-blur-md bg-black bg-opacity-20 z-[1000]"
          )}
        ></div>
      )}
      <div
        ref={drawerRef}
        role={isDrawer ? "dialog" : undefined}
        aria-modal={isDrawer && open ? true : undefined}
        aria-labelledby={isDrawer ? titleId : undefined}
        tabIndex={isDrawer ? -1 : undefined}
        className={clsx(
          "w-full flex flex-col bg-white md:max-w-74 relative h-[100dvh] md:h-[calc(100dvh-120px)] overflow-hidden md:sticky top-24 md:border md:border-black md:border-opacity-10 rounded-3xl outline-none",
          { invisible: isDrawer && !open },
          className
        )}
      >
        {isDrawer && (
          <div
            aria-hidden="true"
            className="md:hidden absolute top-2.5 left-1/2 -translate-x-1/2 h-1.5 w-10 rounded-full bg-black bg-opacity-20"
          />
        )}
        <div className="border-b border-black border-opacity-10 flex justify-between items-center bg-white px-6 py-5">
          <Typography
            id={titleId}
            tag="h2"
            variant="h4"
            className="!text-base-lg"
            text={t("title")}
          />
          {onClose ? (
            <CloseButton onClose={onClose} />
          ) : (
            <Icon type="SettingIcon" className="w-4 h-4 md:h-6 md:w-6" />
          )}
        </div>
        <FilterUrlSyncContext.Provider value={!isMobile}>
          <Formik initialValues={initialValues} onSubmit={handleSubmit}>
            <FilterForm
              groups={groups}
              toggles={filterToggles(scope)}
              scope={scope}
              locale={localization.locale as FacetRequest["locale"]}
              countsActive={countsActive}
              isMobile={isMobile}
              initialValues={initialValues}
              open={open}
              onApply={applyInUrl}
            />
          </Formik>
        </FilterUrlSyncContext.Provider>
      </div>
    </div>
  );
};

export { Filter };
