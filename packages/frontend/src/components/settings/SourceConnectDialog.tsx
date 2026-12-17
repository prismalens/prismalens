// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	CODE_HOSTS,
	codeHostFor,
	fieldsOf,
	memberOf,
} from "@prismalens/config/code-hosts";
import {
	CREDENTIAL_KIND_FIELDS,
	CREDENTIAL_KIND_LABELS,
	type ProbeReport,
	type SourceCredentialKind,
	type SourceDraft,
	type TemplateField,
} from "@prismalens/contracts/schemas";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { Check, ExternalLink } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { MutationError } from "@/components/shared/MutationError";
import { RingTick, useRingTick } from "@/components/shared/RingTick";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
	useConnectSource,
	useTestSource,
} from "@/lib/api/hooks/use-sources-orpc";
import { validateFieldValues } from "@/lib/credential-schema";
import { cn } from "@/lib/utils";
import { DynamicCredentialForm } from "./DynamicCredentialForm";
import { Field } from "./Field";
import { KindIcon, StatePill, type Word } from "./source-words";

export interface SourceKindOption {
	id: string;
	label: string;
	description: string;
	/** The draft's `type`: a telemetry template, or the git host token. */
	type: string;
	url: string;
	git: boolean;
}

export const SOURCE_KINDS: readonly SourceKindOption[] = [
	{
		id: "prometheus",
		label: "Prometheus",
		description: "Firing alerts and target health over the incident window",
		type: "prometheus",
		url: "http://prometheus.internal:9090",
		git: false,
	},
	{
		id: "alertmanager",
		label: "Alertmanager",
		description: "Alerts that are active now",
		type: "alertmanager",
		url: "http://alertmanager.internal:9093",
		git: false,
	},
	{
		id: "loki",
		label: "Loki",
		description: "Log lines over the incident window",
		type: "loki",
		url: "http://loki.internal:3100",
		git: false,
	},
	// One option per code host in the registry, in its order (settings.sources entry point).
	...CODE_HOSTS.map(
		(c): SourceKindOption => ({
			id: memberOf(c),
			label: c.name,
			description: c.facts.claimsOtherHosts
				? `Repositories on ${c.facts.host} or your own server, cloned with your token`
				: "Repositories you pick, cloned with your token",
			type: "git-host-token",
			url: `https://${c.facts.host}`,
			git: true,
		}),
	),
];

const TELEMETRY_KINDS: readonly SourceCredentialKind[] = [
	"bearer",
	"basic",
	"header",
	"mtls",
	"none",
];

/** The steps a flow walks, the finished ones ticked (#848). Add agent reads it too. */
export function StepList({
	steps,
	current,
}: {
	steps: readonly string[];
	current: number;
}) {
	return (
		<ol
			aria-label="Steps"
			className="mt-3 flex flex-wrap items-center gap-2 text-meta text-text-3"
			data-testid="step-list"
		>
			{steps.map((s, i) => {
				const done = i < current;
				const on = i === current;
				return (
					<li
						key={s}
						aria-current={on ? "step" : undefined}
						data-done={done ? "" : undefined}
						className={cn(
							"flex items-center gap-2",
							on && "font-semibold text-text-1",
							i > 0 && "before:h-px before:w-5 before:bg-text-3/50",
						)}
					>
						<span
							className={cn(
								"grid size-[18px] place-items-center rounded-full bg-surface-3 text-[11px] font-semibold text-text-2",
								on && "bg-accent-solid text-accent-fg",
								done && "bg-ok/18 text-ok",
							)}
						>
							{done ? <Check className="size-3" aria-label="Done" /> : i + 1}
						</span>
						{s}
					</li>
				);
			})}
		</ol>
	);
}

function hostOfUrl(url: string): string | null {
	try {
		const u = new URL(url.trim());
		return (u.protocol === "http:" || u.protocol === "https:") && u.host
			? u.host
			: null;
	} catch {
		return null;
	}
}

/** Secrets PrismaLens cannot scrub reliably are refused before the probe (C7). */
function credentialProblem(
	fields: { name: string; label: string; sensitive?: boolean }[],
	values: Record<string, string>,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const f of fields) {
		const v = values[f.name]?.trim() ?? "";
		if (f.name === "token" && /\s/.test(v))
			out[f.name] =
				"A token has no spaces or line breaks. Check what you pasted.";
		else if (v && f.sensitive && v.length < 4)
			out[f.name] =
				"Use at least 4 characters. PrismaLens cannot keep a shorter value out of the snapshot.";
	}
	return out;
}

/** What a finished probe reads as: the operator's words, never "Passed". */
export function probeWord(r: ProbeReport): Word {
	if (r.ok && r.discovered.repositories === 0)
		return { text: "No repositories", tone: "warn" };
	if (r.ok && r.type === "git-host-token")
		return { text: "Token works", tone: "ok" };
	if (r.ok) return { text: "Connected", tone: "ok" };
	if (r.untested) return { text: "Not tested yet", tone: "neutral" };
	return { text: "Failed", tone: "danger" };
}

/** A save that answered without a connection stored nothing: the mark reads failed. */
export function saveFailed(m: {
	error: unknown;
	data: { connectionId?: string | null } | undefined;
}): boolean {
	return !!m.error || (!!m.data && !m.data.connectionId);
}

const STEPS = ["Kind", "Details", "Test and save"] as const;

/** A code host's declared fields as the form renders them; the secret one is the token. */
function hostFormFields(host: string): TemplateField[] {
	return fieldsOf(codeHostFor(host)).map((f) => ({
		name: f.name,
		label: f.label,
		type: f.secret ? "password" : "string",
		required: f.required,
		sensitive: f.secret,
		...(f.description ? { description: f.description } : {}),
		...(f.placeholder ? { placeholder: f.placeholder } : {}),
	}));
}

/** A saved git host token the dialog replaces in place, checked before it is saved. */
export interface ReplacingToken {
	connectionId: string;
	host: string;
	label: string;
}

/**
 * Add a source (#848): Kind, Details, then Test and save. Every check is a
 * read and nothing is saved before Save; "Save, not tested yet" keeps the
 * row at Not tested yet until a Test passes.
 */
export function SourceConnectDialog({
	open,
	onOpenChange,
	initialKind = "prometheus",
	replacing,
	forHost,
	onSaved,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	initialKind?: string;
	replacing?: ReplacingToken;
	/** Opens on Details for this git host, its address filled in. */
	forHost?: string;
	/** Called with the saved connection, before the dialog closes. */
	onSaved?: (connectionId: string) => void;
}) {
	const [step, setStep] = useState(0);
	const [kindId, setKindId] = useState(initialKind);
	const [name, setName] = useState("");
	const [url, setUrl] = useState("");
	// The kind every Details value was entered for: a value never reaches another kind's host.
	const [detailsKind, setDetailsKind] = useState<string | null>(null);
	const [credKind, setCredKind] = useState<SourceCredentialKind>("bearer");
	const [values, setValues] = useState<Record<string, string>>({});
	const [showErrors, setShowErrors] = useState(false);
	const [report, setReport] = useState<ProbeReport | null>(null);
	const test = useTestSource();
	const connect = useConnectSource();
	const saveRing = useRingTick(connect.isPending, saveFailed(connect));
	const { toast } = useToast();
	const nameId = useId();
	const urlId = useId();
	const credId = useId();
	const formId = useId();
	const kind = SOURCE_KINDS.find((k) => k.id === kindId) ?? SOURCE_KINDS[0];
	const effectiveKind: SourceCredentialKind = kind.git ? "bearer" : credKind;
	const host = hostOfUrl(url);
	const gitHost = kind.git ? (host ?? new URL(kind.url).host) : null;
	const fields = gitHost
		? hostFormFields(gitHost)
		: CREDENTIAL_KIND_FIELDS[effectiveKind];
	const member = gitHost ? codeHostFor(gitHost) : null;
	const tokenPage =
		member && member.facts.host === gitHost ? member.facts.tokenPage : null;

	// Reset only when the dialog opens; the mutations reset with it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset and initialKind are all it reads.
	useEffect(() => {
		if (!open) return;
		const fixed = replacing?.host ?? forHost;
		const start = fixed
			? (SOURCE_KINDS.find(
					(k) => k.git && k.id === memberOf(codeHostFor(fixed)),
				)?.id ?? initialKind)
			: initialKind;
		setStep(fixed ? 1 : 0);
		setKindId(start);
		setName(replacing?.label ?? "");
		setUrl(fixed ? `https://${fixed}` : "");
		setDetailsKind(fixed ? start : null);
		setCredKind("bearer");
		setValues({});
		setShowErrors(false);
		setReport(null);
		test.reset();
		connect.reset();
	}, [open, initialKind, replacing?.connectionId, forHost]);

	const fieldErrors = {
		...validateFieldValues(fields, values),
		...credentialProblem(fields, values),
	};
	const secretNames = new Set(
		fields.filter((f) => f.sensitive).map((f) => f.name),
	);
	const pick = (secret: boolean) =>
		Object.fromEntries(
			Object.entries(values).filter(([k]) => secretNames.has(k) === secret),
		);
	const draft = (saveUntested?: boolean): SourceDraft => ({
		type: kind.type,
		url: url.trim(),
		credential: { kind: effectiveKind, ...(kind.git ? pick(true) : values) },
		...(kind.git ? { fields: pick(false) } : {}),
		...(replacing ? { replaces: replacing.connectionId } : {}),
		...(name.trim() ? { label: name.trim() } : {}),
		...(saveUntested ? { saveUntested: true } : {}),
	});

	const runTest = () => {
		setShowErrors(true);
		if (!host || Object.keys(fieldErrors).length > 0) return;
		setReport(null);
		setStep(2);
		test.mutate(draft(), { onSuccess: setReport });
	};

	const save = (untested: boolean) =>
		connect.mutate(draft(untested), {
			onSuccess: (r) => {
				if (r.connectionId) {
					onSaved?.(r.connectionId);
					toast({
						title: replacing
							? `Replaced the "${replacing.label}" token`
							: `Added ${name.trim() || host}`,
					});
					onOpenChange(false);
				} else setReport(r.report);
			},
		});

	// A code host leads with its token, the one thing its step asks for; Name follows.
	const credentialBlock = (
		<>
			{tokenPage && member?.facts.cli && (
				<p className="text-meta text-text-2">
					Write access lets PrismaLens push commits and open pull or merge
					requests when you ask.
				</p>
			)}
			{tokenPage && (
				<a
					href={tokenPage}
					target="_blank"
					rel="noreferrer"
					className="inline-flex min-h-6 items-center gap-1.5 self-start text-meta text-accent hover:underline"
					data-testid="source-token-page"
				>
					Create a {kind.label} token
					<ExternalLink className="size-3.5" aria-hidden />
					<span className="sr-only">(opens in a new tab)</span>
				</a>
			)}
			{fields.length > 0 ? (
				<DynamicCredentialForm
					fields={fields.map((f) =>
						kind.git && f.name === "token" ? { ...f, label: "Token" } : f,
					)}
					values={values}
					onChange={setValues}
					showErrors={showErrors}
				/>
			) : (
				<p className="text-text-2">
					Requests will go without a credential. This is stored as a choice: a
					token in your environment will not be sent either.
				</p>
			)}
		</>
	);
	const nameField = (
		<Field
			label="Name"
			htmlFor={nameId}
			hint="Shown in lists and in reports. Optional."
		>
			<Input
				id={nameId}
				value={name}
				onChange={(e) => setName(e.target.value)}
				placeholder={kind.git ? "work token" : `${kind.id}-prod`}
				data-testid="source-name"
			/>
		</Field>
	);
	const word = report ? probeWord(report) : null;
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent size="lg" data-testid="add-source-dialog">
				<DialogHeader>
					<DialogTitle>
						{replacing
							? `Replace the "${replacing.label}" token`
							: "Add a source"}
					</DialogTitle>
					<DialogDescription>
						Every check is a read. Nothing is saved until you choose Save.
					</DialogDescription>
					<StepList steps={STEPS} current={step} />
				</DialogHeader>

				{step === 0 && (
					<div>
						<RadioGroupPrimitive.Root
							value={kindId}
							onValueChange={setKindId}
							aria-label="Kind of source"
							className="grid gap-2 sm:grid-cols-2"
						>
							{SOURCE_KINDS.map((k) => (
								<RadioGroupPrimitive.Item
									key={k.id}
									value={k.id}
									className="flex min-h-14 items-center gap-3 rounded-pool bg-surface-1 px-3 py-2.5 text-left transition-colors duration-(--dur-instant) hover:bg-surface-3 data-[state=checked]:bg-accent/8 data-[state=checked]:outline-2 data-[state=checked]:-outline-offset-2 data-[state=checked]:outline-accent"
									data-testid={`source-kind-${k.id}`}
								>
									<KindIcon kind={k.id} />
									<span className="min-w-0">
										<strong className="block font-semibold">{k.label}</strong>
										<small className="block text-meta text-text-2">
											{k.description}
										</small>
									</span>
								</RadioGroupPrimitive.Item>
							))}
						</RadioGroupPrimitive.Root>
						<p className="mt-4 text-meta text-text-3">
							You paste the credential. PrismaLens stores it encrypted on this
							machine and never shows it again.
						</p>
					</div>
				)}

				{step === 1 && (
					<form
						id={formId}
						className="flex flex-col gap-4"
						onSubmit={(e) => {
							e.preventDefault();
							runTest();
						}}
					>
						{kind.git ? credentialBlock : nameField}
						<Field
							label="URL"
							htmlFor={urlId}
							hint={
								host
									? `The credential is sent only to ${host}, and never through a redirect to another host.`
									: "Enter an http or https address."
							}
							error={
								showErrors &&
								!host &&
								"Enter an address that starts with http:// or https://"
							}
						>
							{(describedBy) => (
								<Input
									id={urlId}
									value={url}
									onChange={(e) => setUrl(e.target.value)}
									placeholder={kind.url}
									aria-describedby={describedBy}
									aria-invalid={showErrors && !host ? true : undefined}
									readOnly={!!replacing || !!forHost}
									data-testid="source-url"
								/>
							)}
						</Field>
						{!kind.git && (
							<Field label="Credential type" htmlFor={credId}>
								<Select
									value={credKind}
									onValueChange={(v) => {
										setCredKind(v as SourceCredentialKind);
										setValues({});
									}}
								>
									<SelectTrigger
										id={credId}
										className="w-full justify-between bg-surface-3"
										data-testid="source-credential-kind"
									>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{TELEMETRY_KINDS.map((k) => (
											<SelectItem key={k} value={k}>
												{k === "none"
													? "No credential"
													: CREDENTIAL_KIND_LABELS[k]}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
						)}
						{kind.git ? nameField : credentialBlock}
						{showErrors &&
							Object.entries(credentialProblem(fields, values)).map(
								([k, m]) => (
									<p key={k} role="alert" className="text-meta text-danger">
										{m}
									</p>
								),
							)}
					</form>
				)}

				{step === 2 && (
					<div aria-live="polite" data-testid="source-test-result">
						{test.isPending ? (
							<p className="flex items-center gap-2 text-text-2">
								<RingTick state="busy" className="size-4" />
								Testing {host}…
							</p>
						) : report && word ? (
							<div className="space-y-2">
								<StatePill word={word} testId="source-test-word" />
								{report.probes.map((p) => (
									<p
										key={p.id}
										className={cn(
											"text-body",
											p.ok ? "text-text-1" : "text-text-2",
										)}
									>
										{p.detail}
									</p>
								))}
								<p className="text-meta text-text-3">
									{kind.git
										? "Checked against the list Add project shows."
										: "Address and credential only; no service uses it yet."}
								</p>
							</div>
						) : null}
						<MutationError error={test.error ?? connect.error} />
					</div>
				)}

				<DialogFooter>
					{step === 0 || ((replacing || forHost) && step === 1) ? (
						<Button variant="text" onClick={() => onOpenChange(false)}>
							Cancel
						</Button>
					) : (
						<Button
							variant="text"
							onClick={() => {
								setReport(null);
								setStep(step - 1);
							}}
						>
							Back
						</Button>
					)}
					{step === 0 && (
						<Button
							variant="primary"
							onClick={() => {
								// Details belong to one kind: another kind starts from its own defaults.
								if (detailsKind !== kindId) {
									setName("");
									setCredKind("bearer");
									setValues({});
									setShowErrors(false);
									setReport(null);
									setDetailsKind(kindId);
								}
								if (detailsKind !== kindId || !url.trim())
									setUrl(kind.git ? kind.url : "");
								setStep(1);
							}}
						>
							Next
						</Button>
					)}
					{step === 1 && (
						<Button
							variant="primary"
							type="submit"
							form={formId}
							data-testid="source-test"
						>
							{kind.git ? "Test token" : "Test connection"}
						</Button>
					)}
					{step === 2 && report && !report.ok && !report.untested && (
						<Button
							variant="text"
							disabled={connect.isPending}
							onClick={() => save(true)}
							data-testid="source-save-untested"
						>
							Save anyway
						</Button>
					)}
					{step === 2 && (
						<Button
							variant="primary"
							disabled={
								!report || (!report.ok && !report.untested) || connect.isPending
							}
							onClick={() => save(!report?.ok)}
							data-testid="source-save"
						>
							{saveRing && <RingTick state={saveRing} />}
							{report?.untested
								? "Save, not tested yet"
								: replacing
									? "Save token"
									: "Save source"}
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
