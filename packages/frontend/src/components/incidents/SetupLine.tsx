// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link } from "@tanstack/react-router";
import { Read } from "@/components/kit/Read";
import { useHarnesses, useSetupStatus } from "@/lib/api/hooks";
import { all, type DataOf, useRead } from "@/lib/api/read";

function useSetupReads() {
	const reads = {
		setup: useRead("setup", useSetupStatus()),
		harnesses: useRead("harnesses", useHarnesses()),
	};
	return { reads, read: all(reads, (d) => !d.setup.steps.codeLocation) };
}

type SetupData = DataOf<ReturnType<typeof useSetupReads>["read"]>;

function progress(d: Partial<SetupData>) {
	const harnesses = d.harnesses;
	const agent = harnesses?.harnesses.find(
		(h) => h.id === harnesses.selection.harness && h.installed,
	);
	// Done only once the agent answered a check, not merely found (#673 w45).
	const ready = agent?.checked?.outcome === "answers-acp";
	const steps = {
		agent: ready,
		code: !!d.setup?.steps.codeLocation,
	};
	return {
		steps,
		agent,
		done: (steps.agent ? 1 : 0) + (steps.code ? 1 : 0),
	};
}

export function useSetupProgress() {
	const { reads, read } = useSetupReads();
	// Each answered read counts on its own, so a failed setup read still lets the agent step show.
	const p = progress(
		Object.fromEntries(
			Object.entries(reads).flatMap(([name, r]) =>
				r.status === "ready" ? [[name, r.data]] : [],
			),
		) as Partial<SetupData>,
	);
	return {
		read,
		// A failed read stays failed while it retries, so this never flips back and the
		// inbox and this line never remount each other.
		loaded: read.status !== "loading" && read.status !== "disabled",
		/** Known to need an agent: the agents read answered and none is ready. */
		needsAgent: reads.harnesses.status === "ready" && !p.steps.agent,
		...p,
	};
}

export function SetupLine() {
	const { read } = useSetupProgress();
	return (
		<Read
			read={read}
			failed="Setup progress did not load."
			loading={null}
			empty={(d) => <Steps p={progress(d)} />}
		>
			{(d) => <Steps p={progress(d)} />}
		</Read>
	);
}

function Steps({ p }: { p: ReturnType<typeof progress> }) {
	if (p.done === 2) return null;
	const left = 2 - p.done;
	const [why, action] = !p.steps.agent
		? [
				!p.agent
					? "no agent ready."
					: p.agent.checked
						? `${p.agent.label} not ready.`
						: `${p.agent.label} not checked.`,
				<Link key="a" to="/settings" search={{ tab: "agent" }}>
					Set up an agent
				</Link>,
			]
		: [
				"no code linked.",
				<Link key="v" to="/services">
					Link code
				</Link>,
			];
	return (
		<p
			className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 pb-4 text-meta text-text-2 [&_a]:inline-flex [&_a]:min-h-6 [&_a]:items-center [&_a]:text-accent [&_a]:hover:underline"
			data-testid="setup-line"
		>
			<span>
				{left === 1 ? "One setup step left" : `${left} setup steps left`}: {why}
			</span>
			{action}
		</p>
	);
}
