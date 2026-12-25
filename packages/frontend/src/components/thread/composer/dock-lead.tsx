// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createContext,
	type ReactNode,
	useContext,
	useLayoutEffect,
	useMemo,
} from "react";

/** The one control in the composer's dock that is primary: the ask's answer, or Send. */
export type DockLead = "ask" | "send";

/** An ask leads while the box is empty; typed text answers it, so then Send leads (#1345). */
export function dockLead(askWaiting: boolean, typed: boolean): DockLead {
	return askWaiting && !typed ? "ask" : "send";
}

export function leadVariant(
	lead: DockLead,
	role: DockLead,
): "primary" | "secondary" {
	return lead === role ? "primary" : "secondary";
}

interface DockLeadState {
	lead: DockLead;
	/** Nothing is typed or attached: Ctrl+Enter then belongs to the first waiting message. */
	empty?: boolean;
	setAskWaiting: (waiting: boolean) => void;
}

const DockLeadContext = createContext<DockLeadState | null>(null);

export function DockLeadProvider({
	lead,
	empty = false,
	setAskWaiting,
	children,
}: DockLeadState & { children: ReactNode }) {
	const value = useMemo(
		() => ({ lead, empty, setAskWaiting }),
		[lead, empty, setAskWaiting],
	);
	return (
		<DockLeadContext.Provider value={value}>
			{children}
		</DockLeadContext.Provider>
	);
}

/** A control's variant: primary when it leads; outside a composer nothing competes, so primary. */
export function useDockVariant(role: DockLead): "primary" | "secondary" {
	const state = useContext(DockLeadContext);
	return state ? leadVariant(state.lead, role) : "primary";
}

/** Whether the message box around this is empty; false outside one. */
export const useBoxEmpty = (): boolean =>
	useContext(DockLeadContext)?.empty ?? false;

/** An ask card that takes an answer marks the dock as waiting while it is shown. */
export function useAskWaiting(waiting: boolean): void {
	const setAskWaiting = useContext(DockLeadContext)?.setAskWaiting;
	useLayoutEffect(() => {
		if (!waiting || !setAskWaiting) return;
		setAskWaiting(true);
		return () => setAskWaiting(false);
	}, [waiting, setAskWaiting]);
}
