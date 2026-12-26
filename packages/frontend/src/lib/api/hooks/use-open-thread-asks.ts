// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CanonicalEvent,
	type PendingAsk,
	pendingAsks,
} from "@prismalens/contracts";
import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useEffect, useMemo } from "react";
import { orpc } from "../orpc-client";
import { useAnsweredHere } from "./use-investigations-orpc";
import { useThreadAskState } from "./use-threads-orpc";

export function useOpenThreadAsks(
	id: string | null,
	events: readonly CanonicalEvent[],
	projected?: readonly PendingAsk[] | null,
	delta?: readonly CanonicalEvent[],
) {
	const answeredHere = useAnsweredHere();
	const { asks } = useThreadAskState(!!id);
	const listed = id ? asks.get(id) : undefined;
	const openAsks = useMemo(() => {
		if (!id) return [];
		const all = projected ?? pendingAsks(id, events);
		const mine = new Set(answeredHere.map((a) => a.askId));
		const pending = all.filter((a) => !mine.has(a.askId));
		if (!listed?.length) return pending;
		const known = new Set(all.map((a) => a.askId));
		// Once the transcript has seen an ask, its projection owns that ask's lifetime.
		for (const e of delta?.length ? [...events, ...delta] : events) {
			if (e.kind === "ask_opened") known.add(e.ask.askId);
			if (
				e.kind === "permission_ask" ||
				e.kind === "ask_closed" ||
				e.kind === "permission_answer"
			)
				known.add(e.askId);
		}
		const early = listed.flatMap(({ ask, ended }) =>
			ended || known.has(ask.askId) || mine.has(ask.askId) ? [] : [ask],
		);
		return [...pending, ...early];
	}, [id, projected, events, delta, answeredHere, listed]);
	// The open thread hears of its ask first: the lists and counts read theirs again then, not at their next turn.
	// Read, not required: a page rendered without a provider still draws (tests, previews).
	const queryClient = useContext(QueryClientContext);
	const unlisted = openAsks
		.filter((a) => !listed?.some((l) => l.ask.askId === a.askId))
		.map((a) => a.askId)
		.join();
	useEffect(() => {
		if (unlisted)
			void queryClient?.invalidateQueries({ queryKey: orpc.threads.key() });
	}, [unlisted, queryClient]);
	return { openAsks, answeredHere };
}
