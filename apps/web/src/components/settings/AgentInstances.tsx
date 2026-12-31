// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstance, HarnessStatus } from "@prismalens/wire";
import type { HarnessId } from "@prismalens/wire/config/harness";
import { useState } from "react";
import { ActionButton, useActionForm } from "@/components/kit/ActionButton";
import { dispatchAction } from "@/components/kit/registry";
import { Confirm } from "@/components/shared/Confirm";
import { Mono } from "@/components/shared/Mono";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { agentFacts } from "@/lib/agent-facts";
import {
	useCheckHarness,
	useCreateAgentInstance,
	useHarnesses,
	useRemoveAgentInstance,
} from "@/lib/api/hooks";
import { failedCheckLabel } from "@/lib/failure-words";
import type { AgentCtx } from "./agent.actions";
import { StagedCommand } from "./StagedCommand";
import { StatePill, type Word } from "./source-words";

/** An instance's one state word, from its own last check. */
export function instanceState(
	i: Pick<AgentInstance, "readiness" | "checked">,
): Word {
	if (i.readiness?.state === "account-stopped")
		return { text: "Account stopped", tone: "warn" };
	if (i.readiness?.state === "ready") return { text: "Ready", tone: "ok" };
	if (i.readiness?.state === "unchecked")
		return { text: "Not checked yet", tone: "neutral" };
	if (i.readiness?.state === "failed")
		return { text: failedCheckLabel(i.checked), tone: "danger" };
	if (i.readiness?.state === "off") return { text: "Off", tone: "neutral" };
	if (i.readiness?.state === "missing")
		return { text: "Not installed", tone: "warn" };
	if (i.readiness?.state === "incompatible")
		return { text: "Incompatible", tone: "danger" };
	if (i.readiness?.state === "login-unread")
		return { text: "Sign-in not checked", tone: "neutral" };
	if (i.readiness?.state === "sign-in-needed")
		return { text: "Sign-in needed", tone: "warn" };
	const outcome = i.checked?.outcome ?? null;
	if (outcome === "answers-acp") return { text: "Ready", tone: "ok" };
	if (outcome === "sign-in-needed")
		return { text: "Sign-in needed", tone: "warn" };
	if (outcome) return { text: failedCheckLabel(i.checked), tone: "danger" };
	return { text: "Not checked yet", tone: "neutral" };
}

/**
 * Settings → Agent → Instances (#1398): each isolated instance of an agent that has them,
 * with its own home, check, sign-in and sign-out, and Add instance.
 */
export function AgentInstances({ agent }: { agent: HarnessStatus }) {
	const { data } = useHarnesses();
	if (!agentFacts(agent.id)?.instanceHome) return null;
	const instances = (data?.instances ?? []).filter(
		(i) => i.harness === agent.id,
	);
	return (
		<SettingGroup
			title="Instances"
			count={instances.length}
			description={`Each instance signs in to ${agent.label} on its own, in its own folder. Your own login stays as it is.`}
			testId="agent-instances"
		>
			{instances.map((i) => (
				<InstanceRow key={i.id} instance={i} />
			))}
			<AddInstance harness={agent.id as HarnessId} />
		</SettingGroup>
	);
}

const none = () => {};
/** The agent object's context for one instance action; the menu's lines stay off here. */
const instanceCtx = (
	target: string,
	run: Pick<AgentCtx, "checkInstance" | "addInstance" | "removeInstance">,
): AgentCtx => ({
	update: none,
	signOut: none,
	changeAccount: none,
	updateAll: none,
	checkAll: none,
	target,
	...run,
	facts: {},
});

function InstanceRow({ instance: i }: { instance: AgentInstance }) {
	const check = useCheckHarness(undefined, "The line under the login");
	const remove = useRemoveAgentInstance();
	const [confirming, setConfirming] = useState(false);
	const ctx = instanceCtx(i.id, {
		checkInstance: () =>
			check.mutateAsync({ id: i.harness as HarnessId, agentInstance: i.id }),
		removeInstance: () => remove.mutateAsync({ id: i.id }),
	});
	const state = instanceState(i);
	const signedIn =
		i.readiness?.state === "off" || !i.readiness
			? i.checked?.outcome === "answers-acp" && !i.versionRefusal
			: i.readiness.ready;
	return (
		<SettingRow
			label={i.label}
			description={
				<>
					<Mono>{i.home}</Mono>
					{i.endpoint && (
						<span
							className="block"
							data-testid={`agent-instance-endpoint-${i.id}`}
						>
							Requests go to <Mono>{i.endpoint.url}</Mono> ({i.endpoint.name}{" "}
							from your environment)
						</span>
					)}
					{i.note && (
						<span className="block" data-testid={`agent-instance-note-${i.id}`}>
							{i.note}
						</span>
					)}
					{i.versionRefusal && (
						<span
							className="block text-warn"
							data-testid={`agent-instance-version-${i.id}`}
						>
							{i.versionRefusal}
						</span>
					)}
				</>
			}
			wholeDescription={!!i.versionRefusal}
			testId={`agent-instance-${i.id}`}
			below={
				check.error ? (
					<p
						className="text-meta text-danger"
						role="alert"
						data-testid={`agent-instance-check-error-${i.id}`}
					>
						Check failed: {check.error.message}. Try Check again.
					</p>
				) : i.checked?.lastTry ? (
					<p
						className="text-meta text-warn"
						data-testid={`agent-instance-last-try-${i.id}`}
					>
						Last check timed out
						<span className="ml-2 text-text-3">
							{i.checked.lastTry.detail} ·{" "}
							{new Date(i.checked.lastTry.at).toLocaleString()}
						</span>
					</p>
				) : undefined
			}
		>
			<StatePill
				word={check.isPending ? { text: "Checking", tone: "neutral" } : state}
				testId={`agent-instance-state-${i.id}`}
			/>
			{!signedIn && i.signIn && (
				<StagedCommand
					agents={[i.harness]}
					agentInstance={i.id}
					command={i.signIn.command}
					label="Sign in"
					testId={`agent-instance-sign-in-${i.id}`}
				/>
			)}
			{signedIn && i.signOut && (
				<StagedCommand
					agents={[i.harness]}
					agentInstance={i.id}
					command={i.signOut.command}
					label="Sign out"
					testId={`agent-instance-sign-out-${i.id}`}
				/>
			)}
			<ActionButton
				action="agent.checkInstance"
				ctx={ctx}
				variant="secondary"
				size="sm"
				data-testid={`agent-instance-check-${i.id}`}
			>
				{check.isPending ? "Checking" : "Check"}
			</ActionButton>
			<Button
				variant="text"
				size="sm"
				onClick={() => setConfirming(true)}
				data-testid={`agent-instance-remove-${i.id}`}
			>
				Remove
			</Button>
			{confirming && (
				<Confirm
					open
					onOpenChange={(open) => {
						if (!open) setConfirming(false);
					}}
					title={`Remove ${i.label}?`}
					description={
						<>
							Delete its sign-in and history ({i.home.replace(/[\\/]home$/, "")}
							)?
							{i.keychain && (
								<span className="block">
									Its token may also be in your keychain, in an entry whose name
									starts with “{i.keychain}”. PrismaLens leaves that entry;
									remove it there if you want it gone.
								</span>
							)}
						</>
					}
					confirmLabel="Remove"
					onConfirm={async () => {
						const outcome = await dispatchAction("agent.removeInstance", ctx);
						if (outcome?.status === "failed") throw outcome.error;
					}}
					testId={`agent-instance-remove-confirm-${i.id}`}
				/>
			)}
		</SettingRow>
	);
}

function AddInstance({ harness }: { harness: HarnessId }) {
	const create = useCreateAgentInstance();
	const [label, setLabel] = useState("");
	const name = label.trim();
	const form = useActionForm(
		"agent.addInstance",
		instanceCtx(harness, {
			addInstance: () => create.mutateAsync({ harness, label: name }),
		}),
		(o) => {
			if (o.status === "done") setLabel("");
		},
	);
	return (
		<SettingRow
			label="Add instance"
			testId="agent-instance-add"
			below={
				create.error ? (
					<p className="text-meta text-danger" role="alert">
						{create.error.message}
					</p>
				) : undefined
			}
		>
			<form className="flex items-center gap-2" onSubmit={form.onSubmit}>
				<Input
					value={label}
					onChange={(e) => setLabel(e.target.value)}
					placeholder="Name, such as Work"
					aria-label="Instance name"
					disabled={form.pending}
					className="w-48"
					data-testid="agent-instance-label"
				/>
				<Button
					type="submit"
					variant="secondary"
					size="sm"
					disabled={!name || form.pending}
					data-testid="agent-instance-create"
				>
					Add
				</Button>
			</form>
		</SettingRow>
	);
}
