// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Sharing a server one agent already has (#1180 §3.3): it is approved as shown, and the values
 * the agent keeps for it are typed again, never read.
 */
import type {
	ApproveSharedServerInput,
	SharedMcpDef,
	SharedServerPreview,
	SharedSource,
} from "@prismalens/contracts";
import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { FormDialog } from "@/components/shared/FormDialog";
import { Mono } from "@/components/shared/Mono";
import { Pool, Row } from "@/components/shared/Row";
import { Loading } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useHarnesses } from "@/lib/api/hooks";
import {
	useApproveSharedServer,
	usePreviewSharedServer,
	useRevealSharedServerRow,
	useSharedSet,
} from "@/lib/api/hooks/use-agent-setup-orpc";
import {
	type AgentChoice,
	DOTS,
	freeName,
	installedAgents,
	nameProblem,
	removedLine,
	serverName,
} from "./tool-text";

export const STARTS_IN_FOLDER =
	"Starts in each thread's folder. A script needs its full path.";

// ---------------------------------------------------------------- share form

/** One argument or the URL path: dots until shown, or a value kept secret. */
interface RowDraft {
	shown: string | null;
	secret: string | null;
}
const BLANK: RowDraft = { shown: null, secret: null };
const rowReady = (r: RowDraft) =>
	r.secret === null ? r.shown !== null : !!r.secret;
/** A value name for each secret argument, never one of the source's own env names. */
function argNames(count: number, taken: readonly string[]): string[] {
	const used = new Set(taken);
	const out: string[] = [];
	for (let n = 1; out.length < count; n++)
		if (!used.has(`ARG_${n}`)) out.push(`ARG_${n}`);
	return out;
}

function Recipients({
	agents,
	picked,
	onChange,
}: {
	agents: readonly AgentChoice[];
	picked: readonly string[];
	onChange: (next: string[]) => void;
}) {
	const id = useId();
	return (
		<fieldset
			className="grid grid-cols-2 gap-x-4 gap-y-3"
			data-testid="share-recipients"
		>
			<legend className="mb-2 text-body font-medium text-text-2">Agents</legend>
			{agents.map((a) => (
				<label
					key={a.id}
					htmlFor={`${id}-${a.id}`}
					className="flex items-center gap-2 text-body text-text-1"
				>
					<Checkbox
						className="size-6"
						id={`${id}-${a.id}`}
						checked={picked.includes(a.id)}
						onCheckedChange={(on) =>
							onChange(
								on === true
									? [...picked, a.id]
									: picked.filter((p) => p !== a.id),
							)
						}
						data-testid={`share-recipient-${a.id}`}
					/>
					{a.label}
				</label>
			))}
		</fieldset>
	);
}

function NameField({
	value,
	onChange,
	taken,
	pinned = false,
	hint,
}: {
	value: string;
	onChange: (v: string) => void;
	taken: readonly string[];
	/** Copy again replaces the server under this name, so it is not edited. */
	pinned?: boolean;
	hint?: string;
}) {
	const id = useId();
	const problem = pinned || !value ? null : nameProblem(value, taken);
	return (
		<div className="flex flex-col gap-1 text-body text-text-2">
			<label htmlFor={id}>Name</label>
			<Input
				id={id}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				readOnly={pinned}
				maxLength={40}
				className="h-8"
				data-testid="share-name"
			/>
			{problem && (
				<span className="text-meta text-danger" data-testid="share-name-error">
					{problem}
				</span>
			)}
			{hint && !problem && (
				<span className="text-meta text-text-3" data-testid="share-name-hint">
					{hint}
				</span>
			)}
		</div>
	);
}

function MaskedRow({
	label,
	draft,
	allowSecret,
	onChange,
	testId,
}: {
	label: string;
	draft: RowDraft;
	allowSecret: boolean;
	onChange: (next: RowDraft) => void;
	testId: string;
}) {
	const secret = draft.secret !== null;
	return (
		<Row
			testId={testId}
			label={label}
			meta={
				secret ? undefined : (
					<Mono data-testid={`${testId}-value`}>{draft.shown ?? DOTS}</Mono>
				)
			}
			stackOnPhone
			trailing={
				<span className="flex items-center gap-1">
					{allowSecret && (
						<Button
							variant={secret ? "secondary" : "ghost"}
							size="sm"
							aria-label={`Keep ${label.toLowerCase()} secret`}
							aria-pressed={secret}
							onClick={() =>
								onChange({
									...draft,
									secret: secret ? null : (draft.shown ?? ""),
								})
							}
							data-testid={`${testId}-secret`}
						>
							Secret
						</Button>
					)}
				</span>
			}
			below={
				secret ? (
					<Input
						type="password"
						autoComplete="off"
						value={draft.secret ?? ""}
						onChange={(e) => onChange({ ...draft, secret: e.target.value })}
						placeholder="Secret"
						aria-label={`Secret for ${label.toLowerCase()}`}
						className="h-8"
						data-testid={`${testId}-secret-input`}
					/>
				) : undefined
			}
		/>
	);
}

function ValueRows({
	names,
	values,
	onChange,
}: {
	names: readonly string[];
	values: Record<string, string>;
	onChange: (next: Record<string, string>) => void;
}) {
	if (!names.length) return null;
	return (
		<Pool>
			{names.map((n) => (
				<Row
					key={n}
					testId={`share-value-${n}`}
					label={<Mono>{n}</Mono>}
					meta="Never read from the agent's file."
					stackOnPhone
					trailing={
						<Input
							type="password"
							autoComplete="off"
							value={values[n] ?? ""}
							onChange={(e) => onChange({ ...values, [n]: e.target.value })}
							placeholder="Secret"
							aria-label={`Value for ${n}`}
							className="h-7 w-44"
						/>
					}
				/>
			))}
		</Pool>
	);
}

/** What the dialog's Approve reads from the form showing now. */
export interface ShareState {
	ready: boolean;
	approve: () => unknown;
}

/** The shared server Copy again replaces: approval keeps its name and starts from its recipients. */
export interface ReplaceTarget {
	name: string;
	recipients: string[];
}

const nonEmpty = (values: Record<string, string>) =>
	Object.fromEntries(Object.entries(values).filter(([, v]) => v));

/** A server pre-filled from an agent's config: every row starts as dots. */
function PreviewServer({
	preview,
	agents,
	taken,
	replace,
	onReveal,
	onApprove,
	onState,
}: {
	preview: SharedServerPreview;
	agents: readonly AgentChoice[];
	/** Names in use: sharing under one would replace that server. */
	taken: readonly string[];
	replace?: ReplaceTarget;
	onReveal: (row: number | "path") => Promise<string>;
	onApprove: (input: ApproveSharedServerInput) => unknown;
	onState: (state: ShareState) => void;
}) {
	const wanted = serverName(preview.source.key);
	const [typed, setName] = useState(() => freeName(wanted, taken));
	const name = replace?.name ?? typed;
	const [args, setArgs] = useState<RowDraft[]>(preview.args.map(() => BLANK));
	const [path, setPath] = useState<RowDraft>(BLANK);
	const [values, setValues] = useState<Record<string, string>>({});
	const [recipients, setRecipients] = useState(
		replace?.recipients ?? agents.map((a) => a.id),
	);
	const stdio = preview.transport === "stdio";
	const argName = (i: number) =>
		argNames(preview.args.length, preview.env)[i] ?? `ARG_${i + 1}`;
	const ready =
		(!!replace || (!!name && !nameProblem(name, taken))) &&
		recipients.length > 0 &&
		args.every(rowReady) &&
		(stdio || !preview.hasPath || path.shown !== null);
	const hidden = stdio
		? args.some((r) => r.shown === null)
		: preview.hasPath && path.shown === null;
	// One read at a time: the dialog reports a failure once, and what was shown stays.
	const show = async () => {
		if (!stdio) {
			const shown = await onReveal("path");
			setPath((p) => ({ ...p, shown }));
			return;
		}
		for (const [row, { shown: before }] of args.entries()) {
			if (before !== null) continue;
			const shown = await onReveal(row);
			setArgs((a) => a.map((r, i) => (i === row ? { ...r, shown } : r)));
		}
	};
	useLayoutEffect(() => onState({ ready, approve }));
	const approve = () => {
		const def: SharedMcpDef = stdio
			? {
					type: "stdio",
					command: preview.command ?? "",
					args: args.map((r, i) =>
						r.secret === null && r.shown !== null
							? r.shown
							: { value: argName(i) },
					),
					env: preview.env,
				}
			: {
					type: "http",
					url: `${preview.origin ?? ""}${path.shown ?? ""}`,
					query: [],
					headers: preview.headers,
				};
		const secrets = Object.fromEntries(
			args.flatMap((r, i) => (r.secret ? [[argName(i), r.secret]] : [])),
		);
		return onApprove({
			name,
			def,
			values: { ...nonEmpty(values), ...secrets },
			recipients,
			from: {
				agent: preview.source.agent,
				path: preview.source.path,
				key: preview.source.key,
				revision: preview.revision,
			},
		});
	};
	return (
		<>
			<NameField
				value={name}
				onChange={setName}
				taken={taken}
				pinned={!!replace}
				hint={
					!replace && taken.includes(wanted)
						? `You already have ${wanted}. It stays as it is.`
						: undefined
				}
			/>
			<Pool>
				<Row
					label={stdio ? "Command" : "Address"}
					meta={<Mono>{(stdio ? preview.command : preview.origin) ?? ""}</Mono>}
					testId="share-command"
					trailing={
						hidden && (
							<Button
								variant="secondary"
								size="sm"
								onClick={() => void show().catch(() => undefined)}
								data-testid="share-show"
							>
								{stdio ? "Show arguments" : "Show path"}
							</Button>
						)
					}
				/>
				{args.map((r, i) => (
					<MaskedRow
						key={argName(i)}
						label={`Argument ${i + 1}`}
						draft={r}
						allowSecret
						onChange={(next) =>
							setArgs((a) => a.map((x, j) => (j === i ? next : x)))
						}
						testId={`share-arg-${i}`}
					/>
				))}
				{!stdio && preview.hasPath && (
					<MaskedRow
						label="URL path"
						draft={path}
						allowSecret={false}
						onChange={setPath}
						testId="share-path"
					/>
				)}
			</Pool>
			{preview.removed.length > 0 && (
				<p className="text-meta text-text-3" data-testid="share-removed">
					{removedLine(preview.removed)}
				</p>
			)}
			<ValueRows
				names={stdio ? preview.env : preview.headers}
				values={values}
				onChange={setValues}
			/>
			<Recipients
				agents={agents}
				picked={recipients}
				onChange={setRecipients}
			/>
			{stdio && <p className="text-meta text-text-3">{STARTS_IN_FOLDER}</p>}
		</>
	);
}

const NOTHING: ShareState = { ready: false, approve: () => false };

/** The form once the source is read; bars until then. */
export function ShareServerForm({
	preview,
	...form
}: {
	preview: SharedServerPreview | null | undefined;
	agents: readonly AgentChoice[];
	taken: readonly string[];
	/** The shared server Copy again replaces; a new share has none. */
	replace?: ReplaceTarget;
	onReveal: (row: number | "path") => Promise<string>;
	onApprove: (input: ApproveSharedServerInput) => unknown;
	onState: (state: ShareState) => void;
}) {
	return (
		<div className="flex flex-col gap-4" data-testid="share-form">
			{preview ? (
				<PreviewServer key={preview.revision} preview={preview} {...form} />
			) : (
				<Loading rows={3} />
			)}
		</div>
	);
}

/** What the dialog shares: one agent's own entry, new or over the server it was copied to. */
export interface ShareRequest {
	source: SharedSource;
	replace?: ReplaceTarget;
}

export function ShareServerDialog({
	request,
	onClose,
}: {
	/** Open while there is one. */
	request: ShareRequest | null;
	onClose: () => void;
}) {
	const harnesses = useHarnesses().data?.harnesses ?? [];
	const taken = useSharedSet(!!request).data?.servers.map((s) => s.name) ?? [];
	const preview = usePreviewSharedServer();
	const reveal = useRevealSharedServerRow();
	const approve = useApproveSharedServer();
	const { mutate: read } = preview;
	const source = request?.source;
	useEffect(() => {
		if (source) read(source);
	}, [source, read]);
	// The approve function changes each render; only readiness redraws the dialog.
	const approveNow = useRef(NOTHING.approve);
	const [ready, setReady] = useState(false);
	const onState = useCallback((next: ShareState) => {
		approveNow.current = next.approve;
		setReady(next.ready);
	}, []);
	const from = harnesses.find((h) => h.id === source?.agent)?.label;
	// The dialog keeps its words while it closes.
	const title = useRef("");
	if (request)
		title.current = request.replace
			? `Copy ${request.replace.name} again`
			: `Share ${request.source.key}`;
	return (
		<FormDialog
			open={!!request}
			onOpenChange={(open) => {
				if (open) return;
				onClose();
				preview.reset();
				reveal.reset();
				approve.reset();
				approveNow.current = NOTHING.approve;
				setReady(false);
			}}
			title={title.current}
			description={from ? `Copied from ${from}, as shown here.` : undefined}
			submitLabel="Share"
			submitDisabled={!ready}
			onSubmit={() => approveNow.current()}
			error={(preview.error ?? reveal.error) as Error | null}
			testId="share-dialog"
			submitTestId="share-approve"
		>
			{source && (
				<ShareServerForm
					preview={preview.data}
					agents={installedAgents(harnesses)}
					taken={taken}
					replace={request.replace}
					onReveal={async (row) =>
						(
							await reveal.mutateAsync({
								source,
								row,
								revision: preview.data?.revision ?? "",
							})
						).value
					}
					onApprove={approve.mutateAsync}
					onState={onState}
				/>
			)}
		</FormDialog>
	);
}
