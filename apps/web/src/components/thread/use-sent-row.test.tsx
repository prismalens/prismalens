// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import type { PendingMessage } from "@/lib/thread-events";
import { type SentRow, useSentRow } from "./use-sent-row";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const said = (id: string, messageId?: string): PendingMessage => ({
	id,
	messageId,
	text: id,
	mode: "queue",
	at: "2026-08-22T00:00:00Z",
});

async function watch() {
	const root = createRoot(document.createElement("div"));
	const seen = { current: null as SentRow | null };
	function Probe({ args }: { args: Parameters<typeof useSentRow> }) {
		seen.current = useSentRow(...args);
		return null;
	}
	const given = async (...props: Parameters<typeof useSentRow>) => {
		await act(async () => root.render(<Probe args={props} />));
		return seen.current;
	};
	await given([], false, []);
	return given;
}

it("names the pending row of a send, then the row the record gives it", async () => {
	const given = await watch();
	expect(await given([said("a")], false, [])).toEqual({
		id: "a",
		row: "pending-a",
	});
	const recorded = {
		kind: "operator_message",
		branchId: "main",
		seq: 7,
		messageId: "m",
	} as CanonicalEvent;
	expect(await given([said("a", "m")], true, [recorded])).toEqual({
		id: "a",
		row: "main-7",
	});
});

it("does not take an earlier send as new when a refused one leaves", async () => {
	const given = await watch();
	await given([said("a")], false, []);
	await given([said("a"), said("b")], false, []);
	expect(await given([said("a")], false, [])).toBeNull();
});

it("moves to nothing for a message sent while the agent works", async () => {
	const given = await watch();
	expect(await given([said("a")], true, [])).toBeNull();
});
