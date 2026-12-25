// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Block } from "@/components/kit/Block";
import { commandPairs } from "@/components/kit/CommandText";
import { drawable, PageFrame } from "@/components/run/ArtifactCard";
import { artifactSourceBlock } from "@/components/run/artifact.blocks";
import {
	commandBlock,
	logTailBlock,
	type ToolTextData,
	toolChangeBlock,
	toolInputBlock,
	toolOutputBlock,
} from "@/components/run/step.blocks";
import { type Paint, shellLang, usePaint } from "@/lib/highlight";
import { useTheme } from "@/lib/providers/theme-provider";
import { cn } from "@/lib/utils";

const lineCount = (text: string) => text.trimEnd().split("\n").length;

/** `240 lines`, only where the box cannot show them all. */
const sizeOf = (text: string) => {
	const n = lineCount(text);
	return n > 12 ? `${n.toLocaleString("en-US")} lines` : null;
};

/**
 * One named part of an opened step: what it is, how long it is, its copy button, and its
 * text in a box that scrolls once it is tall. The wheel passes on at the box's ends.
 */
function Region({
	chrome,
	name,
	size,
	tools,
	end,
	failed,
	bare,
	children,
}: {
	/** The block's own Copy and the rest. */
	chrome: ReactNode;
	name: string;
	size?: string | null;
	/** Controls beside the name, such as Page and Code. */
	tools?: ReactNode;
	/** Opens at its last lines: where a failed command says why. */
	end?: boolean;
	/** The name in the danger colour: the call failed. */
	failed?: boolean;
	/** The part draws its own box. */
	bare?: boolean;
	children: ReactNode;
}) {
	const box = useRef<HTMLElement>(null);
	// The size changes when the rest arrives; any other redraw leaves the reader's place alone.
	const endedAt = useRef<string | null | undefined | false>(false);
	useLayoutEffect(() => {
		if (!end || !box.current || endedAt.current === size) return;
		endedAt.current = size;
		box.current.scrollTop = box.current.scrollHeight;
	}, [end, size]);
	return (
		<>
			<div className="flex min-h-7 min-w-0 items-center gap-2 text-meta text-text-3">
				<span
					className={cn("font-medium", failed ? "text-danger" : "text-text-2")}
				>
					{name}
				</span>
				{size && <span className="tabular-nums">{size}</span>}
				{tools}
				<span className="flex-1" />
				{chrome}
			</div>
			{bare ? (
				children
			) : (
				<section
					ref={box}
					aria-label={name}
					// No tab stop of its own: the browser makes a box that scrolls focusable, and only while it does.
					className="max-h-72 overflow-auto rounded-control bg-surface-1 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-accent"
					data-testid="step-region"
				>
					{children}
				</section>
			)}
		</>
	);
}

const PRE =
	"m-0 font-mono text-mono whitespace-pre-wrap [overflow-wrap:anywhere]";

function useMode(): "dark" | "light" {
	return useTheme().theme === "dark" ? "dark" : "light";
}

/** `text` from one place to another, in the colours that fall there. */
function painted(
	text: string,
	paint: readonly Paint[] | null,
	from = 0,
	to = text.length,
): ReactNode {
	if (!paint) return text.slice(from, to);
	const out: ReactNode[] = [];
	let at = from;
	for (const p of paint) {
		if (p.to <= at) continue;
		if (p.from >= to) break;
		const start = Math.max(p.from, at);
		if (start > at) out.push(text.slice(at, start));
		const stop = Math.min(p.to, to);
		out.push(
			<span key={start} style={{ color: p.color }}>
				{text.slice(start, stop)}
			</span>,
		);
		at = stop;
	}
	if (at < to) out.push(text.slice(at, to));
	return out;
}

/** The command as it ran, in shell colours; a flag stays on one line with its value. */
export function CommandView({
	command,
	shown,
	shell,
}: {
	command: string;
	shown: string;
	shell: boolean;
}) {
	const paint = usePaint(
		shown,
		shell ? { lang: shellLang(shown) } : {},
		useMode(),
	);
	return (
		<Block spec={commandBlock} data={{ command, shell }} testId="step-command">
			{(chrome) => (
				<Region
					chrome={chrome}
					name={shell ? "Command" : "Call"}
					size={sizeOf(shown)}
				>
					<pre className={cn(PRE, "text-text-1")}>
						{shell && <span className="text-text-3 select-none">$ </span>}
						<code>
							{commandPairs(shown).map((p) => (
								<span
									key={p.at}
									className={cn(
										/\S\s\S/.test(p.text) &&
											"inline-block max-w-full whitespace-pre-wrap",
									)}
								>
									{painted(shown, paint, p.at, p.at + p.text.length)}
								</span>
							))}
						</code>
					</pre>
				</Region>
			)}
		</Block>
	);
}

/** A read file's reply numbers its lines (`12\tconst a`); the numbers go to the margin. */
function numbered(text: string): { first: number; code: string } | null {
	const lines = text.replace(/\n$/, "").split("\n");
	const code: string[] = [];
	let first = 0;
	for (const [i, line] of lines.entries()) {
		const m = /^\s*(\d+)(?:\t|\u2192)(.*)$/.exec(line);
		if (!m) return null;
		if (i === 0) first = Number(m[1]);
		else if (Number(m[1]) !== first + i) return null;
		code.push(m[2] as string);
	}
	return { first, code: code.join("\n") };
}

/** Code in its file's colours, with line numbers when they are known. */
function Code({
	text,
	path,
	lang,
	first,
	testId,
}: {
	text: string;
	path?: string;
	lang?: string;
	first?: number;
	testId?: string;
}) {
	const paint = usePaint(text, { path, lang }, useMode());
	if (first === undefined)
		return (
			<pre className={cn(PRE, "text-text-1")} data-testid={testId}>
				{painted(text, paint)}
			</pre>
		);
	let at = 0;
	return (
		<pre className={cn(PRE, "text-text-1")} data-testid={testId}>
			{text.split("\n").map((line, i) => {
				const from = at;
				at += line.length + 1;
				return (
					<Line key={from} mark={String(first + i)}>
						{painted(text, paint, from, from + line.length)}
					</Line>
				);
			})}
		</pre>
	);
}

function Line({
	mark,
	className,
	children,
}: {
	mark: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<span className={cn("flex min-h-[1lh]", className)}>
			<span
				className="w-8 shrink-0 pr-3 text-right text-text-3 tabular-nums select-none"
				data-copy-skip
			>
				{mark}
			</span>
			<span className="min-w-0 flex-1">{children}</span>
		</span>
	);
}

/** An edit's lines in the file's colours, marked by sign and tint. */
export function ChangeView({ text, path }: { text: string; path?: string }) {
	const lines = useMemo(() => text.split("\n"), [text]);
	const code = useMemo(() => lines.map((l) => l.slice(1)).join("\n"), [lines]);
	const paint = usePaint(code, { path }, useMode());
	let at = 0;
	// Drawn here, not in the block: it can redraw alone, and `at` counts once.
	const body = (
		<pre className={cn(PRE, "text-text-1")} data-testid="step-change">
			{lines.map((line) => {
				const from = at;
				// An empty line can come without its leading space; `code` holds it as one all the same.
				const to = from + Math.max(line.length - 1, 0);
				at = to + 1;
				const sign = line[0] ?? " ";
				return (
					<span
						key={from}
						className={cn(
							"flex min-h-[1lh]",
							sign === "+" && "bg-ok/10",
							sign === "-" && "bg-danger/10",
						)}
					>
						<span
							className={cn(
								"w-5 shrink-0 text-center",
								sign === "+" && "text-ok",
								sign === "-" && "text-danger",
							)}
						>
							{sign}
						</span>
						<span className="min-w-0 flex-1">
							{painted(code, paint, from, to)}
						</span>
					</span>
				);
			})}
		</pre>
	);
	return (
		<Block spec={toolChangeBlock} data={{ text }}>
			{(chrome) => (
				<Region chrome={chrome} name="Change" size={sizeOf(text)}>
					{body}
				</Region>
			)}
		</Block>
	);
}

/** A file the step wrote whole: its code, and an HTML one also as the page it makes. */
export function FileView({
	text,
	path,
	name = "New file",
}: {
	text: string;
	path?: string;
	name?: string;
}) {
	return (
		<Block spec={toolChangeBlock} data={{ text }}>
			{(chrome) => (
				<Region chrome={chrome} name={name} size={sizeOf(text)}>
					<Code
						text={text.replace(/\n$/, "")}
						path={path}
						first={1}
						testId="step-change"
					/>
				</Region>
			)}
		</Block>
	);
}

const TAB =
	"rounded-control px-1.5 py-0.5 text-text-3 outline-none hover:text-text-1 aria-pressed:bg-surface-3 aria-pressed:text-text-1 focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11 max-md:min-w-11";

/** An HTML page a step made, drawn as a page; no script in it ever runs. */
export function PageView({ html, title }: { html: string; title: string }) {
	const [code, setCode] = useState(false);
	const page = useMemo(() => drawable(html), [html]);
	return (
		<Block spec={artifactSourceBlock} data={{ html }}>
			{(chrome) => (
				<Region
					chrome={chrome}
					name="Page"
					bare={!code}
					tools={
						<span className="flex items-center gap-0.5">
							{[false, true].map((c) => (
								<button
									key={String(c)}
									type="button"
									aria-pressed={code === c}
									onClick={() => setCode(c)}
									className={TAB}
								>
									{c ? "Code" : "Preview"}
								</button>
							))}
						</span>
					}
				>
					{code ? (
						<Code text={html} lang="html" first={1} testId="step-page-code" />
					) : (
						<PageFrame
							title={title}
							page={page}
							className="h-72"
							testId="step-page"
						/>
					)}
				</Region>
			)}
		</Block>
	);
}

function valueText(v: unknown): string {
	if (typeof v === "string") return v;
	if (Array.isArray(v) && v.every((x) => typeof x !== "object"))
		return v.join(", ");
	return JSON.stringify(v, null, 2);
}

/** What a tool was given: each value under its name, or as sent when it isn't a plain list. */
export function InputView({ text }: { text: string }) {
	const fields = useMemo(() => {
		try {
			const v: unknown = JSON.parse(text);
			if (v && typeof v === "object" && !Array.isArray(v))
				return Object.entries(v);
		} catch {
			// A long input arrives cut, so it no longer parses.
		}
		return null;
	}, [text]);
	return (
		<Block spec={toolInputBlock} data={{ text }}>
			{(chrome) => (
				<Region chrome={chrome} name="Asked with" size={sizeOf(text)}>
					{fields ? (
						<dl
							className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-mono max-md:grid-cols-1"
							data-testid="step-input"
						>
							{fields.map(([k, v]) => (
								<div key={k} className="contents">
									<dt className="text-text-3">{k}</dt>
									<dd className={cn(PRE, "text-text-1")}>{valueText(v)}</dd>
								</div>
							))}
						</dl>
					) : (
						<Code text={text} lang="json" testId="step-input" />
					)}
				</Region>
			)}
		</Block>
	);
}

/** The record keeps the first 4,000 characters of an output and ends a cut one with an ellipsis. */
const keptOnlyStart = (text: string) =>
	text.length > 3000 && text.endsWith("…");

/** One line of JSON, laid out; null for anything else. */
function laidOut(text: string): string | null {
	if (!/^\s*[[{].*[\]}]\s*$/.test(text)) return null;
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		return null;
	}
}

/** What came back: a file as code, JSON laid out, anything else as plain text. */
export function OutputView({
	text,
	path,
	failed,
	cut,
}: {
	text: string;
	/** The file a read step opened. */
	path?: string;
	failed?: boolean;
	/** The rest is still on its way: the lines here are not all of them. */
	cut?: boolean;
}) {
	const file = useMemo(
		() => (failed || !path ? null : numbered(text)),
		[failed, path, text],
	);
	const json = useMemo(() => laidOut(text), [text]);
	const start = !cut && keptOnlyStart(text);
	const data: ToolTextData = { text: file?.code ?? text };
	return (
		<Block spec={failed ? logTailBlock : toolOutputBlock} data={data}>
			{(chrome) => (
				<Region
					chrome={chrome}
					name={failed ? "Error" : file ? "File" : "Output"}
					size={
						cut
							? null
							: start
								? `only the first ${lineCount(text)} lines were kept`
								: sizeOf(text)
					}
					end={failed}
					failed={failed}
				>
					{file ? (
						<Code
							text={file.code}
							path={path}
							first={file.first}
							testId="step-output"
						/>
					) : json ? (
						<Code text={json} lang="json" testId="step-output" />
					) : (
						<pre className={cn(PRE, "text-text-2")} data-testid="step-output">
							{text}
						</pre>
					)}
				</Region>
			)}
		</Block>
	);
}

/** The part a page left out to stay small: opening the step fetches it. */
export function RestOf({ load }: { load: () => Promise<void> }) {
	const [failed, setFailed] = useState(false);
	const latest = useRef(load);
	latest.current = load;
	const go = () => {
		setFailed(false);
		latest.current().catch(() => setFailed(true));
	};
	const first = useRef(go);
	useEffect(() => first.current(), []);
	return failed ? (
		<button
			type="button"
			onClick={go}
			className="min-h-6 self-start text-meta text-text-3 hover:text-text-1 max-md:min-h-11"
			data-testid="show-full-output"
		>
			Couldn't load the rest. Retry
		</button>
	) : (
		<p className="m-0 text-meta text-text-3" role="status">
			Loading the rest…
		</p>
	);
}
