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

/** The dock holds an ask; `fold` puts its card away, and is absent once it is. */
export interface AskDockState {
	fold?: () => void;
	/** The card is an answered one keeping its place: words typed in the box take it. */
	held?: boolean;
	/** Decline takes the words typed in the box. */
	takes?: boolean;
	/** The box holds the own answer to the card's question, and a draft waits aside. */
	own?: OwnAnswer;
}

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
	/** Nothing is typed or attached: Ctrl+Enter then belongs to the first waiting message. */
	empty?: boolean;
	setAskWaiting: (waiting: boolean) => void;
	setAskDock?: (dock: AskDockState | null) => void;
	/** Declines an ask with the words in the box; null when the box holds none it can take. */
	declineWithWords?: ((askId: string) => void) | null;
}

const DockLeadContext = createContext<DockLeadState | null>(null);

export function DockLeadProvider({
	lead,
	empty = false,
	setAskWaiting,
	setAskDock,
	declineWithWords,
	children,
}: DockLeadState & { children: ReactNode }) {
	const latest = useRef(declineWithWords);
	latest.current = declineWithWords;
	const words = !!declineWithWords;
	const value = useMemo(
		() => ({
			lead,
			empty,
			setAskWaiting,
			setAskDock,
			declineWithWords: words
				? (askId: string) => latest.current?.(askId)
				: null,
		}),
		[lead, empty, setAskWaiting, setAskDock, words],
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

/** Whether the message box around this is empty; false outside one. */
export const useBoxEmpty = (): boolean =>
	useContext(DockLeadContext)?.empty ?? false;

/** The box gives its room to an ask's card while one is drawn, and folds it on Escape. */
export function useAskDock(
	shown: boolean,
	fold: () => void,
	{
		held = false,
		takes = false,
		own = null,
	}: { held?: boolean; takes?: boolean; own?: OwnAnswer | null } = {},
): void {
	const setAskDock = useContext(DockLeadContext)?.setAskDock;
	const latest = useRef(fold);
	latest.current = fold;
	const ownNow = useRef(own);
	if (own) ownNow.current = own;
	const key = own?.key;
	useLayoutEffect(() => {
		setAskDock?.(
			shown
				? {
						fold: () => latest.current(),
						held,
						takes,
						...(key
							? {
									own: {
										key,
										words: () => ownNow.current?.words() ?? "",
										onWords: (w) => ownNow.current?.onWords(w),
										onSend: () => ownNow.current?.onSend(),
									},
								}
							: {}),
					}
				: {},
		);
		return () => setAskDock?.(null);
	}, [shown, held, takes, key, setAskDock]);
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
