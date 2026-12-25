-- 0010_telemetry_ttft_ms.sql
-- Additive migration for Ticket #58 (ADR-0007 / Issue #56 Decision 16):
-- Record time to first visible word (`ttft_ms`) alongside total reply duration (`latency_ms`)
-- on operational_telemetry rows. Strictly additive and idempotent.

ALTER TABLE operational_telemetry
  ADD COLUMN IF NOT EXISTS ttft_ms INTEGER
  CHECK (ttft_ms IS NULL OR ttft_ms >= 0);
