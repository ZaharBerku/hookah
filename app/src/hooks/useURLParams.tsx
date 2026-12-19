import { useSearchParams } from "next/navigation";

import { usePublicPathname } from "@/hooks/usePublicPathname";
import { dropRenamedParams } from "@/utils/catalog/filters";

type ParamValue = any[] | string | boolean | number | undefined;

const useURLParams = () => {
  const pathname = usePublicPathname();
  const searchParams = useSearchParams();

  const updateURLParamsMany = (changes: Record<string, ParamValue>) => {
    const current = new URLSearchParams(Array.from(searchParams.entries()));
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
    window.scrollTo(0, 0);
  };

  const updateURLParams = (paramName: string, paramValue?: ParamValue) =>
    updateURLParamsMany({ [paramName]: paramValue });

  return { updateURLParams, updateURLParamsMany, searchParams };
};

export { useURLParams };
