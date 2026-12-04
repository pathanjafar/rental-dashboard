-- An obligation is now unique per (schedule, period start) instead of per
-- (lease, period start). When a lease's billing cadence changes, the new
-- schedule may bill a period that starts on the same day as a cancelled
-- obligation of the old schedule; the old row is kept as history.
-- DropIndex
DROP INDEX "rent_obligations_lease_id_period_start_key";

-- CreateIndex
CREATE INDEX "rent_obligations_lease_id_period_start_idx" ON "rent_obligations"("lease_id", "period_start");

-- CreateIndex
CREATE UNIQUE INDEX "rent_obligations_schedule_id_period_start_key" ON "rent_obligations"("schedule_id", "period_start");

