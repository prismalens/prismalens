// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ComponentProps } from "react";
import { Loading } from "@/components/shared/State";
import { useLiveThread } from "@/components/thread/live-thread";
import { lazyPart } from "@/lib/lazy";
import { useFullFor } from "../use-transcript-jumps";

// The pane that shows the thread's events as they arrive, so the page itself need not read them.
const SubagentPane = lazyPart(
	() => import("../SubagentPane").then((m) => m.SubagentPane),
	<Loading />,
	{ now: true },
);

export function LiveSubagent(
	props: Omit<ComponentProps<typeof SubagentPane>, "events" | "fullFor">,
) {
	const { run } = useLiveThread();
	const fullFor = useFullFor(run.window);
	return <SubagentPane {...props} events={run.events} fullFor={fullFor} />;
}
