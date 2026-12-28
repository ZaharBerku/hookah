/**
 * The part of the CMS that hands out the parts of an order, kept in memory. The CMS specs run the same storefront
 * code against the real one, so this keeps only what the storefront can see.
 */
const conflict = () =>
  Object.assign(new Error("Strapi answered 409"), {
    status: 409,
    code: "DELIVERY_CONFLICT"
  });

export const createFakeCms = () => {
  const deliveries = new Map();
  let attempts = 0;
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
    const part = delivery.parts[index];
    if (part.state !== "sending") {
      part.attempt = (attempts += 1).toString(16).padStart(24, "0");
    }
    delivery.owner = owner;
    part.state = "sending";
    return {
      state: "next",
      id: delivery.id,
      part: index + 1,
      total: delivery.parts.length,
      attempt: part.attempt,
      text: part.text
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

  const receive = ({ parts }, index, messageId) => {
    const ordered = parts.every(
      (part, other) =>
        other === index ||
        part.messageId === undefined ||
        part.messageId < messageId === other < index
    );
    if (!ordered) throw conflict();
    Object.assign(parts[index], { state: "sent", messageId });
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
      if (part?.state !== "sending" || part.attempt !== resolve.attempt) {
        throw conflict();
      }
      if (resolve.messageId === null) part.state = "waiting";
      else receive(delivery, resolve.part - 1, resolve.messageId);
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
      const { attempt } = delivery.parts[unknown];
      return answer({ state: "uncertain", part: unknown + 1, attempt });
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
      const { attempt } = delivery.parts[part - 1];
      return { state: "uncertain", part, attempt };
    }
    if (delivery.done) return { state: "done", posts: delivery.parts.length };
    receive(delivery, part - 1, messageId);
    if (delivery.parts.every(({ state }) => state === "sent")) {
      return finish(orderId, delivery);
    }
    if (more) return handOut(delivery, owner);
    delivery.owner = null;
    const next = delivery.parts[part];
    if (next?.state === "sending") next.state = "waiting";
    return { state: "paused" };
  };

  return cms;
};

/** What Telegram throws when it certainly did not take the message. */
export const refusedByTelegram = (message = "telegram down") =>
  Object.assign(new Error(message), { notSent: true });
