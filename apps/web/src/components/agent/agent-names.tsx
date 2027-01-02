// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext } from "react";
import { useOperator } from "@/hooks/use-operator";
import { agentFacts } from "@/lib/agent-facts";
import { orpc } from "@/lib/api/orpc-client";

const Names = createContext<Readonly<Record<string, string>> | undefined>(
	undefined,
);

/** Gives what it holds the names the person set for their agents; the sidebar and the page each need one. */
export function AgentNames({ children }: { children: ReactNode }) {
	const { via } = useOperator();
	const names = useQuery({
		...orpc.settings.harnesses.getSettings.queryOptions({ input: {} }),
		enabled: via !== null,
	}).data?.names;
	return <Names.Provider value={names}>{children}</Names.Provider>;
}

/** What to call an agent by its id: the person's name for it, else its own, else the id. */
export function useAgentName(): (id: string) => string {
	const names = useContext(Names);
	return useCallback(
		(id) => names?.[id] ?? agentFacts(id)?.label ?? id,
		[names],
	);
}
