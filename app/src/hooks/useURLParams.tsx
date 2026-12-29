import { useSearchParams } from "next/navigation";

import { usePublicPathname } from "@/hooks/usePublicPathname";
import { dropRenamedParams } from "@/utils/catalog/filters";

type ParamValue = any[] | string | boolean | number | undefined;

const useURLParams = () => {
  const pathname = usePublicPathname();
  const searchParams = useSearchParams();

  const updateURLParamsMany = (
    changes: Record<string, ParamValue>,
    scroll = true
  ) => {
    // The address bar may be ahead of the last render: a price left in its field lands under the
    // press that changes the next filter.
    const current = new URLSearchParams(window.location.search);
    current.delete("page");

    for (const [paramName, paramValue] of Object.entries(changes)) {
      dropRenamedParams(current, paramName);
      if (Array.isArray(paramValue)) {
        if (paramValue.length > 0) {
          current.set(paramName, paramValue.join(","));
        } else {
          current.delete(paramName);
        }
      } else if (paramValue) {
        current.set(paramName, paramValue.toString());
      } else {
        current.delete(paramName);
      }
    }

    const search = current.toString();
    const query = search ? `?${search}` : "";

    window.history.pushState(null, "", `${pathname}${query}`);
    if (scroll) window.scrollTo(0, 0);
  };

  const updateURLParams = (paramName: string, paramValue?: ParamValue) =>
    updateURLParamsMany({ [paramName]: paramValue });

  return { updateURLParams, updateURLParamsMany, searchParams };
};

export { useURLParams };
