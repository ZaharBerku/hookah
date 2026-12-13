import type { ReactNode } from "react";
import { PatternFormatProps } from "react-number-format";

import { Classes } from "@/utils/types";

export type FieldFormatProps = PatternFormatProps & {
  classes?: Classes & {
    label?: string;
    helperText?: string;
    containerInput?: string;
  };
  label?: string | ReactNode;
  helperText?: string | boolean;
  isError?: boolean;
  isRequred?: boolean;
  full?: boolean;
  normalizeDigits?: (digits: string, insertedAtStart: boolean) => string;
  sideElements?: {
    right?: ReactNode;
    left?: ReactNode;
  };
};

export type TypeField = "main";
