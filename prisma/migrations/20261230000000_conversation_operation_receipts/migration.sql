-- CreateEnum
CREATE TYPE "ConversationOperationKind" AS ENUM ('create', 'rename', 'delete');

-- CreateTable
CREATE TABLE "ConversationOperationReceipt" (
    "userId" UUID NOT NULL,
    "operationId" UUID NOT NULL,
    "kind" "ConversationOperationKind" NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "conversationId" UUID NOT NULL,
    "appliedRevision" INTEGER,

    CONSTRAINT "ConversationOperationReceipt_pkey" PRIMARY KEY ("userId","operationId"),
    CONSTRAINT "ConversationOperationReceipt_revision" CHECK (
        CASE "kind"
            WHEN 'create' THEN "appliedRevision" IS NOT NULL AND "appliedRevision" = 0
            WHEN 'rename' THEN "appliedRevision" IS NOT NULL AND "appliedRevision" > 0
            WHEN 'delete' THEN "appliedRevision" IS NULL
        END
    )
);

-- AddForeignKey
ALTER TABLE "ConversationOperationReceipt" ADD CONSTRAINT "ConversationOperationReceipt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
