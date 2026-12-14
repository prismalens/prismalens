import type { AgentId } from "@prismalens/agent-host/registry";
import { type AgentFacts, agents } from "@prismalens/providers/agents";

type CliId = Exclude<AgentId, "local">;
type ManagedFacts = NonNullable<AgentFacts["managed"]>;
type AdapterId = NonNullable<ManagedFacts["adapter"]>;
export type ComponentId = CliId | AdapterId;
export type ManagedAgent = ManagedFacts & { cli: CliId };
export type ManagedComponent = Omit<ManagedFacts, "channel"> & {
	channel: ManagedFacts["channel"] | { kind: "adapters" };
};

export const managedComponents = Object.fromEntries(
	agents().flatMap(({ launch, facts }): [string, ManagedComponent][] => {
		const managed = facts.managed;
		if (!managed) return [];
		const entries: [string, ManagedComponent][] = [[launch, managed]];
		if (managed.adapter)
			entries.push([
				managed.adapter,
				{
					channel: { kind: "adapters" },
					entry: `dist/adapters/${managed.adapter}.mjs`,
				},
			]);
		return entries;
	}),
) as Record<ComponentId, ManagedComponent>;
