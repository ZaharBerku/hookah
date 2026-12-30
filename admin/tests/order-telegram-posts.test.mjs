import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { ORDER_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { ORDER_POST_UID } = require("../src/order-telegram/content-types.js");
const {
  claimContinuation,
  findPostByThread,
  finishContinuation,
  postsOf,
  recordThread,
  registerOrderPosts,
  releaseContinuation,
} = require("../src/order-telegram/posts.js");

let app;
let strapi;
let f;
let nextMessageId = 1000;

before(async () => {
  app = await startStrapi({ name: "order_telegram_posts" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());

const messageId = () => (nextMessageId += 1);

const newOrder = async () => {
  const coal = await f.catalog.coal();
  return f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
};

const postRows = (channelMessageId) =>
  strapi.db.query(ORDER_POST_UID).findMany({
    where: { channelMessageId },
    populate: { order: true },
  });

const HEADER = "🔄 В обробці";
const textOf = (suffix = "") => `${HEADER}\nКлієнт${suffix}`;

test("a retried continuation can recover from a late forward without trusting the old text", async () => {
  const order = await newOrder();
  const part = 2;
  const title = `🛒 Замовлення № ${order.id} · частина ${part}`;
  const claimedAt = await claimContinuation(strapi, order.id, part, `${title}\nOld total`);
  const claim = await strapi.db.query(ORDER_POST_UID).findOne({ where: { order: { id: order.id }, part } });
  const staleAt = new Date(claimedAt.getTime() - 3 * 60 * 1000);
  await strapi.db.connection("order_posts").where("id", claim.id).update({
    created_at: staleAt,
    updated_at: staleAt,
  });
  assert.equal(await claimContinuation(strapi, order.id, part, `${title}\nNew total`), null);
  const retriedAt = await claimContinuation(strapi, order.id, part, `${title}\nNew total`, {
    retryMissing: { id: claim.id, claimedAt: staleAt },
  });
  assert.ok(retriedAt);

  await releaseContinuation(strapi, order.id, part, staleAt);
  const channelMessageId = messageId();
  assert.equal(await finishContinuation(strapi, order.id, part, channelMessageId, { claimedAt: staleAt }), null);
  assert.deepEqual(await recordThread(strapi, {
    channelMessageId,
    threadMessageId: 76,
    text: `${title}\nOld total`,
  }), { orderId: order.id, recovered: true });
  const [post] = await postsOf(strapi, order.id);
  assert.equal(post.id, claim.id);
  assert.equal(post.channelMessageId, channelMessageId);
  assert.equal(post.text, null);
});

test("registers posts then the thread", async () => {
  const order = await newOrder();
  const channelMessageId = messageId();
  const written = await registerOrderPosts(strapi, order.id, [
    { messageId: channelMessageId, text: textOf() },
  ]);
  assert.equal(written, 1);
  await recordThread(strapi, { channelMessageId, threadMessageId: 77 });

  const rows = await postRows(channelMessageId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].order.id, order.id);
  assert.equal(rows[0].part, 1);
  assert.equal(rows[0].text, textOf());
  assert.equal(rows[0].header, HEADER);
  assert.equal(Number(rows[0].threadMessageId), 77);
  assert.deepEqual(await findPostByThread(strapi, 77), {
    id: rows[0].id,
    orderId: order.id,
    part: 1,
  });
});

test("records the thread then the posts", async () => {
  const order = await newOrder();
  const channelMessageId = messageId();
  await recordThread(strapi, { channelMessageId, threadMessageId: 78 });
  assert.equal(
    await registerOrderPosts(strapi, order.id, [
      { messageId: channelMessageId, text: textOf() },
    ]),
    1
  );

  const rows = await postRows(channelMessageId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].order.id, order.id);
  assert.equal(Number(rows[0].threadMessageId), 78);
  assert.equal(rows[0].part, 1);
  assert.deepEqual(await findPostByThread(strapi, 78), {
    id: rows[0].id,
    orderId: order.id,
    part: 1,
  });
});

test("two concurrent upserts of one post leave one row", async () => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const order = await newOrder();
    const channelMessageId = messageId();
    const threadMessageId = 2000 + attempt;
    await Promise.all([
      registerOrderPosts(strapi, order.id, [
        { messageId: channelMessageId, text: textOf() },
      ]),
      recordThread(strapi, { channelMessageId, threadMessageId }),
    ]);

    const rows = await postRows(channelMessageId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].order.id, order.id);
    assert.equal(Number(rows[0].threadMessageId), threadMessageId);
    const { name, joinColumn } =
      strapi.db.metadata.get(ORDER_POST_UID).attributes.order.joinTable;
    const linked = await strapi.db
      .connection(name)
      .where(joinColumn.name, rows[0].id);
    assert.equal(linked.length, 1);
  }
});

test("a thread of an unknown post has no order", async () => {
  const channelMessageId = messageId();
  await recordThread(strapi, { channelMessageId, threadMessageId: 79 });
  const found = await findPostByThread(strapi, 79);
  assert.equal(found.orderId, null);
  assert.equal(found.part, null);
  assert.equal(await findPostByThread(strapi, 987654), null);
});

test("a multi-part order stores parts in order", async () => {
  const order = await newOrder();
  const first = messageId();
  const second = messageId();
  assert.equal(
    await registerOrderPosts(strapi, order.id, [
      { messageId: first, text: textOf(" 1") },
      { messageId: second, text: "continued" },
    ]),
    2
  );
  await recordThread(strapi, { channelMessageId: first, threadMessageId: 80 });
  await recordThread(strapi, { channelMessageId: second, threadMessageId: 81 });

  const one = await findPostByThread(strapi, 80);
  const two = await findPostByThread(strapi, 81);
  assert.deepEqual([one.orderId, one.part], [order.id, 1]);
  assert.deepEqual([two.orderId, two.part], [order.id, 2]);
  const [firstPost] = await postsOf(strapi, order.id);
  assert.deepEqual(
    { id: firstPost.id, channelMessageId: firstPost.channelMessageId, text: firstPost.text, header: firstPost.header },
    { id: one.id, channelMessageId: first, text: textOf(" 1"), header: HEADER }
  );
});

test("registering the same posts again rewrites them in place", async () => {
  const order = await newOrder();
  const channelMessageId = messageId();
  const posts = [{ messageId: channelMessageId, text: textOf() }];
  await registerOrderPosts(strapi, order.id, posts);
  await recordThread(strapi, { channelMessageId, threadMessageId: 82 });
  await registerOrderPosts(strapi, order.id, posts);

  const rows = await postRows(channelMessageId);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].threadMessageId), 82);
});

test("postedAt is set once", async () => {
  const order = await newOrder();
  assert.equal(await registerOrderPosts(strapi, order.id, []), 0);
  const read = () =>
    strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
  assert.equal((await read()).postedAt, null);

  await registerOrderPosts(strapi, order.id, [
    { messageId: messageId(), text: textOf() },
  ]);
  const postedAt = (await read()).postedAt;
  assert.notEqual(postedAt, null);

  await registerOrderPosts(strapi, order.id, [
    { messageId: messageId(), text: textOf() },
  ]);
  assert.equal(
    new Date((await read()).postedAt).getTime(),
    new Date(postedAt).getTime()
  );
});

test("the database enforces one row per channel post", async () => {
  const { tableName, attributes } = strapi.db.metadata.get(ORDER_POST_UID);
  const { rows } = await strapi.db.connection.raw(
    "select indexdef from pg_indexes where tablename = ?",
    [tableName]
  );
  assert.ok(
    rows.some(
      ({ indexdef }) =>
        /UNIQUE/i.test(indexdef) &&
        indexdef.includes(`(${attributes.channelMessageId.columnName})`)
    ),
    "channelMessageId needs a unique index for the upserts"
  );
});

test("a resent order keeps its earliest post as the first one", async () => {
  const order = await newOrder();
  const first = messageId();
  const resent = messageId();
  await registerOrderPosts(strapi, order.id, [
    { messageId: resent, text: textOf(" resent") },
  ]);
  await registerOrderPosts(strapi, order.id, [
    { messageId: first, text: textOf(" first") },
  ]);
  assert.equal((await postsOf(strapi, order.id))[0].channelMessageId, first);
});

test("posts read through the order relation come back in part order", async () => {
  const order = await newOrder();
  const ids = [messageId(), messageId(), messageId()];
  await registerOrderPosts(
    strapi,
    order.id,
    ids.map((id, index) => ({ messageId: id, text: textOf(` ${index}`) }))
  );
  const stored = await strapi.db.query(ORDER_UID).findOne({
    where: { id: order.id },
    populate: { posts: true },
  });
  assert.deepEqual(
    stored.posts.map((post) => Number(post.channelMessageId)),
    ids
  );
  assert.ok(stored.posts.every((post) => post.publishedAt));
  assert.ok(stored.postedAt);
});

test("a post already linked to another order is not taken over", async () => {
  const owner = await newOrder();
  const other = await newOrder();
  const shared = messageId();
  const own = messageId();
  await registerOrderPosts(strapi, owner.id, [{ messageId: shared, text: textOf(" owner") }]);
  await recordThread(strapi, { channelMessageId: shared, threadMessageId: 83 });

  await assert.rejects(
    registerOrderPosts(strapi, other.id, [
      { messageId: shared, text: "🔄 В обробці (other)\nchanged" },
      { messageId: own, text: textOf(" other") },
    ]),
    { name: "PostConflictError" }
  );

  const [row] = await postRows(shared);
  assert.equal(row.order.id, owner.id);
  assert.equal(row.part, 1);
  assert.equal(row.text, textOf(" owner"));
  assert.equal(row.header, HEADER);
  const { name, joinColumn } = strapi.db.metadata.get(ORDER_POST_UID).attributes.order.joinTable;
  assert.equal((await strapi.db.connection(name).where(joinColumn.name, row.id)).length, 1);
  assert.equal((await findPostByThread(strapi, 83)).orderId, owner.id);
  assert.deepEqual(await postRows(own), []);
  assert.deepEqual(await postsOf(strapi, other.id), []);
  assert.equal(
    (await strapi.db.query(ORDER_UID).findOne({ where: { id: other.id } })).postedAt,
    null
  );
});

test("a repeated registration has to name every post of the copy and no other", async () => {
  const order = await newOrder();
  const [one, two, extra] = [messageId(), messageId(), messageId()];
  const first = { messageId: one, text: textOf() };
  const second = { messageId: two, text: "continued" };
  await registerOrderPosts(strapi, order.id, [first, second]);
  const stored = await postsOf(strapi, order.id);
  for (const posts of [
    [first, { messageId: extra, text: "continued" }], [first], [first, second, { messageId: extra, text: "continued" }],
    [second, first], [{ messageId: extra, text: textOf() }, second],
  ]) {
    await assert.rejects(registerOrderPosts(strapi, order.id, posts), { name: "PostConflictError" });
  }
  await assert.rejects(registerOrderPosts(strapi, order.id, [second], { firstPart: 1 }), { name: "PostConflictError" });
  assert.deepEqual(await postRows(extra), []);
  assert.deepEqual(await postsOf(strapi, order.id), stored);
  assert.equal(await registerOrderPosts(strapi, order.id, [first, second]), 2);
});

test("copies of an older sender and a copy without part 1 can be registered again", async () => {
  const order = await newOrder();
  const copies = [["a", "b"], ["c"], ["d", "e"]].map((texts) => texts.map((text) => ({ messageId: messageId(), text: textOf(` ${text}`) })));
  for (const posts of copies) await registerOrderPosts(strapi, order.id, posts);
  for (const posts of copies) assert.equal(await registerOrderPosts(strapi, order.id, posts), posts.length);

  const other = await newOrder();
  const continued = [{ messageId: messageId(), text: "continued" }];
  await registerOrderPosts(strapi, other.id, continued, { firstPart: 2 });
  assert.equal(await registerOrderPosts(strapi, other.id, continued, { firstPart: 2 }), 1);
});

const forgetDelivery = (...copies) =>
  strapi.db.connection("order_posts").whereIn("channel_message_id", copies.flat().map((post) => post.messageId)).update({ delivery_id: null });
const copyOf = (order, total, { ids, marked = true, note = "" } = {}) =>
  Array.from({ length: total }, (_, index) => ({
    messageId: ids?.[index] ?? messageId(),
    text: `${index ? "" : HEADER}\n${marked ? `    № ${order.id}${total > 1 ? ` (${index + 1}/${total})` : ""}` : "Клієнт"}\n${note}`,
  }));

for (const old of [false, true]) {
  test(`${old ? "old copies without an ID" : "copies"} of different sizes are repeated one by one and never mixed`, async () => {
    const order = await newOrder();
    const copies = [2, 1, 3, 2].map((total) => copyOf(order, total));
    for (const copy of copies) await registerOrderPosts(strapi, order.id, copy);
    const rows = await Promise.all(copies.flat().map(async (post) => (await postRows(post.messageId))[0]));
    const groups = new Set(rows.map((row) => row.deliveryId));
    assert.equal(groups.size, 4);
    assert.ok(!groups.has(null));
    if (old) await forgetDelivery(...copies);
    const [a, single, c, d] = copies;
    for (const mixed of [[a[0], d[1]], [d[0], a[1]], [single[0], a[1]], [c[0], c[1], d[1]], [a[0], c[1], c[2]], [a[0]], [...c, d[1]]]) {
      await assert.rejects(registerOrderPosts(strapi, order.id, mixed), { name: "PostConflictError" });
    }
    for (const copy of copies) assert.equal(await registerOrderPosts(strapi, order.id, copy), copy.length);
  });
}

test("a copy with an ID and an old one without it are never mixed", async () => {
  const order = await newOrder();
  const [old, fresh] = [copyOf(order, 2), copyOf(order, 2)];
  await registerOrderPosts(strapi, order.id, old);
  await forgetDelivery(old);
  await registerOrderPosts(strapi, order.id, fresh);
  for (const mixed of [[old[0], fresh[1]], [fresh[0], old[1]]]) {
    await assert.rejects(registerOrderPosts(strapi, order.id, mixed), { name: "PostConflictError" });
  }
  for (const copy of [old, fresh]) assert.equal(await registerOrderPosts(strapi, order.id, copy), 2);
});

test("old copies that can be split in several ways are not confirmed, the ones around them are", async () => {
  const order = await newOrder();
  const [whole, crossed, twin] = [copyOf(order, 2), copyOf(order, 2, { ids: [9101, 9103] }), copyOf(order, 2, { ids: [9102, 9104] })];
  const later = copyOf(order, 2, { ids: [9105, 9106] });
  for (const copy of [whole, crossed, twin, later]) await registerOrderPosts(strapi, order.id, copy);
  await forgetDelivery(whole, crossed, twin, later);
  for (const copy of [crossed, twin, [crossed[0], twin[1]], [twin[0], crossed[1]]]) {
    await assert.rejects(registerOrderPosts(strapi, order.id, copy), { name: "PostConflictError" });
  }
  for (const copy of [whole, later]) assert.equal(await registerOrderPosts(strapi, order.id, copy), 2);

  const other = await newOrder();
  const [single, pair] = [copyOf(other, 1, { marked: false }), copyOf(other, 2, { marked: false })];
  for (const copy of [single, pair]) await registerOrderPosts(strapi, other.id, copy);
  assert.equal(await registerOrderPosts(strapi, other.id, pair), 2);
  await forgetDelivery(single, pair);
  await assert.rejects(registerOrderPosts(strapi, other.id, [single[0], pair[1]]), { name: "PostConflictError" });
});

const markOf = (order, part = 1, total = 1) => `№ ${order.id}${total > 1 ? ` (${part}/${total})` : ""}`;
const register = (order, posts, firstPart = 1) => registerOrderPosts(strapi, order.id, posts, { firstPart });
const assertRefused = async (order, batches) => {
  const stored = await postsOf(strapi, order.id);
  for (const [posts, firstPart] of batches) {
    await assert.rejects(register(order, posts, firstPart), { name: "PostConflictError" }, JSON.stringify(posts.map(({ messageId: id }) => id)));
  }
  assert.deepEqual(await postsOf(strapi, order.id), stored);
};

test("old posts without marks prove nothing, neither alone nor together", async () => {
  const alone = await newOrder();
  const singles = [copyOf(alone, 1, { marked: false }), copyOf(alone, 1, { marked: false })];
  for (const copy of singles) await register(alone, copy);
  for (const copy of singles) assert.equal(await register(alone, copy), 1);
  await forgetDelivery(...singles);
  await assertRefused(alone, [...singles.map((copy) => [copy]), [singles.flat()]]);

  for (const [first, second] of [[9201, 9202], [9204, 9203]]) {
    const order = await newOrder();
    const [one, two] = [{ messageId: first, text: textOf() }, { messageId: second, text: "continued" }];
    await register(order, [one]);
    await register(order, [two], 2);
    await assert.rejects(register(order, [one, two]), { name: "PostConflictError" });
    await forgetDelivery([one, two]);
    await assertRefused(order, [[[one, two]], [[one]], [[two], 2]]);
  }
});

test("two old posts that each name the whole order are two registrations, not one copy", async () => {
  const order = await newOrder();
  const [one, two] = [messageId(), messageId()].map((id, index) => ({ messageId: id, text: `${index ? "" : HEADER}\n    ${markOf(order)}\nКлієнт` }));
  await register(order, [one]);
  await register(order, [two], 2);
  await forgetDelivery([one, two]);
  await assertRefused(order, [[[one, two]], [[two], 2], [[two]]]);
  assert.equal(await register(order, [one]), 1);
});

/** Marks that do not say which part of which copy a post is, by the size of the copy and the index of the damaged part. */
const BAD_MARKS = {
  "1 of 1": [1, 0, {
    "no number": () => "Клієнт",
    "the number of another order": () => "№ 9999999",
    "more digits": (mark) => `${mark}0`,
    "a broken fraction": (mark) => `${mark} (1/x)`,
    "a fraction of one part": (mark) => `${mark} (1/1)`,
    "a fraction of a longer copy": (mark) => `${mark} (1/2)`,
    "text after the number": (mark) => `${mark} Клієнт`,
    "the number one line lower": (mark) => `\n    ${mark}`,
    "another number and the right one further down": (mark) => `№ 9999999 (1/x)\n    ${mark}`,
  }],
  "1 of 2": [2, 0, {
    "no mark": () => "Клієнт",
    "a number without a fraction": (mark) => mark.replace(" (1/2)", ""),
    "the mark of the other part": (mark) => mark.replace("1/2", "2/2"),
    "the mark of a longer copy": (mark) => mark.replace("1/2", "1/3"),
    "a padded fraction": (mark) => mark.replace("1/2", "01/2"),
    "a broken fraction and the right one further down": (mark) => `${mark.replace("1/2", "1/x")}\n    ${mark}`,
  }],
  "2 of 2": [2, 1, {
    "a number without a fraction": (mark) => mark.replace(" (2/2)", ""),
    "the mark of the other part": (mark) => mark.replace("2/2", "1/2"),
    "the number of another order": (mark) => mark.replace(/\d+/, "9999999"),
    "the mark one line lower": (mark) => `\n    ${mark}`,
  }],
};
for (const [name, [total, index, variants]] of Object.entries(BAD_MARKS)) {
  for (const [damage, change] of Object.entries(variants)) {
    test(`an old post ${name} with ${damage} is not confirmed, the same one with a known delivery is`, async () => {
      const order = await newOrder();
      const posts = copyOf(order, total);
      const damaged = posts[index];
      const mark = markOf(order, index + 1, total);
      assert.ok(damaged.text.includes(mark));
      damaged.text = damaged.text.replace(mark, change(mark));
      await register(order, posts);
      assert.equal(await register(order, posts), total);
      await forgetDelivery(posts);
      await assertRefused(order, [[posts]]);
    });
  }
}

test("a line the buyer typed is never taken for the mark of an old post", async () => {
  const order = await newOrder();
  for (const total of [1, 2]) {
    const copy = copyOf(order, total, { note: `    № 9000000 (2/3)\n    ${markOf(order, 2, 3)}\nКлієнт` });
    await register(order, copy);
    await forgetDelivery(copy);
    assert.equal(await register(order, copy), total);
  }
});

/** Stores old posts one by one, each with the mark of its place, as "part/total" in the order they were sent. */
const storeSequence = async (order, places) => {
  const posts = places.map((place) => {
    const [part, total] = place.split("/").map(Number);
    return { messageId: messageId(), part, text: `${part === 1 ? HEADER : ""}\n    ${total ? markOf(order, part, total) : "Клієнт"}` };
  });
  for (const { part, ...post } of posts) await register(order, [post], part);
  await forgetDelivery(posts);
  return posts.map(({ messageId: id, text }) => ({ messageId: id, text }));
};
for (const [name, places, confirmed, refused] of [
  ["a part more", ["1/2", "2/2", "2/2"], [], [[0, 1], [0, 2]]],
  ["a first part more", ["1/2", "1/2", "2/2"], [], [[0, 2], [1, 2]]],
  ["a last part missing", ["1/2", "2/2", "1/2"], [], [[0, 1], [2]]],
  ["a first part missing", ["2/2", "1/2", "2/2"], [], [[1, 2], [1, 0], [0]]],
  ["a middle part missing", ["1/3", "2/3", "1/3", "3/3"], [], [[0, 1, 3]]],
  ["parts before their first one", ["2/2", "1/2"], [], [[1, 0], [0, 1]]],
  ["a part without a mark", ["1/2", "2/2", "1/0"], [], [[0, 1], [2]]],
  ["a whole order next to a part without a mark", ["1/1", "2/0"], [[0]], [[0, 1]]],
  ["an unfinished copy of another size", ["1/3", "1/2", "2/3", "2/2"], [[1, 3]], [[0, 2], [0, 3], [1, 2]]],
  ["two sizes that went out together", ["1/2", "1/3", "2/2", "2/3", "1/1", "3/3"], [[0, 2], [1, 3, 5], [4]], [[0, 3], [1, 2, 5], [0]]],
  ["two copies of one size in turn", ["1/3", "2/3", "1/3", "3/3", "2/3", "3/3"], [[0, 1, 3], [2, 4, 5]], [[0, 1, 5], [2, 4, 3]]],
]) {
  test(`old posts with ${name}: only copies that cannot be divided in another way are confirmed`, async () => {
    const order = await newOrder();
    const posts = await storeSequence(order, places);
    const pick = (indexes) => indexes.map((index) => posts[index]);
    await assertRefused(order, refused.map((indexes) => [pick(indexes)]));
    for (const indexes of confirmed) assert.equal(await register(order, pick(indexes)), indexes.length);
  });
}

test("postsOf returns the earliest post of each part in part order", async () => {
  const order = await newOrder();
  const one = messageId();
  const two = messageId();
  const resentOne = messageId();
  const resentTwo = messageId();
  await registerOrderPosts(strapi, order.id, [
    { messageId: resentOne, text: textOf(" resent") },
    { messageId: resentTwo, text: "resent continued" },
  ]);
  await registerOrderPosts(strapi, order.id, [
    { messageId: one, text: textOf(" first") },
    { messageId: two, text: "continued" },
  ]);
  const rowOf = async (channelMessageId) => (await postRows(channelMessageId))[0];
  await strapi.db
    .query(ORDER_POST_UID)
    .update({ where: { id: (await rowOf(two)).id }, data: { baseText: "base two" } });

  assert.deepEqual(await postsOf(strapi, order.id), [
    {
      id: (await rowOf(one)).id,
      part: 1,
      channelMessageId: one,
      text: textOf(" first"),
      baseText: null,
      header: HEADER,
    },
    {
      id: (await rowOf(two)).id,
      part: 2,
      channelMessageId: two,
      text: "continued",
      baseText: "base two",
      header: null,
    },
  ]);
  assert.deepEqual(await postsOf(strapi, 999999), []);
});
