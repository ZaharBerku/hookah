/**
 * The part of the CMS that hands out the parts of an order, kept in memory. The CMS specs run the same storefront
 * code against the real one, so this keeps only what the storefront can see.
 */
export const createFakeCms = () => {
  const deliveries = new Map();
  const cms = {
    /** The IDs of the claimed orders, one per call. */
    claims: [],
    /** What was registered, in order: `{ orderId, posts: [{ messageId, text, snapshot }] }`. */
    registered: [],
    /** Frees every order from its sender, as the end of the lease does. */
    expireLeases: () => {
      for (const delivery of deliveries.values()) delivery.owner = null;
    },
    partsOf: (orderId) =>
      deliveries.get(orderId)?.parts.map(({ state }) => state)
  };

  const handOut = (delivery, owner) => {
    const index = delivery.parts.findIndex(({ state }) => state !== "sent");
    if (index < 0) return null;
    delivery.owner = owner;
    delivery.parts[index].state = "sending";
    return {
      state: "next",
      id: delivery.id,
      part: index + 1,
      total: delivery.parts.length,
      text: delivery.parts[index].text
    };
  };

  const finish = (orderId, delivery) => {
    delivery.done = true;
    const posts = delivery.parts.map(({ messageId, text, snapshot }) => ({
      messageId,
      text,
      snapshot
    }));
    cms.registered.push({ orderId, posts });
    return { state: "done", posts: posts.length };
  };

  cms.claim = async (orderId, { owner, parts, resolve }) => {
    cms.claims.push(orderId);
    let delivery = deliveries.get(orderId);
    const answer = (step) => ({
      notified: Boolean(delivery?.done),
      delivery: step
    });
    if (delivery?.done) return answer({ state: "none" });
    if (delivery?.owner && delivery.owner !== owner) {
      return answer({ state: "busy" });
    }
    if (resolve) {
      const part = delivery?.parts[resolve.part - 1];
      if (part?.state !== "sending") {
        throw Object.assign(new Error("Strapi answered 409"), {
          status: 409,
          code: "DELIVERY_CONFLICT"
        });
      }
      Object.assign(
        part,
        resolve.messageId === null
          ? { state: "waiting" }
          : { state: "sent", messageId: resolve.messageId }
      );
    }
    if (!delivery?.parts.some(({ state }) => state !== "waiting")) {
      if (!parts) return answer({ state: "none" });
      delivery = {
        id: `delivery-${orderId}`,
        parts: parts.map((part) => ({ ...part, state: "waiting" }))
      };
      deliveries.set(orderId, delivery);
    }
    const unknown = delivery.parts.findIndex(
      ({ state }) => state === "sending"
    );
    if (unknown >= 0 && delivery.owner !== owner) {
      return answer({ state: "uncertain", part: unknown + 1 });
    }
    return answer(handOut(delivery, owner) ?? finish(orderId, delivery));
  };

  cms.record = async (orderId, { owner, part, outcome, messageId, more }) => {
    const delivery = deliveries.get(orderId);
    if (outcome === "not-sent") {
      const target = delivery?.parts.find(({ state }) => state === "sending");
      if (target) target.state = "waiting";
      if (delivery) delivery.owner = null;
      return { state: "paused" };
    }
    if (outcome === "unknown") {
      delivery.owner = null;
      return { state: "uncertain", part };
    }
    Object.assign(delivery.parts[part - 1], { state: "sent", messageId });
    if (delivery.parts.every(({ state }) => state === "sent")) {
      return finish(orderId, delivery);
    }
    if (more) return handOut(delivery, owner);
    delivery.owner = null;
    return { state: "paused" };
  };

  return cms;
};

/** What Telegram throws when it certainly did not take the message. */
export const refusedByTelegram = (message = "telegram down") =>
  Object.assign(new Error(message), { notSent: true });
