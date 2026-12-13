-- The flight-status cycle fetches when this list is not empty.
-- A pickup more than 6 hours in the past cannot match a new arrival,
-- so it must not keep the cycle fetching. Exactly 6 hours past is still
-- due, the same inclusive edge as the match window. The 12-hour lead
-- stays. CREATE OR REPLACE keeps the grants. Security definer and the
-- search path are restated as they were.
CREATE OR REPLACE FUNCTION "app"."tenants_due_flight_landing"(p_now timestamp with time zone)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  select distinct t.tenant_id
  from app.transfers as t
  join app.rides as r
    on r.transfer_id = t.id and r.tenant_id = t.tenant_id
  join app.locations as l
    on l.id = t.start_location_id and l.tenant_id = t.tenant_id
  where r.state in ('unassigned', 'assigned', 'accepted')
    and t.airport_mark
    and t.landing_at is null
    and l.iata is not null
    and t.flight_number ~ '^[A-Za-z]{2,3} ?[0-9]{1,4}$'
    and t.pickup_at <= p_now + interval '12 hours'
    and t.pickup_at >= p_now - interval '6 hours'
    and t.flight_will_not_arrive_handed = false
$$;
