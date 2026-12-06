ALTER TABLE "Message" ADD COLUMN "clientMessageId" TEXT;
ALTER TABLE "Message" ADD COLUMN "revision" BIGSERIAL NOT NULL;
CREATE UNIQUE INDEX "Message_senderId_clientMessageId_key" ON "Message"("senderId", "clientMessageId");
CREATE UNIQUE INDEX "Message_revision_key" ON "Message"("revision");
ALTER TABLE "Participant" ADD COLUMN "lastReadMessageId" INTEGER NOT NULL DEFAULT 0;
UPDATE "Participant" p SET "lastReadMessageId" = COALESCE((
  SELECT MAX(m.id) FROM "Message" m WHERE m."conversationId" = p."conversationId" AND m."createdAt" <= p."lastReadAt"
), 0);
