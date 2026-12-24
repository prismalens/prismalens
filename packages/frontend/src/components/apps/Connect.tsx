// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What to add in an app PrismaLens can't set up itself, then the wait for its request. */
import {
	type ToolClient,
	type ToolClientKind,
	ToolClientKindSchema,
	type ToolClientList,
} from "@prismalens/contracts";
import { type ReactNode, useEffect, useState } from "react";
import { Block } from "@/components/kit/Block";
import { Read } from "@/components/kit/Read";
import { Mono } from "@/components/shared/Mono";
import { Ring } from "@/components/shared/Ring";
import { Segmented } from "@/components/shared/Segmented";
import { Loading, Problem } from "@/components/shared/State";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useToolClientSetup } from "@/lib/api/hooks/use-tool-clients-orpc";
import { useRead } from "@/lib/api/read";
import { appSetupBlock } from "./app-setup.blocks";
import { kindLabel } from "./app-text";

/** With no request by then, the person is told what to try. */
const LATE_AFTER_MS = 60_000;
const PORT_HELD =
	"Another program is using the address apps connect to. Close it, then restart PrismaLens.";
const WHERE = [
	{ value: "local", label: "This computer" },
	{ value: "https", label: "Another" },
] as const;
type Where = (typeof WHERE)[number]["value"];

export interface SetupText {
	url: string;
	add: string | null;
	signIn: string | null;
}

/** The lines to run, or the address for an app that has no command. */
export function SetupLines({
	setup,
	kind,
	again,
	late,
}: {
	setup: SetupText;
	kind: ToolClientKind;
	/** It has the address already, so it only signs in. */
	again: boolean;
	late: boolean;
}) {
	const text = again
		? (setup.signIn ?? setup.url)
		: [setup.add, setup.signIn].filter(Boolean).join("\n") || setup.url;
	const runs = !!setup.signIn;
	return (
		<>
			<p className="text-body text-text-2">
				{runs
					? "Run in a terminal"
					: again
						? "Sign in from the app"
						: "Add this address in the app"}
			</p>
			<Block
				spec={appSetupBlock}
				data={{ text }}
				testId="app-setup"
				reveal="always"
			>
				{(copy) => (
					<span className="flex min-w-0 items-center gap-2 rounded-control bg-surface-3 py-2 pr-2 pl-3">
						<Mono className="min-w-0 flex-1 text-meta whitespace-pre-wrap wrap-anywhere text-text-1">
							{text}
						</Mono>
						{copy}
					</span>
				)}
			</Block>
			<p
				role="status"
				className="flex min-h-6 items-center gap-2 text-body text-text-2"
				data-testid="app-waiting"
			>
				{late ? (
					<>
						<span
							aria-hidden
							className="h-3 w-[3px] shrink-0 rounded-full bg-warn"
						/>
						{runs
							? "Nothing yet. Run the last line again."
							: "Nothing yet. Sign in from the app again."}
					</>
				) : (
					<>
						<Ring />
						{kind === "other"
							? "Waiting for the app"
							: `Waiting for ${kindLabel(kind)}`}
					</>
				)}
			</p>
		</>
	);
}

function ReadSetup({
	kind,
	where,
	again,
}: {
	kind: ToolClientKind;
	where: Where;
	again: boolean;
}) {
	const read = useRead("setup", useToolClientSetup({ kind, address: where }));
	const [late, setLate] = useState(false);
	useEffect(() => {
		const t = window.setTimeout(() => setLate(true), LATE_AFTER_MS);
		return () => window.clearTimeout(t);
	}, []);
	return (
		<Read
			read={read}
			failed="Could not read what to add"
			empty={null}
			loading={<Loading rows={2} />}
		>
			{(setup) => (
				<SetupLines setup={setup} kind={kind} again={again} late={late} />
			)}
		</Read>
	);
}

function WhenOpen({
	addresses,
	where,
	children,
}: {
	addresses: ToolClientList["addresses"];
	where: Where;
	children: ReactNode;
}) {
	const { state } = addresses[where];
	if (state === "open") return children;
	// `PortHeld` says it at the top of the page.
	if (state === "port_taken" && where === "local") return null;
	return (
		<Problem
			text={
				state === "port_taken"
					? PORT_HELD
					: "Apps can't connect to this PrismaLens at this address."
			}
		/>
	);
}

/** Apps still count as connected while their port is held, though none can reach PrismaLens. */
export function PortHeld({
	addresses,
}: {
	addresses: ToolClientList["addresses"];
}) {
	if (addresses.local.state !== "port_taken") return null;
	return <Problem text={PORT_HELD} className="mb-6" />;
}

export function ConnectView({
	kind,
	onKind,
	where,
	onWhere,
	addresses,
	children,
}: {
	kind: ToolClientKind;
	onKind: (kind: ToolClientKind) => void;
	where: Where;
	onWhere: (where: Where) => void;
	addresses: ToolClientList["addresses"];
	children: ReactNode;
}) {
	return (
		<>
			<div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
				<Select value={kind} onValueChange={(v) => onKind(v as ToolClientKind)}>
					<SelectTrigger
						aria-label="App"
						className="-ml-2"
						data-testid="app-kind"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{ToolClientKindSchema.options.map((k) => (
							<SelectItem key={k} value={k}>
								{kindLabel(k)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				{addresses.https.state === "open" && (
					<Segmented
						label="The app runs on"
						value={where}
						options={[...WHERE]}
						onChange={onWhere}
						testId="app-where"
					/>
				)}
			</div>
			<WhenOpen addresses={addresses} where={where}>
				{children}
			</WhenOpen>
		</>
	);
}

/** The whole form for a new app; `again` is an app that was here, which only signs in. */
export function Connect({
	addresses,
	again,
}: {
	addresses: ToolClientList["addresses"];
	again?: Pick<ToolClient, "kind" | "address">;
}) {
	const [kind, setKind] = useState<ToolClientKind>(
		ToolClientKindSchema.options[0],
	);
	const [where, setWhere] = useState<Where>("local");
	if (again)
		return (
			<div
				className="flex flex-col gap-2 pb-2 sm:pl-11"
				data-testid="app-again"
			>
				<WhenOpen addresses={addresses} where={again.address}>
					<ReadSetup kind={again.kind} where={again.address} again />
				</WhenOpen>
			</div>
		);
	return (
		<div className="flex flex-col gap-2 pt-2.5 pb-2" data-testid="app-connect">
			<ConnectView
				kind={kind}
				onKind={setKind}
				where={where}
				onWhere={setWhere}
				addresses={addresses}
			>
				<ReadSetup
					key={`${kind}-${where}`}
					kind={kind}
					where={where}
					again={false}
				/>
			</ConnectView>
		</div>
	);
}
