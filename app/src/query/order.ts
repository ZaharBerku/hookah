import { gql } from "@apollo/client";

import orderUk from "../../messages/order-uk.json";

export const CREATE_ORDER_MUTATION = gql`
  mutation CreateOrder($data: OrderInput!) {
    createOrder(data: $data) {
      data {
        id
        attributes {
          documentId
          name
          lastName
          phoneNumber
          address
          status: orderStatus
          order
          department
          deliveryType
          street
          house
          apartment
          promocode
          promocodeDiscount
          notifiedAt
          publishedAt
        }
      }
    }
  }
`;

export const GET_ORDER_PRODUCTS_QUERY = gql`
  query GetOrderProducts($locale: I18NLocaleCode!, $compositeIds: [String]!) {
    products: products_connection(
      locale: $locale
      filters: { compositeId: { in: $compositeIds } }
      sort: "compositeId:asc"
      pagination: { limit: 100 }
    ) {
      data {
        attributes {
          compositeId
          odId
          name
          numberOf
        }
      }
    }
  }
`;

export const GET_ORDER_BY_KEY_QUERY = gql`
  query GetOrderByKey($key: String!) {
    orders: orders_connection(
      filters: { idempotencyKey: { eq: $key } }
      pagination: { limit: 1 }
    ) {
      data {
        id
        attributes {
          documentId
          name
          lastName
          phoneNumber
          address
          department
          deliveryType
          street
          house
          apartment
          order
          originalItems
          promocode
          promocodeDiscount
          requestHash
          stockReserved
          notifiedAt
          status: orderStatus
          createdAt
        }
      }
    }
  }
`;

// Orders nobody has tried to send yet, then the tried ones from the least recent attempt. The second list has no
// status filter: a delivery that has started is finished even when the order has already left processing.
export const GET_UNNOTIFIED_ORDERS_QUERY = gql`
  query GetUnnotifiedOrders($limit: Int!) {
    orders: orders_connection(
      filters: {
        notifiedAt: { null: true }
        notifyClaimedAt: { null: true }
        stockReserved: { eq: true }
        idempotencyKey: { notNull: true }
        orderStatus: { in: ${JSON.stringify([orderUk.processing, orderUk.confirmed])} }
      }
      sort: "createdAt:asc"
      pagination: { limit: $limit }
    ) {
      data {
        id
        attributes {
          documentId
          name
          lastName
          phoneNumber
          address
          department
          deliveryType
          street
          house
          apartment
          order
          originalItems
          promocode
          promocodeDiscount
          stockReserved
          notifiedAt
          notifyClaimedAt
          status: orderStatus
          statusChangedBy
        }
      }
    }
    claimed: orders_connection(
      filters: {
        notifiedAt: { null: true }
        notifyClaimedAt: { notNull: true }
        idempotencyKey: { notNull: true }
      }
      sort: "notifyClaimedAt:asc"
      pagination: { limit: $limit }
    ) {
      data {
        id
        attributes {
          documentId
          name
          lastName
          phoneNumber
          address
          department
          deliveryType
          street
          house
          apartment
          order
          originalItems
          promocode
          promocodeDiscount
          stockReserved
          notifiedAt
          notifyClaimedAt
          status: orderStatus
          statusChangedBy
        }
      }
    }
  }
`;

export const GET_ORDER_BY_DOCUMENT_ID_QUERY = gql`
  query GetOrderByDocumentId($documentId: ID!) {
    orders: orders_connection(
      filters: { documentId: { eq: $documentId } }
      pagination: { limit: 1 }
    ) {
      data {
        id
        attributes {
          documentId
          name
          lastName
          phoneNumber
          address
          department
          deliveryType
          street
          house
          apartment
          order
          originalItems
          promocode
          promocodeDiscount
          stockReserved
          notifiedAt
          notifyClaimedAt
          postedAt
          status: orderStatus
          statusChangedBy
          createdAt
        }
      }
    }
  }
`;
