// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	CODE_HOSTS,
	codeHostFor,
	fieldsOf,
	memberOf,
} from "@prismalens/config/code-hosts";
import type {
	ProbeReport,
	SourceDraft,
	TemplateField,
} from "@prismalens/contracts/schemas";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { Check, ExternalLink } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { FormDialog } from "@/components/shared/FormDialog";
import { MutationError } from "@/components/shared/MutationError";
import { RingTick } from "@/components/shared/RingTick";
import { Input } from "@/components/ui/input";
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
	url: string;
}

/** One option per code host in the registry, in its order. */
export const SOURCE_KINDS: readonly SourceKindOption[] = CODE_HOSTS.map(
	(c) => ({
		id: memberOf(c),
		label: c.name,
		description: c.facts.claimsOtherHosts
			? `Repositories on ${c.facts.host} or your own server, cloned with your token`
			: "Repositories you pick, cloned with your token",
		url: `https://${c.facts.host}`,
	}),
);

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
				"Use at least 4 characters. PrismaLens cannot keep a shorter value out of its logs.";
	}
	return out;
}

/** What a finished probe reads as: the operator's words, never "Passed". */
export function probeWord(r: ProbeReport): Word {
	if (r.ok && r.discovered.repositories === 0)
		return { text: "No repositories", tone: "warn" };
	if (r.ok) return { text: "Token works", tone: "ok" };
	if (r.untested) return { text: "Not tested yet", tone: "neutral" };
	return { text: "Failed", tone: "danger" };
}

const STEPS = ["Host", "Details", "Test and save"] as const;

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
 * Add a git host token (#848): Host, Details, then Test and save. Every check is a
 * read and nothing is saved before Save; "Save, not tested yet" keeps the
 * row at Not tested yet until a Test passes.
 */
export function SourceConnectDialog({
	open,
	onOpenChange,
	initialKind = SOURCE_KINDS[0].id,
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
	const [values, setValues] = useState<Record<string, string>>({});
	const [showErrors, setShowErrors] = useState(false);
	const [report, setReport] = useState<ProbeReport | null>(null);
	const test = useTestSource();
	const connect = useConnectSource();
	const { toast } = useToast();
	const nameId = useId();
	const urlId = useId();
	const kind = SOURCE_KINDS.find((k) => k.id === kindId) ?? SOURCE_KINDS[0];
	const host = hostOfUrl(url);
	const gitHost = host ?? new URL(kind.url).host;
	const fields = hostFormFields(gitHost);
	const member = codeHostFor(gitHost);
	const tokenPage =
		member.facts.host === gitHost ? member.facts.tokenPage : null;

	// Reset only when the dialog opens; the mutations reset with it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset and initialKind are all it reads.
	useEffect(() => {
		if (!open) return;
		const fixed = replacing?.host ?? forHost;
		const start = fixed ? memberOf(codeHostFor(fixed)) : initialKind;
		setStep(fixed ? 1 : 0);
		setKindId(start);
		setName(replacing?.label ?? "");
		setUrl(fixed ? `https://${fixed}` : "");
		setDetailsKind(fixed ? start : null);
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
	const plainFields = () =>
		Object.fromEntries(
			Object.entries(values).filter(([k]) => !secretNames.has(k)),
		);
	const draft = (saveUntested?: boolean): SourceDraft => ({
		type: "git-host-token",
		url: url.trim(),
		credential: { kind: "bearer", token: values.token ?? "" },
		fields: plainFields(),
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

	/** Closes the dialog once saved; a report that came back instead stays on show. */
	const save = async (untested: boolean) => {
		const r = await connect.mutateAsync(draft(untested));
		if (!r.connectionId) {
			setReport(r.report);
			return false;
		}
		onSaved?.(r.connectionId);
		toast({
			title: replacing
				? `Replaced the "${replacing.label}" token`
				: `Added ${name.trim() || host}`,
		});
	};

	// A code host leads with its token, the one thing its step asks for; Name follows.
	const credentialBlock = (
		<>
			{tokenPage && member.facts.cli && (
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
			<DynamicCredentialForm
				fields={fields.map((f) =>
					f.name === "token" ? { ...f, label: "Token" } : f,
				)}
				values={values}
				onChange={setValues}
				showErrors={showErrors}
			/>
		</>
	);
	const nameField = (
		<Field label="Name" htmlFor={nameId} hint="Shown in Git hosts. Optional.">
			<Input
				id={nameId}
				value={name}
				onChange={(e) => setName(e.target.value)}
				placeholder="work token"
				data-testid="source-name"
			/>
		</Field>
	);
	const word = report ? probeWord(report) : null;
	return (
		<FormDialog
			open={open}
			onOpenChange={onOpenChange}
			size="lg"
			title={
				replacing
					? `Replace the "${replacing.label}" token`
					: "Add a git host token"
			}
			description="Every check is a read. Nothing is saved until you choose Save."
			above={<StepList steps={STEPS} current={step} />}
			back={
				step === 0 || ((replacing || forHost) && step === 1)
					? undefined
					: () => {
							setReport(null);
							setStep(step - 1);
						}
			}
			second={
				step === 2 && report && !report.ok && !report.untested
					? {
							label: "Save anyway",
							onClick: () => save(true),
							testId: "source-save-untested",
						}
					: undefined
			}
			submitLabel={
				step === 0
					? "Next"
					: step === 1
						? "Test token"
						: report?.untested
							? "Save, not tested yet"
							: "Save token"
			}
			submitTestId={
				step === 0 ? "source-next" : step === 1 ? "source-test" : "source-save"
			}
			submitDisabled={
				step === 2 && (!report || (!report.ok && !report.untested))
			}
			onSubmit={() => {
				if (step === 0) {
					// Details belong to one kind: another kind starts from its own defaults.
					if (detailsKind !== kindId) {
						setName("");
						setValues({});
						setShowErrors(false);
						setReport(null);
						setDetailsKind(kindId);
					}
					if (detailsKind !== kindId || !url.trim()) setUrl(kind.url);
					setStep(1);
					return false;
				}
				if (step === 1) {
					runTest();
					return false;
				}
				return save(!report?.ok);
			}}
			testId="add-source-dialog"
		>
			{step === 0 && (
				<div>
					<RadioGroupPrimitive.Root
						value={kindId}
						onValueChange={setKindId}
						aria-label="Git host"
						className="grid gap-2 sm:grid-cols-2"
					>
						{SOURCE_KINDS.map((k) => (
							<RadioGroupPrimitive.Item
								key={k.id}
								value={k.id}
								className="flex min-h-14 items-center gap-3 rounded-pool bg-surface-1 px-3 py-2.5 text-left transition-colors duration-(--dur-instant) hover:bg-surface-3 data-[state=checked]:bg-accent/8 data-[state=checked]:outline-2 data-[state=checked]:-outline-offset-2 data-[state=checked]:outline-accent"
								data-testid={`source-kind-${k.id}`}
							>
								<KindIcon kind={k.id} size="title" />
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
				<div className="flex flex-col gap-4">
					{credentialBlock}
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
					{nameField}
					{showErrors &&
						Object.entries(credentialProblem(fields, values)).map(([k, m]) => (
							<p key={k} role="alert" className="text-meta text-danger">
								{m}
							</p>
						))}
				</div>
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
								Checked against the list Add project shows.
							</p>
						</div>
					) : null}
					<MutationError error={test.error} />
				</div>
			)}
		</FormDialog>
	);
}
