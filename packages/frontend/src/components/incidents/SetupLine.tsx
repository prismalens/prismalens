// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link } from "@tanstack/react-router";
import { Read } from "@/components/kit/Read";
import { useConnections, useHarnesses, useSetupStatus } from "@/lib/api/hooks";
import { useLastDelivery } from "@/lib/api/hooks/use-webhooks-orpc";
import { all, type DataOf, useRead } from "@/lib/api/read";

function useSetupReads() {
	const reads = {
		setup: useRead("setup", useSetupStatus()),
		harnesses: useRead("harnesses", useHarnesses()),
		lastDelivery: useRead("lastDelivery", useLastDelivery()),
		alertmanager: useRead(
			"alertmanager",
			useConnections({ templateId: "alertmanager" }),
		),
		prometheus: useRead(
			"prometheus",
			useConnections({ templateId: "prometheus" }),
		),
	};
	// "No alert source" is the claim, so it needs all three intake reads fresh.
	const read = all(
		reads,
		(d) =>
			!d.lastDelivery &&
			d.alertmanager.length === 0 &&
			d.prometheus.length === 0,
	);
	return { reads, read };
}

type SetupData = DataOf<ReturnType<typeof useSetupReads>["read"]>;

/**
 * The four steps between a fresh install and a useful run (study-v3 §3.1,
 * adversarial v2 finding 18). Steps 1 and 2 are two ways to the same thing,
 * so either one being done counts both.
 */
function progress(d: Partial<SetupData>) {
	const delivered = !!d.lastDelivery;
	const pulling =
		(d.alertmanager?.length ?? 0) + (d.prometheus?.length ?? 0) > 0;
	const alertsIn = delivered || pulling;
	const harnesses = d.harnesses;
	const agent = harnesses?.harnesses.find(
		(h) => h.id === harnesses.selection.harness && h.installed,
	);
	// Done only once the agent answered a check, not merely found (#673 w45).
	const ready = agent?.checked?.outcome === "answers-acp";
	const steps = {
		webhook: delivered,
		pull: pulling,
		agent: ready,
		code: !!d.setup?.steps.codeLocation,
	};
	return {
		steps,
		agent,
		harnesses: harnesses?.harnesses ?? [],
		done: (alertsIn ? 2 : 0) + (steps.agent ? 1 : 0) + (steps.code ? 1 : 0),
		alertsIn,
	};
}

export function useSetupProgress() {
	const { reads, read } = useSetupReads();
	// Each answered read counts on its own, so a failed intake read still lets the agent step show.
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

/**
 * Above the columns until all four steps are done (study-v3 §3.1): how many,
 * what the first missing one costs, and the link that does it.
 */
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
	if (p.done === 4) return null;
	const left =
		(p.steps.agent ? 0 : 1) + (p.alertsIn ? 0 : 1) + (p.steps.code ? 0 : 1);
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
		: !p.alertsIn
			? [
					"no alert source.",
					<Link key="s" to="/settings" search={{ tab: "alert-intake" }}>
						Add a source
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
