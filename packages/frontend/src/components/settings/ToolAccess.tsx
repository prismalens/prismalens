// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Getting into one tool server: signing in, its key, the person's own client, and its network question. */
import type {
	SaveToolServerKeyInput,
	SharedMcpServerView,
	ToolServerCan,
	ToolServerExtras,
} from "@prismalens/contracts";
import { type ReactNode, useId, useState } from "react";
import { Block } from "@/components/kit/Block";
import { Mono } from "@/components/shared/Mono";
import { MutationError } from "@/components/shared/MutationError";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	useSignInToTool,
	useToolServerCalls,
} from "@/lib/api/hooks/use-agent-setup-orpc";
import { formatDate } from "@/lib/format-time";
import { StatePill } from "./source-words";
import { returnAddressBlock } from "./tool-access.blocks";
import {
	cantLine,
	problemLine,
	refusalOf,
	signInLabel,
	stateWord,
	valueFields,
} from "./tool-access-text";

type Way = "key" | "client";

function Field({
	label,
	value,
	onChange,
	secret = false,
	autoFocus,
	testId,
}: {
	label: string;
	value: string;
	onChange: (v: string) => void;
	secret?: boolean;
	autoFocus?: boolean;
	testId: string;
}) {
	const id = useId();
	return (
		<div className="flex w-56 max-w-full flex-col gap-1 max-sm:w-full">
			<label htmlFor={id} className="text-meta text-text-2">
				{label}
			</label>
			<Input
				id={id}
				type={secret ? "password" : "text"}
				autoComplete="off"
				autoCapitalize="off"
				spellCheck={false}
				autoFocus={autoFocus}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				className="h-8"
				data-testid={testId}
			/>
		</div>
	);
}

/** A key as the service hands it out, or each value a copied server already names. */
export function KeyForm({
	server,
	saving,
	onSave,
	onClient,
}: {
	server: SharedMcpServerView;
	saving: boolean;
	onSave: (key: SaveToolServerKeyInput["key"]) => void;
	/** Offered where the service takes the person's own client. */
	onClient?: () => void;
}) {
	const names = valueFields(server);
	const [values, setValues] = useState<Record<string, string>>({});
	const [key, setKey] = useState("");
	const [header, setHeader] = useState<string | null>(null);
	const filled = Object.fromEntries(
		Object.entries(values).filter(([, v]) => v.trim()),
	);
	const ready = names.length
		? server.missingValues.every((n) => filled[n]) &&
			Object.keys(filled).length > 0
		: !!key.trim() && header !== "";
	return (
		<form
			className="flex flex-wrap items-end gap-2 pt-1 pb-2"
			data-testid="tool-key-form"
			onSubmit={(e) => {
				e.preventDefault();
				if (!ready || saving) return;
				onSave(
					names.length
						? { as: "values", values: filled }
						: header
							? { as: "header", name: header.trim(), value: key }
							: { as: "bearer", value: key },
				);
			}}
		>
			{names.map((n, i) => (
				<Field
					key={n}
					label={n}
					secret
					autoFocus={i === 0}
					value={values[n] ?? ""}
					onChange={(v) => setValues({ ...values, [n]: v })}
					testId={`tool-value-${n}`}
				/>
			))}
			{!names.length && (
				<>
					{header !== null && (
						<Field
							label="Header"
							value={header}
							onChange={setHeader}
							testId="tool-key-header"
						/>
					)}
					<Field
						label="Key"
						secret
						autoFocus
						value={key}
						onChange={setKey}
						testId="tool-key"
					/>
				</>
			)}
			<Button
				type="submit"
				variant="primary"
				disabled={!ready || saving}
				data-testid="tool-key-save"
			>
				{saving ? "Saving" : "Save"}
			</Button>
			{!names.length && (
				<Button
					type="button"
					variant="text"
					onClick={() => setHeader(header === null ? "X-API-Key" : null)}
					data-testid="tool-key-header-toggle"
				>
					{header === null ? "Use another header" : "Use the usual header"}
				</Button>
			)}
			{onClient && (
				<Button
					type="button"
					variant="text"
					onClick={onClient}
					data-testid="tool-use-client"
				>
					Use a client ID
				</Button>
			)}
		</form>
	);
}

/** For a service that lets no app register itself: the person makes one there and brings its ID. */
export function ClientForm({
	returnAddress,
	saving,
	onSave,
	onKey,
}: {
	returnAddress: string | null;
	saving: boolean;
	onSave: (client: { id: string; secret?: string }) => void;
	onKey?: () => void;
}) {
	const [id, setId] = useState("");
	const [secret, setSecret] = useState("");
	return (
		<form
			className="flex flex-col gap-2 pt-1 pb-2"
			data-testid="tool-client-form"
			onSubmit={(e) => {
				e.preventDefault();
				if (id.trim() && !saving)
					onSave({ id: id.trim(), ...(secret ? { secret } : {}) });
			}}
		>
			{returnAddress && (
				<div className="flex min-w-0 flex-col gap-1 text-meta text-text-2">
					Create an app at the service with this return address:
					<Block
						spec={returnAddressBlock}
						data={{ address: returnAddress }}
						testId="tool-return-address"
						reveal="always"
					>
						{(copy) => (
							<span className="flex min-w-0 items-center gap-1">
								<Mono className="min-w-0 wrap-anywhere text-text-1">
									{returnAddress}
								</Mono>
								{copy}
							</span>
						)}
					</Block>
				</div>
			)}
			<div className="flex flex-wrap items-end gap-2">
				<Field
					label="Client ID"
					autoFocus
					value={id}
					onChange={setId}
					testId="tool-client-id"
				/>
				<Field
					label="Client secret, if it has one"
					secret
					value={secret}
					onChange={setSecret}
					testId="tool-client-secret"
				/>
				<Button
					type="submit"
					variant="primary"
					disabled={!id.trim() || saving}
					data-testid="tool-client-save"
				>
					{saving ? "Saving" : "Save"}
				</Button>
				{onKey && (
					<Button
						type="button"
						variant="text"
						onClick={onKey}
						data-testid="tool-use-key"
					>
						Use a key
					</Button>
				)}
			</div>
		</form>
	);
}

/** What the person can press for one server, and the form that opens under it. */
export interface Access {
	pending: boolean;
	error: Error | null;
	/** The service didn't confirm the last sign-out. */
	unconfirmed: boolean;
	open: Way | null;
	setOpen: (way: Way | null) => void;
	signIn: (moreAccess?: boolean) => void;
	cancel: () => void;
	signOut: () => void;
	saveKey: (key: SaveToolServerKeyInput["key"]) => void;
	forgetKey: () => void;
	saveClient: (client: { id: string; secret?: string } | null) => void;
	answer: (id: string, allow: boolean) => void;
}

export function useToolAccess(server: SharedMcpServerView): Access {
	const { name } = server;
	const revision = server.live?.revision ?? "";
	const calls = useToolServerCalls();
	const signingIn = useSignInToTool();
	const [open, setOpen] = useState<Way | null>(null);
	const all = [...Object.values(calls), signingIn];
	const shut = { onSuccess: () => setOpen(null) };
	const run = (go: () => void) => {
		for (const call of all) call.reset();
		go();
	};
	return {
		pending: all.some((call) => call.isPending),
		error: refusalOf(all.find((call) => call.error)?.error ?? null),
		unconfirmed: calls.signOut.data?.confirmed === false,
		open,
		setOpen,
		signIn: (moreAccess = false) =>
			run(() => signingIn.mutate({ name, revision, moreAccess })),
		cancel: () => run(() => calls.cancelSignIn.mutate({ name })),
		signOut: () => run(() => calls.signOut.mutate({ name })),
		saveKey: (key) =>
			run(() => calls.saveKey.mutate({ name, revision, key }, shut)),
		forgetKey: () => run(() => calls.forgetKey.mutate({ name })),
		saveClient: (client) =>
			run(() => calls.saveClient.mutate({ name, revision, client }, shut)),
		answer: (id, allow) =>
			run(() => calls.answerNetwork.mutate({ name, revision, id, allow })),
	};
}

/** The one button that moves a server on, for its row and its page. */
export function AccessAction({
	server,
	live,
	can,
	access,
}: {
	server: SharedMcpServerView;
	live: ToolServerExtras;
	can: ToolServerCan | undefined;
	access: Access;
}) {
	if (live.state === "signing-in")
		return (
			<Button
				variant="text"
				size="sm"
				className="relative z-10"
				aria-label={`Cancel signing in to ${server.name}`}
				onClick={access.cancel}
				data-testid="tool-sign-in-cancel"
			>
				Cancel
			</Button>
		);
	if (can?.enterKey && /^(needs-key|key-refused)$/.test(live.state))
		return (
			<Button
				variant="secondary"
				size="sm"
				className="relative z-10"
				aria-label={`Enter a key for ${server.name}`}
				aria-expanded={access.open !== null}
				onClick={() => access.setOpen(access.open ? null : "key")}
				data-testid="tool-enter-key"
			>
				Enter key
			</Button>
		);
	const label = signInLabel(live);
	if (!can?.signIn || (!label && !live.moreAccess)) return null;
	return (
		<Button
			variant={live.state === "not-checked" ? "secondary" : "primary"}
			size="sm"
			className="relative z-10"
			aria-label={
				label ? `${label} to ${server.name}` : `Give ${server.name} more access`
			}
			disabled={access.pending}
			onClick={() => access.signIn(!label)}
			data-testid="tool-sign-in"
		>
			{label ?? "Give access"}
		</Button>
	);
}

/** Under the row: the open form, the network question and what went wrong. */
export function AccessBelow({
	server,
	live,
	can,
	access,
}: {
	server: SharedMcpServerView;
	live: ToolServerExtras;
	can: ToolServerCan | undefined;
	access: Access;
}) {
	const { open, setOpen, pending } = access;
	const parts: ReactNode[] = [];
	if (can?.enterKey && open === "key")
		parts.push(
			<KeyForm
				key="key"
				server={server}
				saving={pending}
				onSave={access.saveKey}
				onClient={
					live.ways.includes("client-id") ? () => setOpen("client") : undefined
				}
			/>,
		);
	if (can?.enterKey && open === "client")
		parts.push(
			<ClientForm
				key="client"
				returnAddress={live.returnAddress}
				saving={pending}
				onSave={access.saveClient}
				onKey={live.ways.includes("key") ? () => setOpen("key") : undefined}
			/>,
		);
	for (const q of live.network)
		parts.push(
			<div
				key={q.id}
				className="flex flex-wrap items-center gap-2 pt-1 pb-2 text-body text-text-1"
				data-testid="tool-network"
			>
				<p className="min-w-0 basis-64 grow wrap-anywhere">
					{server.name} wants to reach{" "}
					<Mono>
						{q.host}:{q.port}
					</Mono>{" "}
					(<Mono>{q.address}</Mono>), inside your network.
				</p>
				{can?.because !== "not-owner" && (
					<span className="flex items-center gap-2">
						<Button
							variant="secondary"
							size="sm"
							disabled={pending}
							onClick={() => access.answer(q.id, false)}
							data-testid="tool-network-refuse"
						>
							Don't allow
						</Button>
						<Button
							variant="primary"
							size="sm"
							disabled={pending}
							onClick={() => access.answer(q.id, true)}
							data-testid="tool-network-allow"
						>
							Allow
						</Button>
					</span>
				)}
			</div>,
		);
	if (access.unconfirmed)
		parts.push(
			<p
				key="unconfirmed"
				role="status"
				className="pb-2 text-meta text-text-2"
				data-testid="tool-unconfirmed"
			>
				Signed out here. {server.name} didn't confirm it.
			</p>,
		);
	if (access.error)
		parts.push(
			<MutationError key="error" error={access.error} className="pb-2" />,
		);
	return parts.length ? (
		<div className="relative z-10 min-w-0">{parts}</div>
	) : null;
}

/** The server's page: how it gets in, and what else that needs. */
export function ToolAccess({
	server,
	live,
	can,
}: {
	server: SharedMcpServerView;
	live: ToolServerExtras;
	can: ToolServerCan | undefined;
}) {
	const access = useToolAccess(server);
	const word = stateWord(live);
	const keyed = /^(needs-key|key-saved|key-refused)$/.test(live.state);
	const signedIn = live.state === "signed-in";
	const cant = cantLine(can);
	const since =
		live.since && (signedIn || live.state === "key-saved")
			? `Since ${formatDate(live.since)}`
			: null;
	const at = live.signsInAt && !keyed && `Signs in at ${live.signsInAt}`;
	const meta = [
		problemLine(live),
		live.state === "signing-in" && "Finish in the other tab.",
		since,
		at,
		!signedIn && live.state !== "key-saved" && cant,
	].filter(Boolean);
	if (live.state === "not-checked" && !live.ways.length) return null;
	return (
		<SettingGroup title="Access" testId="tool-access">
			<Pool>
				<Row
					testId="tool-access-main"
					stackOnPhone
					wholeMeta
					label={
						<span className="flex flex-wrap items-center gap-2">
							{keyed ? "Key" : "Sign-in"}
							{word && <StatePill word={word} testId="tool-access-state" />}
						</span>
					}
					meta={
						meta.length
							? meta.join(" · ")
							: live.state === "not-checked"
								? "Only if the service asks for one"
								: undefined
					}
					trailing={
						<span className="flex flex-wrap items-center gap-2">
							{live.state === "not-checked" &&
								can?.enterKey &&
								live.ways.includes("key") && (
									<Button
										variant="text"
										size="sm"
										aria-expanded={access.open !== null}
										onClick={() => access.setOpen(access.open ? null : "key")}
										data-testid="tool-enter-key"
									>
										Enter key
									</Button>
								)}
							{signedIn && can?.because !== "not-owner" && (
								<Button
									variant="secondary"
									size="sm"
									disabled={access.pending}
									onClick={access.signOut}
									data-testid="tool-sign-out"
								>
									Sign out
								</Button>
							)}
							{live.state === "key-saved" && can?.enterKey && (
								<>
									<Button
										variant="text"
										size="sm"
										disabled={access.pending}
										onClick={access.forgetKey}
										data-testid="tool-key-forget"
									>
										Forget
									</Button>
									<Button
										variant="secondary"
										size="sm"
										aria-expanded={access.open === "key"}
										onClick={() => access.setOpen(access.open ? null : "key")}
										data-testid="tool-key-replace"
									>
										Replace
									</Button>
								</>
							)}
							{!(signedIn && live.moreAccess) && (
								<AccessAction
									server={server}
									live={live}
									can={can}
									access={access}
								/>
							)}
						</span>
					}
					below={
						<AccessBelow
							server={server}
							live={live}
							can={can}
							access={access}
						/>
					}
				/>
				{live.moreAccess && (
					<Row
						testId="tool-more-access"
						stackOnPhone
						wholeMeta
						label={
							<StatePill word={{ text: "Needs more access", tone: "warn" }} />
						}
						meta={[
							live.moreAccess.tools.length &&
								`Refused: ${live.moreAccess.tools.join(", ")}`,
							live.moreAccess.access.length &&
								`Asks for: ${live.moreAccess.access.join(", ")}`,
						]
							.filter(Boolean)
							.join(" · ")}
						trailing={
							<AccessAction
								server={server}
								live={live}
								can={can}
								access={access}
							/>
						}
					/>
				)}
				{live.client && (
					<Row
						testId="tool-client"
						label="Client ID"
						meta={<Mono>{live.client.id}</Mono>}
						trailing={
							can?.enterKey && (
								<Button
									variant="secondary"
									size="sm"
									disabled={access.pending}
									onClick={() => access.saveClient(null)}
									data-testid="tool-client-forget"
								>
									Forget
								</Button>
							)
						}
					/>
				)}
			</Pool>
		</SettingGroup>
	);
}
