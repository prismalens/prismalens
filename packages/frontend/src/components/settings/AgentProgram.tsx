// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/config/harness";
import type { HarnessStatus } from "@prismalens/contracts";
import { useState } from "react";
import { ActionButton } from "@/components/kit/ActionButton";
import { Read } from "@/components/kit/Read";
import { dispatchAction } from "@/components/kit/registry";
import { DestructiveConfirm } from "@/components/shared/DestructiveConfirm";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import { ratingNotice } from "@/lib/agent-rating";
import { useHarnessSettings, useUpdateHarnessSettings } from "@/lib/api/hooks";
import { useAgentProgram } from "@/lib/api/hooks/use-managed-agents";
import { useRead } from "@/lib/api/read";
import { installText } from "./install-text";

type Props = { id: HarnessId; agent: HarnessStatus };
type Target = "cli" | "adapter";
type Copy = NonNullable<
	ReturnType<typeof useAgentProgram>["program"]["data"]
>["cli"];

export function AgentProgram({ id, agent }: Props) {
	const settings = useRead("Agent settings", useHarnessSettings());
	const { binary, adapter, fellBack } = agent.readiness ?? {};
	const notice = ratingNotice(agent);
	return (
		<SettingGroup title="Program" testId="agent-program">
			<div className="flex min-w-0 flex-col gap-2 py-3 text-body text-text-2">
				{(["cli", "adapter"] as const).map((target) => {
					const item = target === "cli" ? binary : adapter;
					if (!item && target === "adapter") return null;
					return (
						<p key={target} className="break-all">
							{target === "adapter" && "Adapter · "}
							{item ? (
								<>
									{item.source === "own" ? "Your install" : "PrismaLens copy"}
									{item.version && ` ${item.version}`}
									{item.path && ` · ${item.path}`}
								</>
							) : (
								"No program found."
							)}
						</p>
					);
				})}
				{fellBack === "managed-missing" && (
					<p>
						{binary
							? "PrismaLens's copy is missing or damaged; running your install."
							: "PrismaLens's copy is missing or damaged."}
					</p>
				)}
				{notice && (
					<p className={notice.broken ? "text-danger" : "text-warn"}>
						{notice.text}
					</p>
				)}
				<Read
					read={settings}
					failed="Couldn't read agent settings."
					empty={null}
					loading={null}
				>
					{(data) =>
						data.canEditRuntime ? (
							<ProgramActions
								id={id}
								agent={agent}
								source={data.agentSource?.[id]}
								adapterChoice={data.ownAdapter?.[id]}
							/>
						) : (
							<p>Change the program on the computer running PrismaLens.</p>
						)
					}
				</Read>
			</div>
		</SettingGroup>
	);
}

function ProgramActions({
	id,
	agent,
	source,
	adapterChoice,
}: Props & { source?: "own" | "managed"; adapterChoice?: boolean }) {
	const { program, rollback, repair, remove, install } = useAgentProgram(id);
	const ctx = (save: () => Promise<unknown>) => ({
		facts: {},
		program: { agent: id, save },
	});
	const update = useUpdateHarnessSettings();
	const [confirm, setConfirm] = useState<{
		target: Target;
		title: string;
	} | null>(null);
	const copies = program.data;

	const live = install.job && !install.job.outcome;
	const busy =
		rollback.isPending ||
		repair.isPending ||
		remove.isPending ||
		!!live ||
		install.pending;
	const error = update.error ?? rollback.error ?? repair.error;
	if (program.isError)
		return (
			<div role="alert">
				Couldn't read installed copies.{" "}
				<Button variant="text" size="sm" onClick={() => void program.refetch()}>
					Retry
				</Button>
			</div>
		);
	if (!copies) return <p role="status">Checking installed copies…</p>;
	const fallback = agent.readiness?.fellBack === "managed-missing";
	const managed =
		source === "managed" ||
		(!source &&
			(fallback ||
				agent.readiness?.binary?.source === "managed" ||
				(!agent.readiness?.binary && !!copies.cli.active)));
	const ownAdapter =
		!!adapterChoice || agent.readiness?.adapter?.source === "own";
	function actions(target: Target, copy: Copy) {
		const cli = target === "cli";
		const input = { agent: id, target };
		const expected =
			copy.active && copy.previous
				? { active: copy.active, previous: copy.previous }
				: null;
		const name = cli ? agent.label : `${agent.label} adapter`;
		const installed = !!copy.active || copy.sizeOnDisk > 0;
		const useOwn = cli ? managed || !!live : !ownAdapter;
		return (
			<fieldset
				key={target}
				aria-label={name}
				className="flex flex-wrap items-center gap-2"
			>
				{!cli && <span>Adapter</span>}
				{(!cli || managed || copy.active || live) && (
					<ActionButton
						action="app.agentProgram"
						variant="secondary"
						size="sm"
						disabled={update.isPending}
						ctx={ctx(() =>
							update.mutateAsync(
								cli
									? { agentSource: { [id]: useOwn ? "own" : "managed" } }
									: { ownAdapter: { [id]: !ownAdapter } },
							),
						)}
					>
						{useOwn ? "Use mine" : "Use PrismaLens's copy"}
					</ActionButton>
				)}
				{expected && (
					<ActionButton
						action="app.agentProgram"
						variant="secondary"
						size="sm"
						disabled={busy}
						ctx={ctx(() => rollback.mutateAsync({ ...input, expected }))}
					>
						Roll back to {copy.previous}
					</ActionButton>
				)}
				{installed && (
					<>
						<ActionButton
							action="app.agentProgram"
							variant="secondary"
							size="sm"
							disabled={busy}
							ctx={ctx(() => repair.mutateAsync(input))}
						>
							{repair.isPending && repair.variables?.target === target
								? "Repairing…"
								: "Repair"}
						</ActionButton>
						<Button
							variant="text"
							size="sm"
							disabled={busy}
							onClick={() =>
								setConfirm({
									target,
									title: `Remove PrismaLens's copy of ${name} (${Math.ceil(copy.sizeOnDisk / 1000000)} MB)?`,
								})
							}
						>
							Remove PrismaLens's copy
						</Button>
					</>
				)}
			</fieldset>
		);
	}
	return (
		<>
			{actions("cli", copies.cli)}
			{copies.adapter && actions("adapter", copies.adapter)}
			{live && install.job ? (
				<div role="status">
					{installText(install.job)}{" "}
					<Button
						size="sm"
						variant="text"
						disabled={install.pending || install.job.phase === "cancelling"}
						onClick={install.cancel}
					>
						Cancel
					</Button>
				</div>
			) : (
				!copies.cli.active && (
					<>
						{install.job?.outcome?.result === "failed" && (
							<p role="alert">
								Couldn't install {agent.label} {install.job.version}:{" "}
								{install.job.outcome.reason} Nothing was changed.
							</p>
						)}
						{install.checkingOffer && (
							<p role="status">Checking available versions…</p>
						)}
						{install.offer && (
							<div>
								<Button
									size="sm"
									variant="secondary"
									disabled={busy}
									onClick={install.start}
								>
									{install.job?.outcome?.result === "failed"
										? "Retry"
										: fallback
											? "Repair"
											: "Install PrismaLens's copy"}
								</Button>
							</div>
						)}
						{install.error && (
							<p role="alert">
								{install.error.message}{" "}
								<Button size="sm" variant="text" onClick={install.checkAgain}>
									Retry
								</Button>
							</p>
						)}
					</>
				)
			)}
			{error && <p role="alert">{error.message}</p>}
			{confirm && (
				<DestructiveConfirm
					open
					onOpenChange={(open) => {
						if (!open) setConfirm(null);
					}}
					title={confirm.title}
					description="Your sign-ins and history stay."
					confirmLabel="Remove"
					onConfirm={async () => {
						const outcome = await dispatchAction(
							"app.agentProgram",
							ctx(() =>
								remove.mutateAsync({ agent: id, target: confirm.target }),
							),
						);
						if (outcome?.status === "failed") throw outcome.error;
						if (outcome?.status !== "done")
							throw new Error("This program is busy. Try again.");
					}}
				/>
			)}
		</>
	);
}
