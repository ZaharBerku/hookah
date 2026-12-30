import { resolve } from "node:path";

import { createHookRunner, deferred, flush } from "./hook-runner.mjs";
import { appRequire, createLoader, src } from "./load-tsx.mjs";

export const walk = (node, visit) => {
  if (Array.isArray(node)) return node.forEach((child) => walk(child, visit));
  if (!node || typeof node !== "object") return;
  visit(node);
  walk(node.props?.children, visit);
};

export const mountForm = ({
  phone = false,
  onEdit,
  checkout,
  submission,
  settlementLookup,
  locale = "uk",
  privateLookup = false,
  deliveryOnly = false
} = {}) => {
  const runner = createHookRunner();
  const formRunner = createHookRunner();
  const useFormik =
    checkout &&
    createLoader({
      react: { ...appRequire("react"), ...formRunner.react }
    })(appRequire.resolve("formik/dist/formik.cjs.development.js")).useFormik;
  const branchLookups = [];
  const settlementBranches = {};
  const settlements = [];
  const requests = [];
  const methods = [];
  const screen = { phone };
  const map = { status: "idle", opens: 0, cancels: 0 };
  const submitButton = { current: {} };
  const estimate = {};
  const list = {
    data: [],
    isLoading: false,
    isPending: false,
    error: null,
    queries: [],
    cancels: 0,
    fetch: (query) => list.queries.push(query),
    cancel: () => {
      list.cancels += 1;
    }
  };
  const formik = {
    values: { city: "", warehouses: "", deliveryType: "warehouse" },
    touched: {},
    errors: {},
    handleChange: () => {},
    setFieldValue: (field, value) => {
      formik.values[field] = value;
    },
    setFormikState: (update) =>
      Object.assign(formik.values, update(formik).values)
  };
  const element = (type, props) => ({ type, props });
  const respond = async (method, params, signal) => {
    methods.push(method);
    requests.push(params);
    if (params.warehouseRef) {
      const lookup = deferred();
      branchLookups.push({ ref: params.warehouseRef, signal, ...lookup });
      return { data: await lookup.promise };
    }
    if (params.cityName) {
      return {
        data: settlementLookup
          ? await settlementLookup(params, signal)
          : { success: true, data: [{ Addresses: settlements }] }
      };
    }
    return {
      data: {
        success: true,
        data: settlementBranches[params.settlementRef] ?? []
      }
    };
  };
  const { ContactForm } = createLoader({
    react: runner.react,
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    axios: {
      __esModule: true,
      default: {
        post: (url, params, { signal }) => respond("POST", params, signal),
        get: (url, { params, signal }) => respond("GET", params, signal)
      }
    },
    "next-intl": {
      useLocale: () => locale,
      useTranslations: () => (key) => key
    },
    "@/componets/atoms": {
      Field: "Field",
      FieldFormat: "FieldFormat",
      Icon: "Icon",
      Typography: "Typography"
    },
    "@/componets/molecules": { Autocomplete: "Autocomplete" },
    "@/hooks/index": {
      useAsyncList: ({ asyncFunction }) => {
        list.search = asyncFunction;
        return list;
      },
      useMediaQuery: () => screen.phone
    },
    "@/lib/storefrontAnalytics": { trackBranchMap: () => {} },
    "./PickerField": { PickerField: "PickerField" },
    "./PickerSheet": { PickerSheet: "PickerSheet" },
    "./useBranchMap": {
      useBranchMap: (options) => {
        map.options = options;
        return {
          status: map.status,
          open: () => {
            map.opens += 1;
          },
          cancel: () => {
            map.cancels += 1;
          }
        };
      }
    },
    "./useDeliveryEstimate": {
      useDeliveryEstimate: (fetchRange, cityRef, type) => {
        Object.assign(estimate, { cityRef, type });
        return null;
      }
    }
  })(resolve(src, "componets/organisms/ContactForm/index.tsx"));

  const view = () => {
    if (checkout)
      Object.assign(
        formik,
        formRunner.render(() => useFormik(checkout))
      );
    const fields = { pickers: {}, statuses: [], alerts: [] };
    walk(
      runner.render(() =>
        ContactForm({
          formik,
          onEdit,
          privateLookup,
          deliveryOnly,
          submitButton,
          ...submission?.()
        })
      ),
      (node) => {
        if (node.type === "Field" || node.type === "FieldFormat")
          fields[node.props.name] = node.props;
        if (node.type === "Autocomplete") fields[node.props.name] = node.props;
        if (node.type === "PickerField") {
          fields.pickers[node.props.label.split(".").at(-1)] = node.props;
        }
        if (node.type === "PickerSheet") fields.sheet = node.props;
        if (node.type === "input" && node.props.type === "radio") {
          fields[node.props.value] = node.props;
        }
        if (node.type === "button" && node.props["aria-haspopup"]) {
          fields.mapButton = node.props;
        }
        if (
          node.type === "button" &&
          node.props.children === "warehouseStatus.retry"
        )
          fields.retry = node.props;
        if (node.props?.role === "status") {
          fields.statuses.push(node.props.children);
        }
        if (node.props?.role === "alert") {
          fields.alerts.push(node.props.children);
        }
        if (
          node.type === "p" &&
          node.props.children?.startsWith?.("branchMap.")
        )
          fields.mapStatus = node.props;
      }
    );
    return fields;
  };
  const answerLookup = async (record) => {
    branchLookups.at(-1).resolve({
      success: true,
      data: record ? [record] : []
    });
    await flush();
    view();
  };
  const failLookup = async () => {
    branchLookups.at(-1).reject(new Error("offline"));
    await flush();
    view();
  };
  const chooseCity = async (city) => {
    list.data = [city];
    view().city.handleOptionClick(city);
    await flush();
    view();
  };
  view();
  return {
    view,
    unmount: () => {
      runner.unmount();
      formRunner.unmount();
    },
    map,
    submitButton,
    screen,
    estimate,
    formik,
    list,
    requests,
    methods,
    branchLookups,
    settlementBranches,
    settlements,
    answerLookup,
    failLookup,
    chooseCity
  };
};
