// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ComponentProps, useMemo } from "react";
import { Loading } from "@/components/shared/State";
import { useLiveThread } from "@/components/thread/live-thread";
import type { EvidenceFiles } from "@/components/thread/panel/FilesPane";
import type { FileAt } from "@/lib/evidence-files";
import { lazyPart } from "@/lib/lazy";
import { touchedFiles } from "@/lib/run-panel";
import { useFullFor } from "../use-transcript-jumps";

// The panes that show the thread's events as they arrive, so the page itself need not read them.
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

export function LiveSubagent(
	props: Omit<ComponentProps<typeof SubagentPane>, "events" | "fullFor">,
) {
	const { run } = useLiveThread();
	const fullFor = useFullFor(run.window);
	return <SubagentPane {...props} events={run.events} fullFor={fullFor} />;
}

export function LiveFiles({
	files,
	back,
}: {
	files: Omit<EvidenceFiles, "touched">;
	back: FileAt | null;
}) {
	const { steps } = useLiveThread().run;
	const live = useMemo(
		() => ({ ...files, touched: touchedFiles(steps, files.workspace, []) }),
		[files, steps],
	);
	return <FilesPane files={live} back={back} />;
}
