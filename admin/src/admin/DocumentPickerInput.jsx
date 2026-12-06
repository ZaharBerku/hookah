import { forwardRef } from "react";
import { Link as RouterLink, useParams } from "react-router-dom";
import { Button, Field, Flex, Link, Typography } from "@strapi/design-system";
import { useForm, useQueryParams } from "@strapi/strapi/admin";
import { decodeCloneChoice, encodeCloneChoice } from "../compatibility/clone-choice.mjs";
import { CatalogSearch, CardLabel, useCatalog } from "./compatibility/CatalogSearch";
import { VariantAssignment } from "./compatibility/VariantAssignment";
import { useMessage } from "./compatibility/messages";

const SET = "api::compatibility-set.compatibility-set";
const collection = "/content-manager/collection-types/";
const tab = { tag: RouterLink, target: "_blank", rel: "noopener noreferrer" };

export default forwardRef(function DocumentPickerInput(
  { labelAction, hint, error, required, attribute, name, value, onChange, disabled },
  ref
) {
  const { origin, slug } = useParams();
  const [{ query }] = useQueryParams();
  const t = useMessage();
  const assignment = attribute.options.target === SET;
  const ownerId = useForm("DocumentPicker", (s) => s.initialValues.documentId);
  const formLocale = useForm("DocumentPicker", (s) => s.initialValues.locale);
  const locale = assignment ? formLocale ?? query.plugins?.i18n?.locale : undefined;
  const clone = assignment && origin && (!ownerId || origin === ownerId) && slug === "api::product.product" && name === "compatibilitySetRef";
  const selectedId = clone ? decodeCloneChoice(value) : value;
  const kind = assignment ? "sets" : "products";
  const context = attribute.options.context;
  const type = useForm("DocumentPicker", (s) => s.values.product?.[0]?.__component);
  const [, listPath, row, field] = name.match(/^(.+)\.(\d+)\.([^.]+)$/) ?? [];
  const index = Number(row);
  const items = useForm("DocumentPicker", (s) => listPath?.split(".").reduce((value, key) => value?.[key], s.values));
  const moveFieldRow = useForm("DocumentPicker", (s) => s.moveFieldRow);
  const blocked = (items ?? []).filter((_, i) => i !== index).map((entry) => entry[field]);
  const show = !assignment || type !== "products.tobacco" || Boolean(selectedId);
  const selection = useCatalog("selected", { id: selectedId, kind, context, locale }, show && Boolean(selectedId));
  const current = selection.data;
  const clear = () => onChange(name, null);
  if (!show) return null;
  return (
    <Field.Root name={name} hint={hint} error={error} required={required}>
      <Flex direction="column" alignItems="stretch" gap={2}>
        <Field.Label action={labelAction}>{t(assignment ? "parts" : listPath === "items" ? "part" : "product")}</Field.Label>
        {selectedId && (
          <div aria-live="polite">
            {current ? (
              <CardLabel card={current} />
            ) : (
              <Typography>
                {t(selection.isLoading ? "loading" : selection.isError ? "error" : "missing")}
              </Typography>
            )}
            {current?.parts?.length > 0 && (
              <ul>
                {current.parts.map((p) => (
                  <li key={p.documentId}>
                    <Typography>{p.name}</Typography>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <CatalogSearch
          key={selectedId || "empty"}
          ref={ref}
          kind={kind}
          context={context}
          name={name}
          locale={locale}
          disabled={disabled}
          value={selectedId}
          selected={current}
          blocked={blocked}
          choose={(row) => onChange(name, clone ? encodeCloneChoice(row.documentId) : row.documentId)}
        />
        {selectedId && !disabled && (
          <Button type="button" variant="tertiary" onClick={clear}>
            {t("clear")}
          </Button>
        )}
        {assignment && !disabled && (
          <Flex wrap="wrap" gap={3}>
            <Link {...tab} to={collection + SET + "/create"}>
              {t("create")}
            </Link>
            {current && (
              <>
                <Link {...tab} to={collection + SET + "/" + current.documentId}>
                  {t("edit")}
                </Link>
                <Link {...tab} to={collection + SET + "/clone/" + current.documentId}>
                  {t("copy")}
                </Link>
              </>
            )}
          </Flex>
        )}
        {assignment &&
          !disabled &&
          current &&
          (ownerId && !clone ? (
            <VariantAssignment
              key={[ownerId, locale, selectedId].join("-")}
              source={ownerId}
              set={selectedId}
              locale={locale}
            />
          ) : (
            <Typography>{t("saveFirst")}</Typography>
          ))}
        {!disabled && Number.isInteger(index) && items?.length > 1 && (
          <Flex gap={2}>
            <Button
              type="button"
              variant="tertiary"
              disabled={index === 0}
              onClick={() => moveFieldRow(listPath, index, index - 1)}
            >
              {t("up")}
            </Button>
            <Button
              type="button"
              variant="tertiary"
              disabled={index === items.length - 1}
              onClick={() => moveFieldRow(listPath, index, index + 1)}
            >
              {t("down")}
            </Button>
          </Flex>
        )}
        <Field.Hint />
        <Field.Error />
      </Flex>
    </Field.Root>
  );
});
