-- The VAT rate of a prestation, by period, read by the API every minute: a new rate is a
-- new period here, never a change in the code.
INSERT INTO "platform_settings" ("key", "value")
VALUES ('service_vat_rates', '{"periods":[{"from":"2000-01-01","rateBps":1000}]}'::jsonb)
ON CONFLICT ("key") DO NOTHING;
