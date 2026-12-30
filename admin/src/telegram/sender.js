"use strict";

const { ANONYMOUS_ADMIN } = require("./texts");

/** Who wrote a message. One sent on behalf of a chat in `ownChatIds` is from an administrator who hides the name. */
const senderOf = (message, ownChatIds) => {
  const senderChat = message.sender_chat?.id;
  const anonymous = senderChat != null && ownChatIds.includes(senderChat);
  return {
    id: anonymous ? null : (message.from?.id ?? null),
    name: anonymous ? ANONYMOUS_ADMIN : (message.from?.first_name ?? null),
    anonymous,
  };
};

module.exports = { senderOf };
