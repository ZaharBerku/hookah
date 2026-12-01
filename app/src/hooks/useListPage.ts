"use client";

import { useSearchParams } from "next/navigation";

import { parseListPage } from "@/utils/catalog/filters";

export const useListPage = () =>
  parseListPage(useSearchParams().getAll("page"));
