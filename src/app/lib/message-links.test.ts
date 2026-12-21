/** Links to a message, and to one of its files. Run with `pnpm test:ui`. */
import assert from "node:assert/strict";
import test from "node:test";
import { parseInline, plainText } from "./markdown.ts";
import { MESSAGE_LINK, messageLink, parseMessageLink } from "./message-links.ts";

const chat = { communityId: null, chatId: "0a1b2c", messageId: "7f7b2c1e-1111-4222-8333-444455556666", sentAt: 1766316279120, fileId: null };
const channel = { communityId: "k__9xQ-a_", chatId: "Zm_9-_b", messageId: "__aB-9_", sentAt: 1766316279120, fileId: "ab12" };

test("a link comes back as the message it was made for", () => {
  assert.equal(messageLink(chat), "selfchat://message/0a1b2c/7f7b2c1e-1111-4222-8333-444455556666?at=1766316279120");
  assert.deepEqual(parseMessageLink(messageLink(chat)), chat);
  assert.deepEqual(parseMessageLink(` ${messageLink(channel)} `), channel);
});

test("anything else isn't a message link", () => {
  for (const text of ["selfchat://message/a?at=1", "selfchat://message/a/b", "selfchat://message/a/b/c/d?at=1", "selfchat://message/a/../b?at=1", "selfchat://community/abc", "https://example.com/a/b?at=1", `see ${messageLink(chat)}`]) {
    assert.equal(parseMessageLink(text), null, text);
  }
});

test("links in a sentence end where they should, and formatting leaves them alone", () => {
  const link = messageLink(channel);
  assert.deepEqual(`(${link}), and ${messageLink(chat)}.`.match(new RegExp(MESSAGE_LINK, "g")), [link, messageLink(chat)]);
  assert.deepEqual(parseInline(`see ${link} now`), [{ type: "text", text: `see ${link} now` }]);
});

test("previews and notifications say it in words", () => {
  assert.equal(plainText(`Look: ${messageLink(channel)}!`), "Look: (message link)!");
});
