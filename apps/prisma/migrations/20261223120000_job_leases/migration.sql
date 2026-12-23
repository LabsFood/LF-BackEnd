-- One replica at a time for the scheduled jobs whose work cannot be claimed row by row.
-- A row exists only while a job runs, or until it expires after a crash. Additive only.
CREATE TABLE "job_leases" (
    "name" VARCHAR(64) NOT NULL,
    "holder" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "pk_job_leases" PRIMARY KEY ("name")
);
