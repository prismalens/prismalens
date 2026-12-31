// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createContext,
	type ReactNode,
	useContext,
	useLayoutEffect,
	useMemo,
	useRef,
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

/** The box holding the own answer to the card's question, a message draft set aside. */
export interface OwnAnswer {
	/** Another question, or words changed from the card: the box then reads them again. */
	key: string;
	words: () => string;
	onWords: (words: string) => void;
	/** The card's own Next or Send. */
	onSend: () => void;
}

interface DockLeadState {
	lead: DockLead;
	setOwn?: (own: OwnAnswer | null) => void;
	setAskWaiting: (waiting: boolean) => void;
	/** Declines an ask with the words in the box; null when the box holds none it can take. */
	declineWithWords?: ((askId: string) => void) | null;
}

const DockLeadContext = createContext<DockLeadState | null>(null);

export function DockLeadProvider({
	lead,
	setAskWaiting,
	setOwn,
	declineWithWords,
	children,
}: DockLeadState & { children: ReactNode }) {
	const latest = useRef(declineWithWords);
	latest.current = declineWithWords;
	const words = !!declineWithWords;
	const value = useMemo(
		() => ({
			lead,
			setAskWaiting,
			setOwn,
			declineWithWords: words
				? (askId: string) => latest.current?.(askId)
				: null,
		}),
		[lead, setAskWaiting, setOwn, words],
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

/** Set while the box holds words a Decline takes with it. */
export function useDeclineWithWords(): ((askId: string) => void) | null {
	return useContext(DockLeadContext)?.declineWithWords ?? null;
}

/** The card on screen offers the box its question's own answer, or none. */
export function useOwnAnswer(own: OwnAnswer | null): void {
	const setOwn = useContext(DockLeadContext)?.setOwn;
	const now = useRef(own);
	if (own) now.current = own;
	const key = own?.key;
	useLayoutEffect(() => {
		if (!key || !setOwn) return;
		setOwn({
			key,
			words: () => now.current?.words() ?? "",
			onWords: (w) => now.current?.onWords(w),
			onSend: () => now.current?.onSend(),
		});
		return () => setOwn(null);
	}, [key, setOwn]);
}

/** An ask card that takes an answer marks the dock as waiting while it is shown. */
export function useAskWaiting(waiting: boolean): void {
	const setAskWaiting = useContext(DockLeadContext)?.setAskWaiting;
	useLayoutEffect(() => {
		if (!waiting || !setAskWaiting) return;
		setAskWaiting(true);
		return () => setAskWaiting(false);
	}, [waiting, setAskWaiting]);
}
