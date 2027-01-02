-- Readiness counts applied migrations so a deploy cannot take traffic
-- against an old schema. The app role may SELECT that journal and nothing
-- else on schema drizzle. Auth, queue, and platform stay without USAGE.
-- PUBLIC never held a grant here; the revoke is the same wall as schema app.
REVOKE ALL ON SCHEMA "drizzle" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE "drizzle"."__drizzle_migrations" FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "drizzle" TO "transferpro_app";
--> statement-breakpoint
GRANT SELECT ON TABLE "drizzle"."__drizzle_migrations" TO "transferpro_app";
