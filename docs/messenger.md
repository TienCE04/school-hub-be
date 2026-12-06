# Private Messenger

Apply `20261206150000_messenger_delivery` and regenerate Prisma Client before deploying. The migration adds a sender-scoped client message key, a monotonic message revision sequence and each participant's last read message ID. Existing last-read timestamps are used to initialize the read IDs. Older clients can still submit URL-only attachments and omit a client message key.

## Send and retry

`POST /api/messages/messages` accepts `conversationId` (or `receiverId`), `content` (up to 10,000 characters), up to five attachments and an optional `clientMessageId` of 8–100 letters, digits, hyphens or underscores. Attachments are `{url, name, mimeType, size}` with HTTPS URLs. Retrying the same client key returns the existing message without publishing it again. Reusing a key for another conversation returns 409. Private conversation creation and message writes are serialized with database locks; a unique constraint enforces the sender/key identity.

Responses and socket events contain `clientMessageId`, string `revision`, epoch-millisecond timestamps, `status` and `isRead`. The transaction commits before notifications. Socket failure cannot fail the send or suppress the separate push attempt. New messages, edits and recalls are restricted to conversation participants; only the author may edit or recall. Recalled messages expose no content or attachments and cannot be edited.

## History and changes

`GET /api/messages/conversations?skip=0&take=100` supports list paging. History uses `GET /api/messages/conversations/:id/messages?beforeId=123&limit=30`, ordered by message ID descending; timestamp paging remains available for older clients.

`GET /api/messages/conversations/:id/changes?afterRevision=0&limit=100` returns `{messages, cursor, hasMore}` in revision order. Continue while `hasMore` is true and persist the cursor atomically with the returned rows. Edits/recalls acquire the conversation write lock before allocating a revision, so changes cannot commit out of order within a conversation. A revision is serialized as a string to retain 64-bit precision.

## Read receipts and typing

`PUT /api/messages/conversations/:id/read` accepts `{throughMessageId}`. The ID must belong to that conversation and the stored read ID can only increase. Omitting the ID marks through the latest message for compatibility. `message_status_updated` carries `conversationId`, `readerId`, `lastReadMessageId`, `readAt` and `status`. Conversation responses also expose `peerReadMessageId`, allowing offline devices to recover seen status.

Authenticated sockets may emit `typing` with `{conversationId,isTyping}`. The server verifies membership and throttles typing updates; recipients get the same event plus `userId`. Clients expire the indicator when no update arrives.

## Android behavior

Room 9 → 10 retains history and drafts and adds a sync-cursor table. New outgoing messages are durably stored with a UUID before HTTP submission. Recoverable failed sends are retried after reconnect/startup, using the same key; manual retry and discard are available. Legacy pending messages become retryable from the UI and are not automatically resent with a new key. No 100-message pruning is applied while paging history.

The conversation shows text and every attached image/video/audio/document, including mixed attachments and captions. Tap images/media to view/play them or documents to open them through the device's URL handler. Long press opens copy, edit or recall actions; failed outgoing messages offer retry/discard. Editing retains input when the request fails. Only visible messages advance the read receipt, and new incoming messages do not pull the user away from older history.

This implementation targets private chat. Group management, calls, reactions and message quoting are not included.
