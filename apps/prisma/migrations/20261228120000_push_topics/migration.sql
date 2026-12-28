-- Phone notifications, topic by topic: what each person has turned off, and the bell's
-- notices already sent to a phone.
ALTER TABLE "users" ADD COLUMN "push_muted_topics" VARCHAR(16)[] NOT NULL DEFAULT ARRAY[]::VARCHAR(16)[];

ALTER TABLE "notifications" ADD COLUMN "pushed_at" TIMESTAMPTZ(6);
-- Nobody is told again of what is already in their bell.
UPDATE "notifications" SET "pushed_at" = "created_at";
CREATE INDEX "ix_notifications_to_push" ON "notifications" ("created_at") WHERE "pushed_at" IS NULL;
