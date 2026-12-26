// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ChipAttrs,
	parseMessageRefId,
	type Quote,
	type ReferenceRef,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import type { ReactNode } from "react";
import { Clamp } from "@/components/kit/Clamp";
import { Hint } from "@/components/shared/Hint";
import {
	useCitedTurn,
	useCitingThread,
} from "@/components/thread/composer/citations";
import { chipView } from "@/components/thread/composer/editor/chip-kinds";
import { chipData, fileChipData, placeReferences } from "@/lib/copy-chip";
import { estimateLines } from "@/lib/estimate-lines";
import { sizeWord } from "@/lib/evidence-files";
import { OWN_LINES } from "@/lib/fold";
import type { AttachmentView } from "@/lib/investigation-events";
import type { MessageSender } from "@/lib/sender";
import { cn } from "@/lib/utils";
import { useFold } from "../fold-state";
import { AppName } from "./Author";

/** A person's message bubble, the same box while it waits and once the agent has it. */
export const OWN_BUBBLE =
	"group/msg relative flex max-w-(--own-w) flex-col gap-0.5 self-end rounded-pool px-3 py-2 text-read";

/** Who wrote the words below it: a connected app links to its page; your own part of a batch says "You". */
export function SenderName({ sender }: { sender: MessageSender }) {
	if (sender.you) return <>You</>;
	return (
		<>
			From{" "}
			{sender.app ? (
				<AppName id={sender.app} name={sender.name} />
			) : (
				sender.name
			)}
		</>
	);
}

/** Your message past about 6 lines shows them and Show more (`FOLD.operator`, #1101 cat 12). */
export function OwnClamp({
	foldKey,
	text,
	children,
}: {
	foldKey: string;
	text: string;
	children: ReactNode;
}) {
	const [open, toggle] = useFold(`own:${foldKey}`);
	return (
		<Clamp
			lines={OWN_LINES}
			over={estimateLines(text, 70) > OWN_LINES}
			open={open}
			onToggle={toggle}
			testId="own-clamp"
		>
			{children}
		</Clamp>
	);
}

/** A sent message: each file and reference where its chip sat (#1101), any other below. */
export function OperatorBody({
	text,
	files,
	quotes = [],
	references = [],
	senders = [],
	here,
	base,
}: {
	text: string;
	files: AttachmentView[];
	quotes?: Quote[];
	references?: ReferenceRef[];
	/** Later senders in a batch, each named where its words start. */
	senders?: MessageSender[];
	/** This transcript's thread: a quote or message from any other one links to its source (#1195). */
	here?: string;
	base: string | null;
}) {
	const page = useCitingThread();
	const at = here ?? page ?? undefined;
	// A picture sits in the text only where words stand on both sides of it; any other is shown whole.
	const placed = files.filter(
		(f) =>
			f.at !== undefined &&
			f.at <= text.length &&
			(!f.mimeType.startsWith("image/") ||
				(!!text.slice(0, f.at).trim() && !!text.slice(f.at).trim())),
	);
	const rest = files.filter((f) => !placed.includes(f));
	const named = placeReferences(text, references);
	const unnamed = references.filter((r) => !named.some((n) => n.ref === r));
	const sent = (r: ReferenceRef) => (
		<SentChip
			key={`${r.kind}:${r.id}`}
			attrs={{ chip: "ref", ref: r }}
			{...(r.kind === "message"
				? { cited: parseMessageRefId(r.id) ?? undefined }
				: {})}
			turnFromRow
		/>
	);
	const marks = [
		...senders.map((s) => ({
			at: s.at,
			end: s.at,
			node: (
				<span key={`from-${s.at}`} className="block text-meta text-text-3">
					<SenderName sender={s} />
				</span>
			),
		})),
		...placed.map((f) => ({
			at: f.at ?? 0,
			end: f.at ?? 0,
			node: <InlineFile key={f.id} file={f} base={base} />,
		})),
		...named.map((n) => ({ at: n.at, end: n.end, node: sent(n.ref) })),
	].sort((a, b) => a.at - b.at);
	const pieces: ReactNode[] = [];
	let from = 0;
	for (const m of marks) {
		if (m.at > from) pieces.push(text.slice(from, m.at));
		pieces.push(m.node);
		from = Math.max(from, m.end);
	}
	if (from < text.length) pieces.push(text.slice(from));
	return (
		<>
			{quotes.map((q) => (
				<SentChip
					key={`${q.source.threadId}:${q.source.seq ?? ""}:${q.text.slice(0, 64)}`}
					attrs={{ chip: "quote", quote: q, cut: false }}
					full={q.text}
					{...(at && q.source.threadId !== at
						? {
								cited: {
									threadId: q.source.threadId,
									key: q.source.key,
									turn: q.source.turn,
								},
							}
						: {})}
				/>
			))}
			{(text.trim() !== "" || marks.length > 0) && (
				<p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
					{pieces}
				</p>
			)}
			{unnamed.length > 0 && (
				<span className="flex flex-wrap gap-1">{unnamed.map(sent)}</span>
			)}
			{rest.length > 0 && base && <Attachments base={base} files={rest} />}
		</>
	);
}

/** A quote or reference the message carried, drawn as its composer chip was (chip-kinds.tsx). */
function SentChip({
	attrs,
	full,
	cited,
	turnFromRow,
}: {
	attrs: ChipAttrs;
	full?: string;
	/** Cited from another thread (#1195): the chip opens it at the message. */
	cited?: { threadId: string; key?: string; turn?: number };
	/** A `#` message carries no turn of its own: the stored citation has it. */
	turnFromRow?: boolean;
}) {
	const stored = useCitedTurn(cited?.threadId ?? "", cited?.key ?? "");
	const turn = cited?.turn ?? (turnFromRow ? stored : undefined);
	const view = chipView(attrs);
	const Icon = view.icon(attrs) ?? FileText;
	const label = (full ?? view.label(attrs)).slice(0, 300);
	const body = (
		<>
			<Icon className="size-3.5 shrink-0 text-text-3" aria-hidden />
			<span className="truncate">{view.label(attrs)}</span>
			{cited && turn && (
				<span className="shrink-0 text-text-2">turn {turn}</span>
			)}
		</>
	);
	const look =
		"mx-px inline-flex h-6 max-w-full min-w-0 items-center gap-1 self-start rounded-control bg-surface-4 px-1.5 align-middle text-meta text-text-2";
	return (
		<Hint label={cited ? `From another thread: ${label}` : label}>
			{cited ? (
				<Link
					to="/threads/$id"
					params={{ id: cited.threadId }}
					{...(cited.key ? { hash: `item-${cited.key}` } : {})}
					className={cn(look, "hover:text-text-1")}
					data-testid={`transcript-sent-${attrs.chip}`}
					{...chipData(attrs)}
					data-cited
				>
					{body}
				</Link>
			) : (
				<span
					className={look}
					data-testid={`transcript-sent-${attrs.chip}`}
					{...chipData(attrs)}
				>
					{body}
				</span>
			)}
		</Hint>
	);
}

/** A file inside a sent message's text: the composer's chip, opening the stored file. */
function InlineFile({
	file: f,
	base,
}: {
	file: AttachmentView;
	base: string | null;
}) {
	const href = base ? `${base}/${f.id}` : undefined;
	const image = f.mimeType.startsWith("image/");
	return (
		<Hint label={f.name} meta={sizeWord(f.size)}>
			<a
				href={href}
				{...(image
					? { target: "_blank", rel: "noreferrer" }
					: { download: f.name })}
				className="mx-px inline-flex h-6 max-w-64 items-center gap-1 rounded-control bg-surface-4 px-1.5 align-middle text-meta text-text-1 hover:bg-surface-3"
				data-testid="transcript-inline-file"
				{...fileChipData(f)}
			>
				{image && href ? (
					<img
						src={href}
						alt=""
						className="size-5 rounded-[4px] object-cover"
					/>
				) : (
					<FileText className="size-3.5 shrink-0 text-text-3" aria-hidden />
				)}
				<span className="truncate">{f.name}</span>
			</a>
		</Hint>
	);
}

const THUMB = { height: 64, width: 160 };

/** A picture's width at the thumbnail's height, so its place is there before its bytes are. */
const thumbWidth = ({ width, height }: AttachmentView) =>
	width && height
		? {
				width: Math.round(
					Math.min(THUMB.width, Math.max(24, (THUMB.height * width) / height)),
				),
			}
		: undefined;

/** Thumbnails for images, a file chip for text, each opening the stored file. */
function Attachments({
	base,
	files,
}: {
	base: string;
	files: AttachmentView[];
}) {
	return (
		<div
			className="mt-1 flex flex-wrap gap-2 first:mt-0"
			data-testid="transcript-attachments"
		>
			{files.map((f) => {
				const href = `${base}/${f.id}`;
				return f.mimeType.startsWith("image/") ? (
					<a key={f.id} href={href} target="_blank" rel="noreferrer">
						<img
							src={href}
							alt={f.name}
							style={thumbWidth(f)}
							className="h-16 max-w-40 rounded-[var(--radius-control)] bg-surface-4 object-cover"
						/>
					</a>
				) : (
					<a
						key={f.id}
						href={href}
						download={f.name}
						{...fileChipData(f)}
						className="inline-flex h-7 max-w-56 items-center gap-1.5 rounded-[var(--radius-control)] bg-surface-2 px-2 text-meta text-text-1 hover:bg-surface-4"
					>
						<FileText className="size-3.5 shrink-0 text-text-3" />
						<span className="truncate">{f.name}</span>
					</a>
				);
			})}
		</div>
	);
}
