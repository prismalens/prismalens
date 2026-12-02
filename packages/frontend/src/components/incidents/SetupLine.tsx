// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link } from "@tanstack/react-router";
import { useConnections, useHarnesses, useSetupStatus } from "@/lib/api/hooks";
import {
	maskToken,
	useLastDelivery,
	useWebhookToken,
	webhookUrl,
} from "@/lib/api/hooks/use-webhooks-orpc";

/**
 * The four steps between a fresh install and a useful run (study-v3 §3.1,
 * adversarial v2 finding 18). Steps 1 and 2 are two ways to the same thing,
 * so either one being done counts both.
 */
export function useSetupProgress() {
	const { data: setup } = useSetupStatus();
	const deliveryRead = useLastDelivery();
	const alertmanagerRead = useConnections({ templateId: "alertmanager" });
	const prometheusRead = useConnections({ templateId: "prometheus" });
	const delivery = deliveryRead.data;
	const alertmanager = alertmanagerRead.data;
	const prometheus = prometheusRead.data;
	const { data: harnesses } = useHarnesses();
	const delivered = !!delivery;
	const pulling = (alertmanager?.length ?? 0) + (prometheus?.length ?? 0) > 0;
	const alertsIn = delivered || pulling;
	const agent = harnesses?.harnesses.find(
		(h) => h.id === harnesses.selection.harness && h.installed,
	);
	// Done only once the agent answered a check, not merely found (#673 w45).
	const ready = agent?.checked?.outcome === "answers-acp";
	const steps = {
		webhook: delivered,
		pull: pulling,
		agent: ready,
		code: !!setup?.steps.codeLocation,
	};
	return {
		// Every read answered once, a failure included; a retry of a failed read must not
		// unset it, or the inbox and this line remount each other forever.
		loaded:
			!!setup &&
			!!harnesses &&
			deliveryRead.isFetched &&
			alertmanagerRead.isFetched &&
			prometheusRead.isFetched,
		// "No alert source" is a claim, so it needs all three intake reads to have succeeded.
		intakeKnown:
			deliveryRead.isSuccess &&
			alertmanagerRead.isSuccess &&
			prometheusRead.isSuccess,
		steps,
		agent,
		harnesses: harnesses?.harnesses ?? [],
		done: (alertsIn ? 2 : 0) + (steps.agent ? 1 : 0) + (steps.code ? 1 : 0),
		alertsIn,
	};
}

/**
 * Above the columns until all four steps are done (study-v3 §3.1): how many,
 * what the first missing one costs, and the link that does it.
 */
export function SetupLine() {
	const p = useSetupProgress();
	if (!p.loaded || !p.intakeKnown || p.done === 4) return null;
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
