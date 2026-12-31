-- 015_model_facts_disk_backed.sql — Postgres
-- Sizes of on-disk lookup tables, and the measured KV cost of Gemma 4 and Qwen (#660).
-- Mirror of db/migrations-sqlite/015_model_facts_disk_backed.sql — keep in lockstep.

ALTER TABLE model_facts ADD COLUMN disk_backed_gb DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (disk_backed_gb >= 0);
ALTER TABLE model_facts ADD COLUMN kv_fixed_gb DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (kv_fixed_gb >= 0);

UPDATE model_facts SET kv_bytes_per_token = 16384, kv_fixed_gb = 0.06 WHERE alias = 'gemma4:e4b-qat';
UPDATE model_facts SET kv_bytes_per_token = 6144, kv_fixed_gb = 0.02 WHERE alias = 'gemma4:e2b-qat';
UPDATE model_facts SET kv_bytes_per_token = 20480, kv_fixed_gb = 0.49 WHERE alias = 'gemma4:26b-a4b';
UPDATE model_facts SET kv_fixed_gb = 0.1 WHERE alias = 'qwen3.5:9b';
UPDATE model_facts SET kv_fixed_gb = 0.12 WHERE alias = 'qwen3.6:35b-a3b-mtp';
