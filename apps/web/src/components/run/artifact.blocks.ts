// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** A page the agent published: Copy takes its HTML source. */
export interface ArtifactSourceData {
	html: string;
}

export const artifactSourceBlock = define.block<ArtifactSourceData>({
	id: "artifact.source",
	label: "Page source",
	copyLabel: "Copy source",
	fold: "read",
	text: (d) => d.html,
	marks: [],
	states: { default: "block-artifact", phone: "block-artifact" },
	data: [
		"src/lib/static-page.ts#staticPage",
		"src/lib/static-page.ts#savedPage",
	],
	words: {},
	why: {
		line: "A page an agent published draws inline in the transcript, and Copy takes its HTML source.",
		issue: 871,
	},
	tests: [
		"src/components/run/ArtifactCard.test.tsx",
		"e2e/journeys/page-save.spec.ts",
	],
});
