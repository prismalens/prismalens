-- An instance's own program, folder, launch arguments and variables; NULL is not set.
ALTER TABLE "agent_instances" ADD COLUMN "command" TEXT;
ALTER TABLE "agent_instances" ADD COLUMN "configDir" TEXT;
ALTER TABLE "agent_instances" ADD COLUMN "launchArgs" TEXT;
ALTER TABLE "agent_instances" ADD COLUMN "env" TEXT;
