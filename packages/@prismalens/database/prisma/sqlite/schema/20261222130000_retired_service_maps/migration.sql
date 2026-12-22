-- Retire the service dependency graph, service-to-connection mappings and per-fingerprint alert rows: nothing reads them (#1526).
-- services, service_repositories, incidents, alerts and events stay until the schedule and incident cuts.
DROP TABLE "service_dependencies";
DROP TABLE "service_integrations";
DROP TABLE "alert_source_alerts";
