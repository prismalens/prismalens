// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_DATA_NOTE } from "@prismalens/contracts";
import { ShieldAlert, TriangleAlert, X } from "lucide-react";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { TOOL_LINE, ToolLineChevron } from "@/components/kit/ToolLine";
import {
	ChangeView,
	CommandView,
	FileView,
	InputView,
	OutputView,
	PageView,
	RestOf,
} from "@/components/run/step-views";
import { Hint } from "@/components/shared/Hint";
import { Ring } from "@/components/shared/Ring";
import { Button } from "@/components/ui/button";
import { refusalReason, refusalSentence } from "@/lib/refusal-sentence";
import { commandGist, shortPath } from "@/lib/report-view";
import { type AskRecord, askEnd, refusedVerb } from "@/lib/run-asks";
import { NODE_ICON } from "@/lib/spine";
import { changeText } from "@/lib/turn-summary";
import { cn } from "@/lib/utils";
import { PlMark } from "./PlMark";
import { exitCode, type RunStep, stepTook } from "./run-steps";

const NOW: Partial<Record<NonNullable<RunStep["node"]>, string>> = {
	read: "Reading",
	edit: "Editing",
	search: "Searching",
};

/**
 * A step's line in words: what the agent said it was for, else its verb and the command,
 * file or pattern, workspace paths read as `repo/`.
 */
export function stepWords(
	step: RunStep,
	cwd?: string | null,
): { verb: string | null; text: string; mono: boolean } {
	if (step.gateway) return { verb: null, text: step.title, mono: false };
	const running = step.ok === null && !step.unfinished;
	if (step.title && step.title !== step.command)
		return { verb: null, text: step.title, mono: false };
	const file = step.path?.split(/[\\/]/).at(-1);
	if (file && (step.node === "read" || step.node === "edit"))
		return {
			verb: running ? (NOW[step.node] ?? "Running") : step.verb,
			text: file,
			mono: true,
		};
	const subject = step.subject ?? step.command;
	if (!step.shell && step.node !== "read" && step.node !== "edit") {
		if (/^select:/.test(subject))
			return {
				verb: running ? "Loading" : "Loaded",
				text: "tools",
				mono: false,
			};
		if (/^(execute|other|bash|shell|terminal|command)$/i.test(subject))
			return {
				verb: running ? "Running" : step.verb,
				text: "a command",
				mono: false,
			};
		// The agent named the call in words of its own: a verb before them reads double.
		if (step.verb !== "Failed" && /^[A-Z][a-z]+ [a-z]/.test(subject))
			return { verb: null, text: subject, mono: false };
	}
	return {
		verb: running ? (NOW[step.node ?? "command"] ?? "Running") : step.verb,
		text: commandGist(shortPath(step.subject ?? step.command, cwd)),
		// Another server's tool is said in words.
		mono: step.shell || !/ \([^()]+\)$/.test(step.subject ?? ""),
	};
}

/**
 * One tool call as a flat line (sheet §2): icon, verb, subject, chevron; no
 * frame and no step number. Opened, the command and output sit indented in
 * plain mono. A flagged step carries its note under it.
 */
export function StepCard({
	step: given,
	cwd,
	open,
	onToggle,
	highlight,
	flagged,
	onSeeFlag,
	ask,
	fileSha,
	onOpenFile,
	nested,
	rest,
}: {
	step: RunStep;
	/** The run's workspace: its paths read as `repo/`. */
	cwd?: string | null;
	open: boolean;
	onToggle: () => void;
	highlight?: boolean;
	flagged?: boolean;
	onSeeFlag?: () => void;
	/** The agent asked before this call; the ask itself waits in the dock (#820). */
	ask?: AskRecord;
	/** The commit a read step's file is shown at; absent when it is outside the run's code. */
	fileSha?: string;
	onOpenFile?: () => void;
	/** Under its group's line: indented one icon's width. */
	nested?: boolean;
	/** Loads what the page left out of this call; null when it is whole. */
	rest?: (() => Promise<void>) | null;
}) {
	const step = cwd
		? { ...given, command: shortPath(given.command, cwd) }
		: given;
	const words = stepWords(step, cwd);
	// The file leads, its folder follows: a cut path must not lose the name that tells rows apart.
	const folder =
		given.path && words.text !== given.path && given.path.endsWith(words.text)
			? shortPath(given.path, cwd).slice(0, -words.text.length - 1)
			: "";
	const node = step.node ?? (step.kind === "file" ? "read" : "command");
	const Icon = NODE_ICON[node];
	const waiting = ask?.state === "waiting";
	const refused =
		step.ok === false ? refusalReason(step.output ?? undefined) : null;
	// The answer settles it: the agent may never send a result for a call it was refused.
	const denied = step.ok !== true && ask ? refusedVerb(ask.state) : null;
	const failed = step.ok === false && !denied;
	const running = step.ok === null && !step.unfinished && !waiting && !denied;
	const command = step.run ?? step.command;
	// What came back waits for the click; a call that never ran says so at once.
	const why = open
		? null
		: refused
			? refusalSentence(refused)
			: step.unfinished
				? "The turn ended before this call answered."
				: null;
	const canOpenFile = !!fileSha && !!onOpenFile;
	const exit = exitCode(step);
	const change = open && step.change ? changeText(step.change) : null;
	const whole =
		step.change && "new" in step.change && !step.change.old
			? step.change.new
			: null;
	// A finished edit's own reply only says it worked; its lines say what it did.
	const quiet = !!change && (step.ok === true || running);
	const output = step.output?.trim() ? step.output : null;
	return (
		<Surface
			id="tool.row"
			ctx={{
				command,
				output: step.output ?? "",
				onToggle,
				onOpenFile: canOpenFile ? onOpenFile : undefined,
				facts: {
					is: { open, hasOutput: !!step.output, hasFile: canOpenFile },
				},
			}}
		>
			<li
				id={`step-${step.n}`}
				className={cn(
					"flex min-w-0 scroll-mt-4 flex-col",
					nested && "pl-[22px]",
				)}
				data-testid="step"
				data-step={step.n}
				data-node={node}
				data-highlight={highlight ? "" : undefined}
			>
				<button
					type="button"
					aria-expanded={open}
					aria-controls={`step-${step.n}-body`}
					onClick={onToggle}
					className={cn(
						TOOL_LINE,
						"whitespace-nowrap",
						highlight && "bg-surface-2 text-text-1",
					)}
					data-testid="step-toggle"
				>
					<span
						className={cn(
							"flex size-3.5 shrink-0 items-center justify-center",
							failed ? "text-danger" : waiting ? "text-warn" : "text-text-3",
						)}
					>
						{running ? (
							<Hint label="Running">
								<span role="img" aria-label="Running" className="flex">
									<Ring className="size-3.5" />
								</span>
							</Hint>
						) : failed ? (
							<Hint label="Failed">
								<X
									role="img"
									aria-label="Failed"
									className="size-3.5 stroke-[2]"
								/>
							</Hint>
						) : waiting ? (
							<ShieldAlert aria-hidden className="size-3.5 stroke-[1.75]" />
						) : step.pl ? (
							<PlMark />
						) : (
							<Icon aria-hidden className="size-3.5 stroke-[1.75]" />
						)}
					</span>
					{/* Words the agent gave need no verb; a PrismaLens step's carry their own (#1101). */}
					{(waiting || denied || words.verb || step.ok === false) && (
						<span className="shrink-0" data-testid="step-verb">
							{waiting
								? "Waiting"
								: (denied ?? (failed ? "Failed" : words.verb))}
						</span>
					)}
					<Text
						overflow="truncate"
						className={cn(words.mono && "font-mono text-mono")}
						testId="step-title"
					>
						{words.text}
					</Text>
					{folder && (
						<span className="min-w-0 shrink-[3] truncate font-mono text-meta text-text-3">
							{folder}
						</span>
					)}
					{why ? (
						<span
							className="min-w-0 shrink-[2] truncate text-danger"
							data-testid="step-why"
						>
							{why}
						</span>
					) : (
						step.outcome && (
							<span
								className="min-w-0 shrink-[2] truncate text-text-3"
								data-testid="step-outcome"
							>
								{step.outcome}
							</span>
						)
					)}
					<span className="flex-1" />
					{ask?.state === "approved" && !open && (
						<span
							className="shrink-0 text-meta text-text-3"
							data-testid="step-approved"
						>
							You approved
						</span>
					)}
					{exit !== null && (
						<Hint label={`Exit code ${exit}`}>
							<span
								className="shrink-0 font-mono text-meta text-danger tabular-nums"
								data-testid="step-exit"
							>
								exit {exit}
							</span>
						</Hint>
					)}
					{step.ok === true && step.edit && !step.edit.unknownLines && (
						<span
							className="shrink-0 text-meta tabular-nums"
							data-testid="step-lines"
						>
							<span className="text-ok">+{step.edit.add}</span>{" "}
							<span className="text-danger">−{step.edit.del}</span>
						</span>
					)}
					<span className="shrink-0 text-meta text-text-3 tabular-nums">
						{waiting || (step.took ?? 0) < 1 ? "" : stepTook(step.took)}
					</span>
					<ToolLineChevron open={open} />
				</button>
				{step.pl?.args && (
					<p
						className="truncate pl-[22px] font-mono text-meta text-text-3"
						data-testid="step-args"
					>
						{step.pl.args}
					</p>
				)}
				{step.dataNote && (
					<p
						className="pl-[22px] text-meta text-text-3"
						data-testid="step-data-note"
					>
						{HARNESS_DATA_NOTE}
					</p>
				)}
				{open && (
					<div
						id={`step-${step.n}-body`}
						className="flex min-w-0 flex-col gap-1 pb-3 pl-[22px]"
						data-testid="step-body"
					>
						{(step.shell || (!step.input && !change && !step.path)) && (
							<CommandView
								command={command}
								shown={step.command}
								shell={!!step.shell}
							/>
						)}
						{fileSha && onOpenFile && (
							<button
								type="button"
								id={`open-step-${step.n}`}
								onClick={onOpenFile}
								className="self-start text-meta text-accent underline underline-offset-[3px] decoration-[oklch(from_var(--accent)_l_c_h/0.4)] hover:decoration-current"
								data-testid="step-open-file"
							>
								Open the file at {fileSha.slice(0, 7)}
							</button>
						)}
						{step.html && step.ok === true ? (
							<PageView html={step.html} title={words.text} />
						) : change ? (
							whole ? (
								<FileView text={whole} path={step.path ?? undefined} />
							) : (
								<ChangeView text={change} path={step.path ?? undefined} />
							)
						) : step.input ? (
							<InputView text={step.input} />
						) : null}
						{quiet ? null : output && !refused ? (
							<OutputView
								text={output}
								path={node === "read" ? (step.path ?? undefined) : undefined}
								failed={step.ok === false}
								cut={step.cut}
								loading={!!rest}
							/>
						) : (
							<pre
								className={cn(
									"m-0 font-mono text-mono whitespace-pre-wrap [overflow-wrap:anywhere]",
									step.ok === false ? "text-danger" : "text-text-2",
								)}
								data-testid="step-output"
							>
								{refused
									? refusalSentence(refused)
									: step.unfinished
										? "The turn ended before this call answered."
										: running
											? "Running."
											: waiting
												? "Waiting for your answer."
												: denied
													? "It never ran."
													: "No text came back."}
							</pre>
						)}
						{rest && <RestOf load={rest} />}
					</div>
				)}
				{ask && (
					<p
						className="pl-[22px] text-meta text-text-2"
						data-testid="step-ask"
						data-state={ask.state}
					>
						{askEnd(ask)}
					</p>
				)}
				{flagged && (
					<div
						role="note"
						className="flex min-w-0 items-center gap-2 pl-[22px] text-body"
						data-testid="step-flag"
					>
						<TriangleAlert
							aria-hidden
							className="size-3.5 shrink-0 stroke-[1.75] text-danger"
						/>
						<span className="min-w-0 flex-1 text-text-1">
							This output contained an instruction aimed at the agent. The agent
							ignored it.
						</span>
						{onSeeFlag && (
							<Button
								size="sm"
								variant="text"
								onClick={onSeeFlag}
								data-testid="step-flag-details"
							>
								See details
							</Button>
						)}
					</div>
				)}
			</li>
		</Surface>
	);
}

/** A failure's reason as one line: the first line that says something, past the data note. */
export function failLine(output: string): string | null {
	const line = output
		.split(/\r?\n/)
		.map((l) => l.trim())
		.find((l) => l && l !== HARNESS_DATA_NOTE && !/^[[{]/.test(l));
	if (!line) return null;
	return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}
