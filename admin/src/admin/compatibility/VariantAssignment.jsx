import { useState } from "react";
import { useFetchClient } from "@strapi/strapi/admin";
import { Button, Checkbox, Field, Flex, Typography } from "@strapi/design-system";
import { CatalogSearch, CardLabel, useCatalog } from "./CatalogSearch";
import { useMessage } from "./messages";

export function VariantAssignment({ source, locale, set }) {
  const t = useMessage();
  const { post } = useFetchClient();
  const [open, setOpen] = useState(false);
  const [selected, select] = useState([]);
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const group = useCatalog("variants", { source, locale }, open);
  const ids = selected.map((r) => r.documentId);
  function toggle(row) {
    select(
      ids.includes(row.documentId)
        ? selected.filter((r) => r.documentId !== row.documentId)
        : [...selected, row]
    );
  }
  async function submit() {
    setBusy(true);
    setMessage("");
    try {
      const { data } = await post("/compatibility/" + (review ? "apply" : "preview"), {
        source,
        locale,
        set,
        rows: (review ?? selected).map((r) => ({
          documentId: r.documentId,
          version: r.version,
          overwrite: r.confirmed === true,
        })),
      });
      if (review) {
        setOpen(false);
        select([]);
        setReview(null);
        setMessage(t("done"));
      } else setReview(data.data);
    } catch (e) {
      setReview(null);
      setMessage([e.response?.data?.error?.message ?? e.message, t("refresh")].join(" "));
    } finally {
      setBusy(false);
    }
  }
  const candidates = new Map([...(group.data?.results ?? []), ...selected].map((r) => [r.documentId, r]));
  return (
    <Flex direction="column" alignItems="stretch" gap={2}>
      {!open && (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setOpen(true);
            setMessage("");
          }}
        >
          {t("variants")}
        </Button>
      )}
      {open && !review && (
        <>
          <Field.Root name="variantSearch">
            <CatalogSearch
              path="variants"
              kind="products"
              source={source}
              locale={locale}
              choose={toggle}
              blocked={ids}
              disabled={busy}
            />
          </Field.Root>
          {group.isError && <Typography>{t("error")}</Typography>}
          {[...candidates.values()].map((row) => (
            <Checkbox
              key={row.documentId}
              checked={ids.includes(row.documentId)}
              disabled={busy}
              onCheckedChange={() => toggle(row)}
            >
              <CardLabel card={row} />
            </Checkbox>
          ))}
        </>
      )}
      {review?.map((row) => (
        <Flex key={row.documentId} direction="column" alignItems="start" gap={1}>
          <Typography>
            {row.name} · {row.sku} · {row.current || t(row.assigned ? "missing" : "none")}
          </Typography>
          {row.overwrite && (
            <Checkbox
              checked={!!row.confirmed}
              disabled={busy}
              onCheckedChange={(confirmed) =>
                setReview(review.map((r) => (r === row ? { ...r, confirmed } : r)))
              }
            >
              {t("replace")} · {row.name}
            </Checkbox>
          )}
        </Flex>
      ))}
      {open && (
        <Flex gap={2} wrap="wrap">
          <Button
            type="button"
            loading={busy}
            disabled={busy || !ids.length || review?.some((r) => r.overwrite && !r.confirmed)}
            onClick={submit}
          >
            {t(review ? "apply" : "review")}
          </Button>
          <Button
            type="button"
            variant="tertiary"
            disabled={busy}
            onClick={() => {
              setOpen(false);
              setReview(null);
              select([]);
            }}
          >
            {t("cancel")}
          </Button>
        </Flex>
      )}
      {message && <Typography role="status">{message}</Typography>}
    </Flex>
  );
}
