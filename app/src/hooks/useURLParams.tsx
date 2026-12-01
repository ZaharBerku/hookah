import { usePathname, useSearchParams } from "next/navigation";

const useURLParams = () => {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const updateURLParams = (
    paramName: string,
    paramValue?: any[] | string | boolean | number
  ) => {
    const current = new URLSearchParams(Array.from(searchParams.entries()));
    current.delete("page");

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

    const search = current.toString();
    const query = search ? `?${search}` : "";

    window.history.pushState(
      null,
      "",
      decodeURIComponent(`${pathname}${query}`)
    );
    window.scrollTo(0, 0);
  };

  return { updateURLParams, searchParams };
};

export { useURLParams };
