import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { useForm } from "@strapi/strapi/admin";
import isEqual from "lodash/isEqual";

const stamp = "compatibilityDraftVersion";

export function DraftVersion({ model, document, activeTab }) {
  const values = useForm("DraftVersion", (s) => s.values);
  const initial = useForm("DraftVersion", (s) => s.initialValues);
  const setValues = useForm("DraftVersion", (s) => s.setValues);
  useLayoutEffect(() => {
    if (!document?.updatedAt || activeTab === "published") return;
    if (model !== "api::compatibility-set.compatibility-set" && model !== "api::product.product") return;
    if (isEqual(values, initial)) return;
    const { [stamp]: recorded, ...fields } = values;
    const { [stamp]: original, ...baseline } = initial;
    if (isEqual(fields, baseline)) {
      if (recorded !== original) setValues(initial);
    } else if (!recorded || (recorded === original && recorded !== document.updatedAt)) {
      setValues({ ...values, [stamp]: document.updatedAt });
    }
  }, [model, document?.updatedAt, activeTab, values, initial, setValues]);
  return null;
}
DraftVersion.position = "header";

export function guardPublish(actions) {
  return actions.map((Action) => {
    if (Action.type !== "publish") return Action;
    function Publish(props) {
      const description = Action(props);
      const modified = useForm("PublishVersion", (s) => s.modified);
      const resetForm = useForm("PublishVersion", (s) => s.resetForm);
      const getValues = useForm("PublishVersion", (s) => s.getValues);
      const version = props.document?.updatedAt;
      if (
        !description ||
        !version ||
        modified ||
        !["api::compatibility-set.compatibility-set", "api::product.product"].includes(props.model)
      )
        return description;
      return {
        ...description,
        onClick: (...args) => {
          flushSync(() => resetForm({ ...getValues(), [stamp]: version }));
          return description.onClick(...args);
        },
      };
    }
    return Object.assign(Publish, { type: Action.type, position: Action.position });
  });
}
