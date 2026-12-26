// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/config/harness";
import type { HarnessStatus } from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ActionButton } from "@/components/kit/ActionButton";
import { Read } from "@/components/kit/Read";
import { dispatchAction } from "@/components/kit/registry";
import { Confirm } from "@/components/shared/Confirm";
import { MutationError } from "@/components/shared/MutationError";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import { ratingNotice } from "@/lib/agent-rating";
import { useHarnessSettings, useUpdateHarnessSettings } from "@/lib/api/hooks";
import { useAgentProgram } from "@/lib/api/hooks/use-managed-agents";
import { useRead } from "@/lib/api/read";
import { updatesValue } from "./about/update-words";
import { copyName, installText } from "./install-text";
import { useAbout } from "./use-about";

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

/** Why no update shows: checks are off, or the last one failed. */
function UpdateChecks({
	failed,
	retry,
}: {
	failed: boolean;
	retry: () => void;
}) {
	const read = useRead("Update settings", useAbout());
	if (failed)
		return (
			<p role="alert">
				Couldn't check for updates.{" "}
				<Button variant="text" size="sm" onClick={retry}>
					Retry
				</Button>
			</p>
		);
	return (
		<Read
			read={read}
			failed="Couldn't read update settings."
			empty={null}
			loading={null}
		>
			{(about) => {
				const { disabledBy } = about.update;
				if (!disabledBy && updatesValue(about) !== "never") return null;
				return (
					<p>
						{disabledBy
							? `${disabledBy} turns update checks off, so new versions don't show. `
							: "Updates is set to Never check, so new versions don't show. "}
						<Link
							to="/settings"
							search={{ tab: "about" }}
							className="text-accent hover:underline"
						>
							Change it in About
						</Link>
					</p>
				);
			}}
		</Read>
	);
}

function ProgramActions({
	id,
	agent,
	source,
	adapterChoice,
}: Props & { source?: "own" | "managed"; adapterChoice?: boolean }) {
	const { program, updates, apply, rollback, repair, remove, install, job } =
		useAgentProgram(id);
	const ctx = (save: () => Promise<unknown>) => ({
		facts: {},
		program: { agent: id, save },
	});
	const update = useUpdateHarnessSettings(
		"The line under the installed copies",
	);
	const [confirm, setConfirm] = useState<{
		target: Target;
		title: string;
	} | null>(null);
	const copies = program.data;

	const live = job && !job.outcome;
	const busy =
		apply.isPending ||
		rollback.isPending ||
		repair.isPending ||
		remove.isPending ||
		!!live ||
		install.pending;
	const error = update.error ?? apply.error ?? rollback.error ?? repair.error;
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
		const row = updates.data?.rows.find(
			(item) => item.agent === id && item.target === target,
		);
		const next = row?.update;
		// Without the list PrismaLens still checks the swap before it makes it.
		const expected =
			row?.rollback ??
			row?.switchTo ??
			(updates.isError && !updates.data && copy.active && copy.previous
				? { active: copy.active, previous: copy.previous }
				: null);
		const failed =
			!!next &&
			job?.outcome?.result === "failed" &&
			(job.target ?? "cli") === target &&
			job.version === next.version;
		const nextName = next && copyName(agent.label, { target, ...next });
		const name = cli ? agent.label : `${agent.label} adapter`;
		const installed = !!copy.active || copy.sizeOnDisk > 0;
		const useOwn = cli ? managed || !!live : !ownAdapter;
		return (
			<fieldset
				key={target}
				aria-label={name}
				className="flex flex-wrap items-center gap-2"
			>
				{nextName && !live && (
					<p role={failed ? "alert" : "status"} className="w-full">
						{failed
							? `Couldn't update to ${nextName}: ${job.outcome?.reason} Nothing was changed.`
							: `${nextName} is available.`}
						{next.note &&
							` It has limited support in PrismaLens: ${next.note.trim().replace(/\.$/, "")}.`}
					</p>
				)}
				{row?.needsApp && (
					<p className="w-full">
						{copyName(agent.label, { target, version: row.needsApp })} needs a
						newer PrismaLens. Update PrismaLens first.
					</p>
				)}
				{!cli && <span>Adapter</span>}
				{next && (
					<ActionButton
						action="app.agentProgram"
						size="sm"
						disabled={busy}
						aria-label={`${failed ? "Retry" : "Update"} ${nextName}`}
						ctx={ctx(() =>
							apply.mutateAsync({
								...input,
								version: next.version,
								pair: next.pair,
							}),
						)}
					>
						{failed ? "Retry" : "Update"}
					</ActionButton>
				)}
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
						{/* After a rollback the copy it left is the newer one. */}
						{row?.switchTo ? "Switch" : "Roll back"} to {expected.previous}
						{expected.pair &&
							(expected.pair.previous
								? ` with ${cli ? "adapter" : agent.label} ${expected.pair.previous}`
								: " with the built-in adapter")}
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
			{(copies.cli.active || copies.adapter?.active) && (
				<UpdateChecks
					failed={updates.isError}
					retry={() => void updates.refetch()}
				/>
			)}
			{live ? (
				<div role="status">
					{installText(job)}{" "}
					<Button
						size="sm"
						variant="text"
						disabled={install.pending || job.phase === "cancelling"}
						onClick={install.cancel}
					>
						Cancel
					</Button>
					<MutationError error={install.cancelError} />
				</div>
			) : (
				!copies.cli.active && (
					<>
						{job?.outcome?.result === "failed" && (
							<p role="alert">
								Couldn't install {agent.label} {job.version}:{" "}
								{job.outcome.reason} Nothing was changed.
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
									{job?.outcome?.result === "failed"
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
				<Confirm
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
