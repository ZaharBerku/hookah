import { visit } from "graphql";

const CONNECTION = "_connection";
const V5_RENAMES = { orderStatus: "status" };

export const toV4 = (document) =>
  visit(document, {
    FragmentDefinition(node) {
      const isEntity = node.selectionSet.selections.some(
        (s) => s.kind === "Field" && s.name.value === "attributes"
      );
      if (!isEntity) return undefined;
      const name = `${node.typeCondition.name.value}Entity`;
      return {
        ...node,
        typeCondition: {
          ...node.typeCondition,
          name: { ...node.typeCondition.name, value: name }
        }
      };
    },
    ObjectField(node) {
      const name = V5_RENAMES[node.name.value];
      return name ? { ...node, name: { ...node.name, value: name } } : undefined;
    },
    Field(node) {
      const renamed = V5_RENAMES[node.name.value];
      if (renamed) {
        return {
          ...node,
          alias: node.alias?.value === renamed ? undefined : node.alias,
          name: { ...node.name, value: renamed }
        };
      }
      if (!node.name.value.endsWith(CONNECTION)) return undefined;
      const name = node.name.value.slice(0, -CONNECTION.length);
      const argumentsV4 =
        name === "orders"
          ? [
              {
                kind: "Argument",
                name: { kind: "Name", value: "publicationState" },
                value: { kind: "EnumValue", value: "PREVIEW" }
              },
              ...node.arguments
            ]
          : node.arguments;
      return {
        ...node,
        alias: node.alias?.value === name ? undefined : node.alias,
        name: { ...node.name, value: name },
        arguments: argumentsV4
      };
    }
  });

const fragmentsOf = (document) =>
  Object.fromEntries(
    document.definitions
      .filter((d) => d.kind === "FragmentDefinition")
      .map((d) => [d.name.value, d])
  );

const operationOf = (document) =>
  document.definitions.find((d) => d.kind === "OperationDefinition");

// Fields selected at one level, keyed by response key, with fragments merged.
const fieldsOf = (selections, fragments, out = new Map()) => {
  for (const selection of selections) {
    if (selection.kind === "Field") {
      const key = selection.alias?.value ?? selection.name.value;
      const children = selection.selectionSet?.selections ?? [];
      const known = out.get(key);
      out.set(key, {
        leaf: !selection.selectionSet,
        selections: known ? [...known.selections, ...children] : children
      });
    } else if (selection.kind === "InlineFragment") {
      fieldsOf(selection.selectionSet.selections, fragments, out);
    } else if (selection.kind === "FragmentSpread") {
      fieldsOf(
        fragments[selection.name.value].selectionSet.selections,
        fragments,
        out
      );
    }
  }
  return out;
};

const canonical = (value) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]])
        )
      : item
  );

const isEmptyWrapper = (field, fragments, value) => {
  if (Array.isArray(value) || Object.keys(value).length !== 1) return false;
  if (value.data !== null) return false;
  const keys = [...fieldsOf(field.selections, fragments).keys()];
  return keys.length === 1 && keys[0] === "data";
};

// Walks a response along the document's selection set. Leaves are never
// descended into, so JSON scalars count as one value. Shape paths drop list
// indexes; value paths keep them, so list order and length are compared.
export const describe = (document, data, { ignoreIds = false } = {}) => {
  const fragments = fragmentsOf(document);
  const shape = new Map();
  const values = [];
  const add = (path, kind) => {
    if (!shape.has(path)) shape.set(path, new Set());
    shape.get(path).add(kind);
  };

  const visitValue = (field, key, value, typePath, valuePath) => {
    if (value === null || value === undefined) {
      add(typePath, "null");
      values.push(`${valuePath}=null`);
      return;
    }
    if (field.leaf) {
      add(typePath, typeof value === "object" ? "json" : typeof value);
      if (!(ignoreIds && key === "id")) {
        values.push(`${valuePath}=${canonical(value)}`);
      }
      return;
    }
    if (Array.isArray(value)) {
      add(typePath, "list");
      values.push(`${valuePath}#=${value.length}`);
      value.forEach((item, index) =>
        visitValue(field, key, item, `${typePath}[]`, `${valuePath}[${index}]`)
      );
      return;
    }
    add(typePath, "object");
    if (isEmptyWrapper(field, fragments, value)) {
      add(`${typePath}.data`, "null");
      values.push(`${valuePath}=null`);
      return;
    }
    visitObject(field.selections, value, typePath, valuePath);
  };

  const visitObject = (selections, value, typePath, valuePath) => {
    for (const [key, field] of fieldsOf(selections, fragments)) {
      if (!(key in value)) continue;
      const prefix = (path) => (path ? `${path}.${key}` : key);
      visitValue(field, key, value[key], prefix(typePath), prefix(valuePath));
    }
  };

  visitObject(operationOf(document).selectionSet.selections, data, "", "");
  return { shape, values };
};

// Root fields that select `data` must return at least one row; others must not be null.
export const emptyRoots = (document, data) => {
  const fragments = fragmentsOf(document);
  const roots = fieldsOf(
    operationOf(document).selectionSet.selections,
    fragments
  );
  return [...roots]
    .filter(([key, field]) => {
      const value = data?.[key];
      if (value === null || value === undefined) return true;
      if (!fieldsOf(field.selections, fragments).has("data")) return false;
      const rows = value.data;
      return Array.isArray(rows) ? rows.length === 0 : rows === null;
    })
    .map(([key]) => key);
};

const NULL = "null";
const withoutNull = (kinds) => [...(kinds ?? [])].filter((k) => k !== NULL);

// A path is compared only when both sides returned a non-null value there:
// null is valid for every nullable field, and what is null on one side only
// is a data difference, reported by compareValues.
export const compareShapes = (reference, target) => {
  const conflicts = [];
  const onlyReference = [];
  const onlyTarget = [];
  const paths = new Set([...reference.keys(), ...target.keys()]);
  for (const path of [...paths].sort()) {
    const a = withoutNull(reference.get(path));
    const b = withoutNull(target.get(path));
    if (!a.length && !b.length) continue;
    if (!b.length) {
      onlyReference.push(path);
      continue;
    }
    if (!a.length) {
      onlyTarget.push(path);
      continue;
    }
    if (a.includes("json") || b.includes("json")) continue;
    if (a.sort().join() !== b.sort().join()) {
      conflicts.push(`${path}: v4 ${a.join("|")}, v5 ${b.join("|")}`);
    }
  }
  return { conflicts, onlyReference, onlyTarget };
};

const pathOf = (line) => line.slice(0, line.search(/#?=/));

export const compareValues = (reference, target) => {
  const inTarget = new Set(target);
  const inReference = new Set(reference);
  return [
    ...reference
      .filter((line) => !inTarget.has(line))
      .map((line) => ({ side: "v4", path: pathOf(line), line })),
    ...target
      .filter((line) => !inReference.has(line))
      .map((line) => ({ side: "v5", path: pathOf(line), line }))
  ];
};
