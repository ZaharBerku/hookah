let lastMessageId = 900000;

export const fakeClient = (members = { 501: "administrator", 502: "member" }) => {
  const calls = [];
  const failures = new Map();
  return {
    calls,
    fail: (method, error) => failures.set(method, error),
    async call(method, params) {
      const call = { method, params };
      calls.push(call);
      const failure = failures.get(method);
      if (failure) throw failure;
      if (method === "getChatMember") {
        return { status: members[params.user_id] ?? "left", user: { id: params.user_id } };
      }
      if (method === "sendMessage") {
        call.result = { message_id: (lastMessageId += 1), chat: { id: params.chat_id } };
        return call.result;
      }
      return true;
    },
  };
};
