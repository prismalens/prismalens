// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/wire";
import { type ComponentProps, useMemo } from "react";
import type { RunStep } from "@/components/run/run-steps";
import { Loading } from "@/components/shared/State";
import { useLiveThread } from "@/components/thread/live-thread";
import { type FileAt, stepFile } from "@/lib/evidence-files";
import { lazyPart } from "@/lib/lazy";
import { touchedFiles } from "@/lib/run-panel";
import { useFullFor } from "../use-transcript-jumps";

// The panes that show the thread's events as they arrive, so the page itself need not read them.
const CommandPane = lazyPart(
	() => import("./CommandPane").then((m) => m.CommandPane),
	<Loading />,
	{ now: true },
);
const PagePane = lazyPart(
	() => import("./PagePane").then((m) => m.PagePane),
	<Loading />,
	{ now: true },
);
const FilesPane = lazyPart(
	() => import("@/components/thread/panel/FilesPane").then((m) => m.FilesPane),
	<Loading />,
	{ now: true },
);
const SubagentPane = lazyPart(
	() => import("../SubagentPane").then((m) => m.SubagentPane),
	<Loading />,
	{ now: true },
);

export function LiveCommand(
	props: Omit<ComponentProps<typeof CommandPane>, "events">,
) {
	const { run } = useLiveThread();
	return <CommandPane {...props} events={run.events} />;
}

export function LivePage(
	props: Omit<ComponentProps<typeof PagePane>, "events" | "gen">,
) {
	const { run } = useLiveThread();
	const gen = run.window?.store.gen ?? -1;
	return (
		<PagePane
			{...props}
			events={run.events}
			gen={gen >= 0 ? gen : undefined}
		/>
	);
}

export function LiveSubagent(
	props: Omit<ComponentProps<typeof SubagentPane>, "events" | "fullFor">,
) {
	const { run } = useLiveThread();
	const fullFor = useFullFor(run.window);
	return <SubagentPane {...props} events={run.events} fullFor={fullFor} />;
}

export function LiveFiles({
	runId,
	workspace,
	onOpen,
	back,
}: {
	runId: string;
	workspace: RunWorkspace;
	onOpen: (file: FileAt) => void;
	back: FileAt | null;
}) {
	const { steps } = useLiveThread().run;
	const files = useMemo(
		() => ({
			runId,
			workspace,
			touched: touchedFiles(steps, workspace, []),
			onOpen,
			stepFile: (s: RunStep) => stepFile(s, workspace),
		}),
		[runId, workspace, steps, onOpen],
	);
	return <FilesPane files={files} back={back} />;
}
