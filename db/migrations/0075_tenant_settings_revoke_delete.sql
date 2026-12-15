-- ADR-0015: the settings row is never deleted by the app. The owner role
-- still deletes it when provisioning rolls back or the demo seed replaces
-- a Tenant. No other grant changes, and no row is rewritten.
REVOKE DELETE ON TABLE "app"."tenant_settings" FROM "transferpro_app";
