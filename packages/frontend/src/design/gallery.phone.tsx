// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import type { ReactNode } from "react";
import { Mark } from "@/components/kit/Mark";
import { statusWord } from "@/components/kit/Status";
import { ConnectionWordView } from "@/components/shell/ConnectionWord";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import { AskDock } from "@/components/thread/composer/AskDock";
import { connectionWord } from "@/lib/connection-word";
import type { GallerySection } from "./gallery";

const NOW = Date.parse("2026-11-12T15:15:00Z");
const clock = () => "2:02 PM";
const THREAD = "00000000-0000-4000-8000-000000000001";

/** A 390 px frame: the width the phone states hold at (#1101 category 5). */
function Phone({ children }: { children: ReactNode }) {
	return (
		<div className="w-[390px] max-w-full overflow-hidden rounded-[10px] bg-canvas">
			{children}
		</div>
	);
}

function Strip({ children }: { children: ReactNode }) {
	return (
		<div className="flex h-12 items-center gap-1 bg-canvas px-2">
			<span className="flex size-12 items-center justify-center text-meta text-text-3">
				Menu
			</span>
			{children}
			<Mark id="ask" state="approval" word="3 waiting for you">
				<span className="text-meta font-medium text-text-1">3</span>
			</Mark>
			<span className="flex size-12 items-center justify-center text-meta text-text-3">
				New
			</span>
		</div>
	);
}

const WORDS = [
	connectionWord({ connected: true, lostAt: 0 }, NOW, true, clock),
	connectionWord({ connected: false, lostAt: NOW - 12_000 }, NOW, true, clock),
	connectionWord({ connected: false, lostAt: NOW - 600_000 }, NOW, true, clock),
];

const ask = (over: Partial<PendingAsk>): PendingAsk => ({
	askId: `ask-${over.title ?? "q"}`,
	threadId: THREAD,
	kind: "question",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Which environment should I check?",
	openedAt: "2026-11-12T15:10:00.000Z",
	...over,
});

const QUESTION = ask({
	questions: [
		{
			id: "env",
			prompt: "Which environment should I check?",
			multiSelect: false,
			allowOther: true,
			options: [
				{ id: "prod", label: "Production" },
				{ id: "staging", label: "Staging" },
			],
		},
	],
});
const APPROVAL = ask({
	kind: "permission",
	title: "Run kubectl rollout restart deploy/api",
	detail: "kubectl rollout restart deploy/api",
	permission: {
		toolKind: "execute",
		options: [
			{ optionId: "a", name: "Allow", kind: "allow_once" },
			{ optionId: "d", name: "Deny", kind: "reject_once" },
		],
	},
});
const TOOL = ask({ ...APPROVAL, askId: "ask-tool", requiresHost: true });

function Card({ children }: { children: ReactNode }) {
	return (
		<Phone>
			<div className="m-3 rounded-[10px] bg-surface-3 px-3 pt-2.5 pb-2">
				{children}
			</div>
		</Phone>
	);
}

/** The phone's states (#1101 category 5): header word and the ask card. */
export const phoneGallery: GallerySection[] = [
	{
		id: "phone-connection",
		title: "Phone header connection word",
		render: () => (
			<div className="grid grid-cols-[minmax(0,1fr)] gap-3">
				{WORDS.map((w) => (
					<Phone key={w.state}>
						<Strip>
							<ConnectionWordView word={w} />
						</Strip>
						{w.reason && (
							<p className="bg-surface-1 px-4 py-1.5 text-meta text-text-2">
								{w.reason}
							</p>
						)}
					</Phone>
				))}
			</div>
		),
	},
	{
		id: "phone-ask",
		title: "Phone ask card",
		render: () => (
			<div className="grid grid-cols-[minmax(0,1fr)] gap-3">
				<Card>
					<AskDock asks={[QUESTION]} threadId={THREAD} agent="Codex" onHost />
				</Card>
				<Card>
					<AskDock asks={[APPROVAL]} threadId={THREAD} agent="Codex" onHost />
				</Card>
				<Card>
					<AskDock
						asks={[APPROVAL]}
						threadId={THREAD}
						agent="Codex"
						onHost={false}
						hostOnlyRun
					/>
				</Card>
				<Card>
					<AskDock
						asks={[TOOL]}
						threadId={THREAD}
						agent="Codex"
						onHost={false}
					/>
				</Card>
			</div>
		),
	},
];
