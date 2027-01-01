-- A thread and a schedule keep the agent's own speed value in place of an on/off Fast.
ALTER TABLE "threads" ADD COLUMN "speed" TEXT;
ALTER TABLE "schedules" ADD COLUMN "speed" TEXT;

UPDATE "threads" SET "speed" = CASE "harness" WHEN 'claude-code' THEN CASE "fast" WHEN 1 THEN 'true' WHEN 0 THEN 'false' END WHEN 'codex' THEN CASE "fast" WHEN 1 THEN 'fast' WHEN 0 THEN 'off' END END
WHERE "fast" IS NOT NULL;
UPDATE "schedules" SET "speed" = CASE "harness" WHEN 'claude-code' THEN CASE "fast" WHEN 1 THEN 'true' WHEN 0 THEN 'false' END WHEN 'codex' THEN CASE "fast" WHEN 1 THEN 'fast' WHEN 0 THEN 'off' END END
WHERE "fast" IS NOT NULL;

-- Each agent's own session in the thread; an entry with no harness is keyed by its harness id.
UPDATE "threads" SET "agentSessions" = (
  SELECT json_group_object(
    s.key,
    json_set(
      json_remove(s.value, '$.fast'),
      '$.speed',
      CASE COALESCE(json_extract(s.value, '$.harness'), s.key) WHEN 'claude-code' THEN CASE json_extract(s.value, '$.fast') WHEN 1 THEN 'true' WHEN 0 THEN 'false' END WHEN 'codex' THEN CASE json_extract(s.value, '$.fast') WHEN 1 THEN 'fast' WHEN 0 THEN 'off' END END
    )
  )
  FROM json_each("threads"."agentSessions") AS s
)
WHERE json_valid("agentSessions") AND "agentSessions" LIKE '%"fast"%';

ALTER TABLE "threads" DROP COLUMN "fast";
ALTER TABLE "schedules" DROP COLUMN "fast";
