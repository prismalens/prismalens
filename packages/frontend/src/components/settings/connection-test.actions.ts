// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { QueryKey } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";

/** A saved connection's Test button: it writes the connection's status and last error. */
export interface ConnectionTestCtx {
	connectionId: string;
	test: () => Promise<unknown>;
	/** The reads that show the saved status: the run settles only once they re-read. */
	reads: () => readonly QueryKey[];
	facts: Facts;
}

export const connectionTestObject =
	defineObject<ConnectionTestCtx>("connectionTest");

export const connectionTestRun = defineAction({
	id: "connectionTest.run",
	label: "Test",
	icon: RefreshCw,
	placement: "form",
	target: (c) => c.connectionId,
	refreshes: (c) => c.reads(),
	run: (c) => c.test(),
});
