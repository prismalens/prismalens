// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";
import type { HarnessId } from "@prismalens/wire/config/harness";
import { X } from "lucide-react";
import { useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { useAgentChoice } from "@/components/agent/agent-choice";
import { agentReadiness } from "@/components/agent/agent-readiness";
import { CommandChip } from "@/components/kit/command-chip";
import {
	AddAgentDialog,
	loginCommand,
	signsInHere,
	tileState,
	verdictTail,
} from "@/components/settings/AddAgentDialog";
import { SignInButton } from "@/components/settings/SignInButton";
import { useCanStage } from "@/components/settings/StagedCommand";
import { InlineCode } from "@/components/shared/InlineCode";
import { Button } from "@/components/ui/button";
import { useCheckHarness } from "@/lib/api/hooks";

/**
 * Add agent's sign-in step, in place under the composer (#1239 (e)): the install or sign-in
 * command and Check again, so the picked agent becomes usable without leaving the screen.
 */
export function AgentRecovery({
	agentId,
	model,
	onClose,
	onAgentAdded,
}: {
	/** The composer's current agent; none when no agent can run here. */
	agentId: string | undefined;
	model?: string;
	onClose: () => void;
	/** An agent Set up an agent listed: the composer switches to it, with its setup in place. */
	onAgentAdded?: (id: HarnessId) => void;
}) {
	const choice = useAgentChoice();
	const check = useCheckHarness();
	const [adding, setAdding] = useState(false);
	if (choice.isLoading) return null;
	const found = choice.harnesses.find((h) => h.id === agentId);
	// The server runs a PRISMALENS_HARNESS-pinned agent even when Settings has it Off.
	const pinned =
		choice.selection?.pinnedBy === "env" &&
		choice.selection.harness === found?.id;
	// An Off agent has no sign-in to fix: Add agent is where it is turned on.
	const agent = found && (!found.off || pinned) ? found : undefined;
	return (
		<>
			{adding && (
				<AddAgentDialog open onOpenChange={setAdding} onListed={onAgentAdded} />
			)}
			{!agent ? (
				<NoAgentView onSetUp={() => setAdding(true)} onClose={onClose} />
			) : (
				<AgentRecoveryView
					onSetUp={() => setAdding(true)}
					agent={agent}
					ready={
						agentReadiness(
							agent,
							model ?? choice.models[agent.id as HarnessId] ?? "",
						) === "ready"
					}
					checking={check.isPending}
					onCheck={() => check.mutate({ id: agent.id as HarnessId })}
					onClose={onClose}
				/>
			)}
		</>
	);
}

/** No agent the composer could use: Add agent, in place. */
export function NoAgentView({
	onSetUp,
	onClose,
}: {
	onSetUp: () => void;
	onClose: () => void;
}) {
	return (
		<section
			className="grid min-w-0 gap-2.5 rounded-surface bg-surface-1 p-3 text-body"
			aria-label="Set up an agent"
			data-testid="agent-recovery"
			data-state="none"
		>
			<div className="flex items-start gap-2">
				<p className="min-w-0 flex-1 text-text-1" role="status">
					No coding agent can run here yet.
				</p>
				<Button
					variant="text"
					size="sm"
					aria-label="Close setup"
					onClick={onClose}
					data-testid="agent-recovery-close"
				>
					<X />
				</Button>
			</div>
			<p className="text-text-2">
				Install an agent with PrismaLens or use one you already have.
			</p>
			<div>
				<Button
					type="button"
					onClick={onSetUp}
					data-testid="agent-recovery-set-up"
				>
					Set up an agent
				</Button>
			</div>
		</section>
	);
}

/** The ways the agent said it signs in, as a sentence; nothing when it named none. */
const signInMethods = (h: HarnessStatus) =>
	h.checked?.signInMethods?.length
		? `It signs in with ${h.checked.signInMethods.join(", ")}. `
		: "";

export function AgentRecoveryView({
	onSetUp,
	agent,
	ready,
	checking,
	onCheck,
	onClose,
}: {
	onSetUp?: () => void;
	agent: HarnessStatus;
	ready: boolean;
	checking: boolean;
	onCheck: () => void;
	onClose: () => void;
}) {
	const command = loginCommand(agent.loginHint);
	const unchecked = agent.installed && !agent.checked;
	const silent =
		agent.checked?.outcome === "no-answer" ||
		agent.checked?.outcome === "failed-to-start";
	const checkAgain = (
		<Button
			variant="secondary"
			size="sm"
			disabled={checking}
			onClick={onCheck}
			data-testid="agent-recovery-check"
		>
			{checking ? "Checking" : unchecked ? "Check now" : "Check again"}
		</Button>
	);
	return (
		<section
			className="grid min-w-0 gap-2.5 rounded-surface bg-surface-1 p-3 text-body"
			aria-label={`Set up ${agent.label}`}
			data-testid="agent-recovery"
			data-state={ready ? "ready" : agent.installed ? "signIn" : "missing"}
		>
			<div className="flex items-start gap-2">
				<span className="mt-0.5 flex">
					<AgentMark id={agent.id} size="page" />
				</span>
				<p className="min-w-0 flex-1 text-text-1" role="status">
					{ready
						? `${agent.label} is ready. Ask it anything above.`
						: unchecked
							? `${agent.label} has not been checked on this computer yet.`
							: silent
								? `${agent.label} is installed but did not answer.`
								: agent.installed
									? `${agent.label} needs a sign-in before it can run here.`
									: `${agent.label} is not installed on this computer.`}
				</p>
				<Button
					variant="text"
					size="sm"
					aria-label="Close setup"
					onClick={onClose}
					data-testid="agent-recovery-close"
				>
					<X />
				</Button>
			</div>
			{!ready &&
				(!agent.installed ? (
					<>
						<p className="text-text-2">
							Install it here or in a terminal, then check again.
						</p>
						<div className="flex flex-wrap items-center gap-2">
							{onSetUp && <Button onClick={onSetUp}>Add agent</Button>}
							<CommandChip
								command={agent.install}
								className="min-w-0 flex-1"
								testId="agent-recovery-command"
							/>
							{checkAgain}
						</div>
					</>
				) : (
					<>
						<p className="text-text-2" data-testid="agent-recovery-verdict">
							{unchecked
								? "Press Check now. If it asks for a sign-in, run this in a terminal, then check again. "
								: silent
									? `${agent.checked?.detail} `
									: agent.checked?.outcome === "sign-in-needed"
										? signInMethods(agent)
										: `${tileState(agent)}${verdictTail(agent)}. `}
							{command ? (
								unchecked ? (
									""
								) : signsInHere(agent) ? (
									<SignInLine command={agent.signIn?.command ?? ""} />
								) : (
									"Run this in a terminal, then check again."
								)
							) : (
								<span className="[&_code]:bg-transparent! [&_code]:p-0!">
									<InlineCode text={agent.loginHint} />
								</span>
							)}
						</p>
						<div className="flex flex-wrap items-center gap-2">
							{signsInHere(agent) ? (
								<SignInButton agent={agent} />
							) : (
								command && (
									<CommandChip
										command={command}
										className="min-w-0 flex-1"
										testId="agent-recovery-command"
									/>
								)
							)}
							{checkAgain}
						</div>
					</>
				))}
		</section>
	);
}

/** Sign in is a button only where a terminal can stage its command; otherwise it is a command to copy. */
function SignInLine({ command }: { command: string }) {
	return useCanStage(command)
		? "Sign in opens a terminal with its login; press Enter there, then check again."
		: "Run this in a terminal, then check again.";
}
