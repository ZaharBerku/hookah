import { useEffect, useState } from "react";
import { Checkbox, Flex, Typography } from "@strapi/design-system";
import { useFetchClient, useNotification } from "@strapi/strapi/admin";

const PRODUCT_UID = "api::product.product";

const TEXT = {
  title: "Постачальники",
  label: "Наш склад, контролюємо самі",
  on: "Моніторинг постачальників не змінює ціну й наявність цього товару (усі мови, чернетка й опублікований).",
  off: "Ціну й наявність веде моніторинг постачальників, якщо товар прив'язаний до їхніх товарів.",
  denied: "Змінити позначку може лише той, хто може редагувати товари постачальників і цей товар у всіх мовах.",
  loading: "Завантаження…",
  error: "Не вдалося прочитати позначку складу.",
  saveError: "Позначку не збережено.",
  marked: "Товар позначено як наш склад",
  unmarked: "Товар знову веде моніторинг постачальників з наступного обходу",
};

function OwnStockToggle({ documentId }) {
  const { get, put } = useFetchClient();
  const { toggleNotification } = useNotification();
  const [state, setState] = useState({ status: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    get(`/supplier-watch/own-stock/${documentId}`)
      .then(({ data }) => active && setState({ status: "ready", ...data.data }))
      .catch(() => active && setState({ status: "error" }));
    return () => {
      active = false;
    };
  }, [documentId, get]);

  if (state.status === "loading") return <Typography role="status">{TEXT.loading}</Typography>;
  if (state.status === "error") return <Typography role="status">{TEXT.error}</Typography>;

  const change = async (checked) => {
    const ownStock = checked === true;
    setBusy(true);
    try {
      const { data } = await put(`/supplier-watch/own-stock/${documentId}`, { ownStock });
      setState({ status: "ready", ...data.data });
      toggleNotification({ type: "success", message: ownStock ? TEXT.marked : TEXT.unmarked });
    } catch (error) {
      toggleNotification({ type: "danger", message: error?.response?.data?.error?.message ?? TEXT.saveError });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flex direction="column" alignItems="start" gap={2}>
      <Checkbox checked={state.ownStock} disabled={busy || !state.canChange} onCheckedChange={change}>
        {TEXT.label}
      </Checkbox>
      <Typography variant="pi" textColor="neutral600">
        {state.ownStock ? TEXT.on : TEXT.off}
      </Typography>
      {state.note && <Typography variant="pi">{state.note}</Typography>}
      {!state.canChange && <Typography variant="pi" textColor="neutral600">{TEXT.denied}</Typography>}
    </Flex>
  );
}

export function OwnStockPanel({ model, documentId, document }) {
  const id = documentId ?? document?.documentId;
  if (model !== PRODUCT_UID || !id) return null;
  return { title: TEXT.title, content: <OwnStockToggle documentId={id} /> };
}
