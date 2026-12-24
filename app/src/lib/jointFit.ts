import { gql } from "@apollo/client";

import { addPageTags, productPageTag } from "@/lib/catalogRead";
import { markDegradedRender } from "@/lib/degradedRender";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { isGravityBong } from "@/utils/catalog/bong";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { getProductPath } from "@/utils/seo/productPath";
import { isProductPath, productUrl } from "@/utils/seo/productRoute";

export const JOINT_MM = { j14: "14,5", j18: "18,8", j29: "29,2" } as const;

export type Joint = keyof typeof JOINT_MM;
export type JointRole = "bong" | "part";

const BONG_TYPE = "bonhy";
const PART_TYPE = "shlify";
export const MAX_JOINT_ITEMS = 8;
const MAX_JOINT_ROWS = 24;

export interface JointSource {
  joint: Joint;
  role: JointRole;
}

export interface JointItem {
  compositeId: string;
  href: string;
  name: string;
  imageUrl: string | null;
  price: number;
  discount: number | null;
}

const isJoint = (value: unknown): value is Joint =>
  typeof value === "string" && Object.keys(JOINT_MM).includes(value);

export const jointSourceOf = (attributes: any): JointSource | null => {
  if (attributes?.category?.data?.attributes?.name !== "bong") return null;
  const joint =
    attributes?.currentProduct?.bong?.data?.attributes?.jointSize ?? null;
  if (!isJoint(joint)) return null;
  const type = attributes?.type?.data?.attributes?.slugType;
  // The bowl sits on the bottle neck of a gravity bong: stems and precoolers do not fit it.
  if (type === BONG_TYPE && isGravityBong(attributes?.name)) return null;
  if (type === BONG_TYPE) return { joint, role: "bong" };
  if (type === PART_TYPE) return { joint, role: "part" };
  return null;
};

const sourceQuery = gql`
  query GetJointSource($locale: I18NLocaleCode!, $compositeId: String!) {
    products: products_connection(
      locale: $locale
      filters: { compositeId: { eq: $compositeId } }
    ) {
      data {
        attributes {
          name
          category {
            data {
              attributes {
                name
              }
            }
          }
          type {
            data {
              attributes {
                slugType
              }
            }
          }
          currentProduct {
            bong {
              data {
                attributes {
                  jointSize
                }
              }
            }
          }
        }
      }
    }
  }
`;

export async function loadJointSource(
  compositeId: string,
  locale: "uk" | "ru"
): Promise<JointSource | null> {
  try {
    const { data } = await withTimeout(
      cachedQuery({
        query: sourceQuery,
        variables: { locale, compositeId },
        scopes: [{ c: compositeId }],
        storeWhen: () => "store" as const,
        pageTags: [productPageTag(compositeId)]
      }),
      4000,
      "Joint source timed out"
    );
    return jointSourceOf(data?.products?.data?.at(0)?.attributes);
  } catch (error) {
    console.error("Joint source could not be loaded", error);
    markDegradedRender();
    return null;
  }
}

const query = gql`
  query GetJointFit(
    $locale: I18NLocaleCode!
    $type: String!
    $joint: String!
    $compositeId: String!
    $limit: Int!
  ) {
    products: products_connection(
      locale: $locale
      filters: {
        compositeId: { ne: $compositeId }
        category: { name: { eq: "bong" } }
        type: { slugType: { eq: $type } }
        currentProduct: { bong: { jointSize: { eq: $joint } } }
      }
      sort: ["likes:desc", "compositeId:asc"]
      pagination: { limit: $limit }
    ) {
      data {
        attributes {
          name
          numberOf
          price
          discount
          compositeId
          brand {
            data {
              attributes {
                slug
              }
            }
          }
          category {
            data {
              attributes {
                name
              }
            }
          }
          type {
            data {
              attributes {
                slugType
              }
            }
          }
          previewImage {
            data {
              attributes {
                url
                formats
              }
            }
          }
        }
      }
    }
  }
`;

const thumbnail = (image: any): string | null => {
  const url = image?.formats?.w200?.url ?? image?.formats?.thumbnail?.url;
  return url ?? image?.url ?? null;
};

export const selectJointItems = (
  rows: any[],
  locale: "uk" | "ru"
): JointItem[] => {
  const items: JointItem[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const product = row?.attributes;
    const price = Number(product?.price);
    if (!product || !(product.numberOf > 0) || !(price > 0)) continue;
    const path = getProductPath(product);
    if (!isProductPath(path) || seen.has(product.compositeId)) continue;
    seen.add(product.compositeId);
    const image = thumbnail(product.previewImage?.data?.attributes);
    items.push({
      compositeId: product.compositeId,
      href: productUrl(locale, path),
      name: product.name,
      imageUrl: image && replaceS3WithCDN(image),
      price,
      discount: product.discount == null ? null : Number(product.discount)
    });
    if (items.length === MAX_JOINT_ITEMS) break;
  }
  return items;
};

// A part page lists bongs with a stem; a gravity bong takes a bowl only.
export const listableJointRows = (rows: any[], role: JointRole): any[] =>
  role === "part"
    ? rows.filter((row) => !isGravityBong(row?.attributes?.name))
    : rows;

export async function loadJointItems(
  compositeId: string,
  source: JointSource,
  locale: "uk" | "ru"
): Promise<JointItem[]> {
  try {
    const { data } = await withTimeout(
      cachedQuery({
        query,
        variables: {
          locale,
          compositeId,
          joint: source.joint,
          type: source.role === "bong" ? PART_TYPE : BONG_TYPE,
          limit: MAX_JOINT_ROWS
        },
        storeWhen: () => "store" as const,
        pageTags: [productPageTag(compositeId)]
      }),
      4000,
      "Joint fit timed out"
    );
    const rows = listableJointRows(data?.products?.data ?? [], source.role);
    // A listed product that sells out or comes back replaces this page too.
    addPageTags(
      rows
        .map((row) => row?.attributes?.compositeId)
        .filter((id): id is string => typeof id === "string")
        .map(productPageTag)
    );
    return selectJointItems(rows, locale);
  } catch (error) {
    console.error("Joint fit could not be loaded", error);
    markDegradedRender();
    return [];
  }
}
