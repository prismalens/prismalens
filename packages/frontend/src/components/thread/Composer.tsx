// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ACCESS_LEVELS,
	type AccessLevel,
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	type ChipAttrs,
	type ComposerDoc,
	type ComposerInline,
	type ComposerScope,
	DRAFT_PASTE_MAX_CHARS,
	DRAFT_TEXT_MAX_CHARS,
	docParts,
	docText,
	dropCommand,
	emptyDoc,
	type HarnessStatus,
	isEmptyDoc,
	type ReferenceHit,
	sameDoc,
	scopeThreadId,
	shouldFoldPaste,
	textDoc,
} from "@prismalens/contracts";
import type { SharedRevisionEvent } from "@prismalens/contracts/schemas";
import { Link } from "@tanstack/react-router";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import {
	CircleAlert,
	GitBranch,
	Paperclip,
	Play,
	Plus,
	Repeat,
	Square,
	X,
} from "lucide-react";
import {
	type CSSProperties,
	type MutableRefObject,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { AgentControl } from "@/components/agent/AgentControl";
import {
	PromptInput,
	PromptInputBody,
	PromptInputButton,
	PromptInputFooter,
	PromptInputSubmit,
	PromptInputTools,
} from "@/components/ai/prompt-input";
import { isMenuKey } from "@/components/kit/Menu";
import { Surface } from "@/components/kit/Surface";
import { Hint } from "@/components/shared/Hint";
import { Ring } from "@/components/shared/Ring";
import {
	dropStandInText,
	STAND_IN_FIELD,
	standInEntered,
	standInHadFocus,
	standInText,
} from "@/components/thread/ComposerStandIn";
import { Button } from "@/components/ui/button";
import { useToastClearance } from "@/components/ui/toast-clearance";
import { ComposerUsageRing } from "@/components/usage/UsageLimitsPanel";
import {
	readStored,
	usePersistedState,
	writeStored,
} from "@/hooks/use-persisted-state";
import { levelHeld, levelsOffered } from "@/lib/access-levels";
import { agentFacts as factsOf } from "@/lib/agent-facts";
import { ratingNotice } from "@/lib/agent-rating";
import { useCompactThread } from "@/lib/api/hooks/use-investigations-orpc";
import {
	useComposerClient,
	useHitStatuses,
	useReferenceSearch,
	useReferenceUse,
	useResolveLinks,
} from "@/lib/api/hooks/use-references-orpc";
import {
	attachRefusal,
	downscaleImage,
	uploadThreadAttachment,
} from "@/lib/attachments";
import { coarsePointer } from "@/lib/coarse-pointer";
import { takeComposeText } from "@/lib/compose-pending";
import {
	composerKeyAction,
	composerKeyOf,
	type ComposerMode as KeyMode,
	plainBoxSend,
	talksToSession,
} from "@/lib/composer-keys";
import {
	type EnvelopeAttachment,
	envelopeOf,
	type SendEnvelope,
	type SendReceipt,
	type SendResult,
} from "@/lib/composer-send";
import { openContextMeter } from "@/lib/context-meter";
import { getErrorMessage } from "@/lib/get-error-message";
import { whenIdle } from "@/lib/lazy";
import type { LineWords } from "@/lib/line-words";
import type { MessageDoc } from "@/lib/message-doc";
import { randomId } from "@/lib/random-id";
import { textProblem } from "@/lib/send-problems";
import { matches as matchesShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useAskTab } from "./composer/ask-tab";
import {
	ComposerMenu,
	groupHits,
	menuRows,
	optionId,
} from "./composer/ComposerMenu";
import {
	type ContextChoice,
	ContextControl,
	contextAlternative,
} from "./composer/ContextControl";
import { ConflictLine } from "./composer/chips";
import { menuResult } from "./composer/commands";
import {
	type AskDockState,
	DockLeadProvider,
	dockLead,
	leadVariant,
} from "./composer/dock-lead";
import {
	draftFileBytes,
	dropFile,
	keepFile,
	keepSentFiles,
	keptFile,
	type PendingFile,
	sentFileBytes,
} from "./composer/draft-store";
import { chipAttrs } from "./composer/editor/chip-attrs";
import {
	CHIP_EXPAND_EVENT,
	CHIP_OPEN_EVENT,
	ChipContext,
	type ChipContextValue,
	type ChipFile,
} from "./composer/editor/chip-context";
import type { DocTrigger } from "./composer/editor/commands";
import {
	type EditorKit,
	editorKit,
	isEditorKitLoaded,
	loadEditorKit,
} from "./composer/editor/load-kit";
import {
	addOutside,
	appendText,
	filesOnly,
	type OutsideItem,
	otherCommand,
} from "./composer/outside";
import {
	dropHeld,
	heldForThread,
	type NewThreadSeed,
	onQuote,
	onReference,
	openNewThread,
} from "./composer/quote";
import { SEND_FACE, type SendFace } from "./composer/send-face";
import { useComposerDraft } from "./composer/use-composer-draft";
import { useSharedSetLine } from "./use-shared-set-line";

/** What the box holds now, for a page that reads it without sending (a handoff). */
export interface ComposerSend {
	text: string;
	files: File[];
}

/** A send's answer: the box clears only on `sent` (lib/composer-send.ts). */
export type ComposerReply = SendResult | SendReceipt;

/** Chosen beside the text by a lane (quotes, references, the saved draft); merged into each send. */
export type EnvelopeExtras = Partial<
	Pick<SendEnvelope, "quotes" | "references" | "draftScope" | "draftRev">
>;

/** What the one action button does: Send, Stop while the agent works, Resume a cut-off run. */
export type ComposerState = "ready" | "live" | "interrupted";

export interface ComposerChoice {
	harness: HarnessStatus | undefined;
	model: string;
	effort: string | null;
	accessLevel: AccessLevel;
	/** Fast as picked; null or absent leaves it to the agent. */
	fast?: boolean | null;
	/** The agent and model a thread recorded, named before the agent list loads. */
	recorded?: { agent: string; model?: string | null };
}

/** A page's own `/` action; the menu also holds app commands and the agent's advertised ones (#1024). */
export interface SlashCommand {
	id: string;
	label: string;
	/** One quiet line: what it does and where the result goes. */
	detail?: string;
	/** `args`: the text after the command, or null when there is none. */
	run: (args: string | null) => void;
}

/** What Send does when the box can do more than one thing, shown above the box. */
export interface ComposerMode {
	id: string;
	label: string;
	/** Back to the box's first way to send; absent when this is it. */
	onClear?: () => void;
}

/** One thing the box's Send can do: Ask, Investigate, Note, Continue Run 2, Message. */
export interface ComposerAction {
	id: string;
	label: string;
	/** One line: what happens and where the result goes. */
	detail: string;
	/** Send does nothing on an empty box. */
	needsText: boolean;
}

/**
 * A box with several actions shows the current one above it and offers the rest
 * under `/` (#1020); with one action, the placeholder says what Send does.
 */
export function actionProps(
	actions: ComposerAction[],
	value: string,
	onAction: (id: string) => void,
): Pick<ComposerProps, "mode" | "slash" | "emptySend" | "sendLabel"> {
	const current = actions.find((a) => a.id === value) ?? actions[0];
	const first = actions[0];
	if (!current || !first) return {};
	const base = {
		emptySend: !current.needsText,
		sendLabel: current.label,
	};
	if (actions.length < 2) return base;
	return {
		...base,
		mode: {
			id: current.id,
			label: current.label,
			...(current.id !== first.id ? { onClear: () => onAction(first.id) } : {}),
		},
		slash: actions
			.filter((a) => a.id !== current.id)
			.map((a) => ({
				id: a.id,
				label: a.label,
				detail: a.detail,
				run: () => onAction(a.id),
			})),
	};
}

/** The thread's waiting messages, as Send sees them. */
export interface ComposerLine {
	face: SendFace;
	/** What Enter and Ctrl+Enter do with the words in the box. */
	note?: string;
	/** What Ctrl+Enter does; absent when it does the same as Enter. */
	nowLabel?: string;
	/** The two above for a box that holds a picture, and for one that holds a command, where they differ. */
	withPictures?: LineWords;
	asCommand?: LineWords;
	/** Ctrl+Enter on an empty box: the first waiting message goes. */
	onEmptyNow?: () => void;
}

/** The field edits a waiting message where it stands: no box, no controls, the draft left alone. */
export interface ComposerEditing extends MessageDoc {
	onChange: (env: SendEnvelope) => void;
	onCancel: () => void;
}

/** After the box empties, a second Ctrl+Enter this soon was meant for the message that just left. */
const EMPTY_GUARD_MS = 1000;
/** A key pressed this lately: the person is in the middle of a message. */
const WRITING_MS = 3_000;

export interface ComposerProps {
	state: ComposerState;
	/** Absent where nothing can wait: Send is Send. */
	line?: ComposerLine;
	editing?: ComposerEditing;
	onSend: (
		envelope: SendEnvelope,
		now: boolean,
	) => Promise<ComposerReply> | ComposerReply;
	/** Declines a docked ask with this envelope's words; the box clears as after a send. */
	onDeclineAsk?: (
		askId: string,
		envelope: SendEnvelope,
	) => Promise<ComposerReply>;
	/** Merged into every envelope this box sends. */
	extras?: EnvelopeExtras;
	/** The page's footer slot, under the box. */
	footer?: ReactNode;
	/** Warn in the footer when the agent's usage window is near or at its limit (#1101). */
	usageRing?: boolean;
	/** Tokens the thread carries: the footer's Keep or Compact control (sheet §10). */
	context?: ContextChoice | null;
	onStop?: () => void;
	stopping?: boolean;
	onResume?: () => void;
	resuming?: boolean;
	placeholder: string;
	choice: ComposerChoice;
	onChoice: (next: Partial<ComposerChoice> & { harnessId?: HarnessId }) => void;
	/** A turn is running: the chips show its agent and level, read-only, until it ends. */
	locked?: boolean;
	/** The branch a new thread starts from, above the box; a follow-up's is in the status box. */
	branch?: string | null;
	/** The agent's asks, docked on the box. */
	dock?: ReactNode;
	/** A stop's strip, attached to the box's top edge (sheet §10). */
	strip?: ReactNode;
	/** The session boundary the next send crosses, such as a model switch (#1166). */
	nextSession?: string | null;
	/** The longer account of `nextSession`, on its hover. */
	nextSessionDetail?: string | null;
	/** The run's events, for the PrismaLens set's line while unlocked with no `nextSession` (#1180 §3.3). */
	sharedEvents?: readonly SharedRevisionEvent[] | null;
	/** Why nothing can be sent now. */
	blockedReason?: string | null;
	/** The picked agent is that reason, so the agent control stays open to pick another. */
	blockedByAgent?: boolean;
	/** A dock above already says why and offers the fix: the box only greys out. */
	blockedQuiet?: boolean;
	autoFocus?: boolean;
	/** A row above the box: a new thread's subject and agent chips. */
	top?: ReactNode;
	/** Quiet controls after Attach, such as a new thread's subject picker. */
	tools?: ReactNode;
	/** What `/` offers; the text typed after it narrows the list. */
	slash?: SlashCommand[];
	/** What Send does now, when the box can do more than one thing. */
	mode?: ComposerMode;
	/** The text, when the page keeps it (a draft survives a remount). */
	text?: string;
	onText?: (text: string) => void;
	/** What the page adds to the box: each joins what is there, once, in `id` order. */
	outside?: OutsideItem[];
	/** The box has taken every item up to this `id`. */
	onOutside?: (last: number) => void;
	/** Files a prefilled draft starts with, and each change to them. */
	initialFiles?: File[];
	onFilesChange?: (files: File[]) => void;
	/** Kept current with what is in the box. */
	boxRef?: MutableRefObject<ComposerSend | null>;
	/** Sends what is in the box, for a page's own answer to a refused send. */
	sendRef?: MutableRefObject<(() => Promise<void>) | null>;
	/** Access is shown read-only with this reason; the agent chips stay live. */
	accessHint?: string;
	scheduled?: boolean;
	/** The message goes to no agent (a note): no agent chips. */
	agentless?: boolean;
	noRun?: boolean;
	/** Send works on an empty box (an investigation's brief is optional). */
	emptySend?: boolean;
	sendLabel?: string;
	/** The run cannot take a message: one way on instead of the box, with the server's reason. */
	ended?: { onNewRun: () => void; onRecheck?: () => void; reason?: string };
	/** A line under the box that leaves it usable. */
	notice?: string;
	/** Send waits, e.g. on a handoff preview. */
	holdSend?: boolean;
	/** The reads a send needs: Enter while any loads goes once all are here; any that failed drops it for good. */
	sendNeeds?: { loading: boolean; failed: boolean };
	pending?: boolean;
	/** A message the run ended before taking; its words stay in the transcript. */
	undeliverable?: string | null;
	/** Lines above the box: where the result goes. */
	above?: ReactNode;
	/** A new conversation's box floats in the middle of the page. */
	floating?: boolean;
	/** The box takes no files (a schedule's saved text): no attach, no pasted files. */
	noFiles?: boolean;
	/** A quick question (an empty page's helper): the model alone, effort and mode as set. */
	lean?: boolean;
	/** Beside Send: save this text as a schedule instead (#1020). */
	onRepeat?: (text: string) => void;
	/** Each change focuses the box with the caret at the end, e.g. after a quote fills it. */
	focusSignal?: number;
	/** Where the draft is kept (#1024); absent or null keeps none. */
	scope?: ComposerScope | null;
	/** What a new thread's box starts with: a quote, a linked thread. */
	seed?: NewThreadSeed | null;
	/** The thread's own user messages, newest first: Up recalls them after this browser's sends. */
	recallable?: readonly string[];
}

/** This browser's sends first, then the thread's messages it never sent here (a restored thread). */
export function recallList(
	stored: readonly StoredSent[],
	recallable: readonly string[] = [],
): ComposerDoc[] {
	const docs = stored.map(sentDoc);
	const seen = new Set(docs.map((d) => docText(d).trim()));
	for (const t of recallable) {
		const text = t.trim();
		if (!text || seen.has(text)) continue;
		seen.add(text);
		docs.push(textDoc(text));
	}
	return docs;
}

const NO_HISTORY: StoredSent[] = [];

/** A sent message as Up recalls it: a document, or the plain text an older build kept. */
type StoredSent = ComposerDoc | string;
const sentDoc = (s: StoredSent): ComposerDoc =>
	typeof s === "string" ? textDoc(s) : s;

/** This tab's copies of recently sent files; IndexedDB keeps them past a close (#1101). */
const sentFiles = new Map<string, File>();
const SENT_FILES_KEPT = 30;
function rememberFile(key: string, file: File) {
	sentFiles.set(key, file);
	while (sentFiles.size > SENT_FILES_KEPT) {
		const oldest = sentFiles.keys().next().value;
		if (oldest === undefined) break;
		sentFiles.delete(oldest);
	}
}
const sentFile = (key: string) => sentFiles.get(key) ?? null;

const without = (id: string) => (h: ReadonlySet<string>) => {
	const next = new Set(h);
	next.delete(id);
	return next;
};

const release = (list: Iterable<ChipFile>) => {
	for (const f of Array.from(list))
		if (f.preview) URL.revokeObjectURL(f.preview);
};

const chipFile = (file: File): ChipFile => ({
	file,
	...(file.type.startsWith("image/")
		? { preview: URL.createObjectURL(file) }
		: {}),
});

const fileAttrs = (key: string, file: File, pasted?: string) => ({
	chip: "file" as const,
	key,
	name: pasted !== undefined ? "pasted-text.txt" : file.name,
	type: file.type,
	size: file.size,
	...(pasted !== undefined ? { pasted } : {}),
});

const docHasFile = (doc: ComposerDoc, key: string) =>
	docParts(doc).files.some((f) => f.key === key);

/** The editor's document in the contract's shape: text, line breaks and chips. */
function readDoc(node: PMNode): ComposerDoc {
	const content: ComposerDoc["content"] = [];
	node.forEach((p) => {
		const inline: ComposerInline[] = [];
		p.forEach((n) => {
			if (n.isText && n.text) inline.push({ type: "text", text: n.text });
			else if (n.type.name === "hardBreak") inline.push({ type: "hardBreak" });
			else if (n.type.name === "chip") {
				const attrs = chipAttrs(n.attrs);
				if (attrs) inline.push({ type: "chip", attrs });
			}
		});
		content.push({
			type: "paragraph",
			...(inline.length ? { content: inline } : {}),
		});
	});
	return content.length ? { type: "doc", content } : emptyDoc();
}

const seedChips = (seed: NewThreadSeed | null | undefined): ChipAttrs[] => [
	...(seed?.quotes ?? []).map((q) => ({
		chip: "quote" as const,
		quote: q.quote,
		cut: q.cut,
	})),
	...(seed?.references ?? []).map((ref) => ({ chip: "ref" as const, ref })),
];

/** What a fresh box shows: the seed's chips, then the page's kept text. */
function startDoc(
	seed: NewThreadSeed | null | undefined,
	text: string | undefined,
): ComposerDoc {
	return withSeed(textDoc(text ?? ""), seed ?? null);
}

/** A restored draft keeps the chips the box was opened with that it lacks. */
function withSeed(doc: ComposerDoc, seed: NewThreadSeed | null): ComposerDoc {
	const have = docParts(doc);
	const chips = seedChips(seed).filter((c) =>
		c.chip === "ref"
			? !have.references.some((r) => r.kind === c.ref.kind && r.id === c.ref.id)
			: c.chip === "quote"
				? !have.quotes.some((q) => q.text === c.quote.text)
				: true,
	);
	if (!chips.length) return doc;
	const [first, ...rest] = doc.content;
	const lead: ComposerInline[] = chips.flatMap((attrs) => [
		{ type: "chip" as const, attrs },
		{ type: "text" as const, text: " " },
	]);
	return {
		type: "doc",
		content: [
			{ type: "paragraph", content: [...lead, ...(first?.content ?? [])] },
			...rest,
		],
	};
}

/**
 * Shift+Tab cycles permission in the box instead of moving focus back, so the way out
 * is said wherever the key is (#1101 category 6 item 5; WCAG 2.1.2).
 */
export const FOCUS_BACK = "Esc, then Shift+Tab to move focus back.";

/** Why a live run's agent, model, effort and permission cannot change until its turn ends. */
const KEPT = "The agent is working. Change it when the turn ends.";

const URL_ONLY = /^https?:\/\/\S+$/;
/** Sent messages Up recalls in an empty box (#1024). */
const HISTORY_SIZE = 10;
const SENT_ANYWHERE = "pl.sent.any";

/** The host a hint names when a pasted link has no matching connection. */
function connectHint(url: string): string {
	const host = (() => {
		try {
			return new URL(url).hostname;
		} catch {
			return "";
		}
	})();
	if (host === "github.com") return "Connect GitHub to preview";
	if (host === "gitlab.com") return "Connect GitLab to preview";
	if (host === "bitbucket.org") return "Connect Bitbucket to preview";
	return "Connect a git host to preview";
}

/**
 * The one composer (#1020, #1024, #1101): above the box what the thread is about;
 * inside it an editor whose chips (files, pastes, quotes, references, a command) sit
 * in the text where they were added, with undo; under it the agent's run choices.
 * The draft is a versioned document that survives reloads and other devices.
 */
/** What the next send does, in five words; a tap or Enter opens the detail, for every input (#1166). */
function NextSessionLine({
	line,
	detail,
}: {
	line: string;
	detail?: string | null;
}) {
	const [open, setOpen] = useState(false);
	return (
		<div className="mx-3 flex flex-col pb-1 text-meta text-text-3">
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={detail ? open : undefined}
				disabled={!detail}
				className="self-start text-left [overflow-wrap:anywhere]"
				data-testid="composer-next-session"
			>
				{line}
			</button>
			{open && detail ? (
				<p data-testid="composer-next-session-detail">{detail}</p>
			) : null}
		</div>
	);
}

const NO_EVENTS: readonly SharedRevisionEvent[] = [];
const NO_BOX = { current: null };

export function Composer({
	state,
	line: given,
	editing,
	onSend,
	onDeclineAsk,
	extras,
	footer,
	usageRing = false,
	context,
	onStop,
	stopping,
	onResume,
	resuming,
	placeholder,
	choice,
	onChoice,
	locked,
	branch,
	dock,
	strip,
	nextSession: otherSession,
	nextSessionDetail: otherDetail,
	sharedEvents,
	blockedReason,
	blockedByAgent,
	blockedQuiet,
	autoFocus,
	top,
	slash,
	mode,
	text: keptText,
	onText,
	outside,
	onOutside,
	initialFiles,
	onFilesChange,
	boxRef,
	sendRef,
	accessHint,
	scheduled,
	agentless,
	noRun,
	emptySend,
	sendLabel = "Send",
	ended,
	notice,
	holdSend,
	sendNeeds,
	pending,
	undeliverable,
	above,
	floating,
	noFiles,
	lean,
	tools,
	onRepeat,
	focusSignal,
	scope: givenScope,
	seed,
	recallable,
}: ComposerProps) {
	const owed = !!sharedEvents && !locked && !otherSession;
	const shared = useSharedSetLine(
		owed ? sharedEvents : NO_EVENTS,
		owed ? choice.recorded?.agent : null,
	);
	const nextSession = otherSession ?? shared?.line ?? null;
	const nextSessionDetail = otherSession ? otherDetail : shared?.detail;
	// Only the thread page's follow-up box (locked) reads the address; a dialog's box keeps nothing.
	const scope = givenScope ?? null;
	const threadId = scope ? scopeThreadId(scope) : null;
	const [files, setFiles] = useState<ReadonlyMap<string, ChipFile>>(
		() => new Map(),
	);
	// Quotes another thread sent here while this box was closed (#1195) join it like a seed.
	const [opened] = useState(() => {
		const held = heldForThread(threadId);
		return held.length
			? {
					...(seed ?? { references: [] }),
					quotes: [...(seed?.quotes ?? []), ...held],
				}
			: (seed ?? null);
	});
	useEffect(() => {
		if (threadId) dropHeld(threadId);
	}, [threadId]);
	const [start] = useState(() => {
		if (editing) return { doc: editing.doc, typed: "", entered: null };
		const typed = keptText ? "" : standInText();
		const doc = startDoc(opened, keptText || typed || undefined);
		// Enter in the page's stand-in sends only what was on screen there: not a quote or kept text.
		const entered =
			typed && sameDoc(doc, textDoc(typed)) ? standInEntered() : null;
		return { doc, typed, entered };
	});
	useLayoutEffect(() => {
		if (start.typed) dropStandInText();
	}, [start]);
	const [doc, showDoc] = useState<ComposerDoc>(start.doc);
	const seeded = useRef(opened);
	// What the box holds this instant. The render's `doc` can trail it by a keystroke, and a restore
	// that read that one would wipe the letters, so every change to the box goes through `setDoc`.
	const docNow = useRef(doc);
	const emptiedAt = useRef(0);
	const setDoc = useCallback((next: ComposerDoc) => {
		if (isEmptyDoc(next) && !isEmptyDoc(docNow.current))
			emptiedAt.current = Date.now();
		docNow.current = next;
		showDoc(next);
	}, []);
	const [refusal, setRefusal] = useState<string | null>(null);
	const [hint, setHint] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	// Compact is a choice for the next send only; a new thread starts on Keep.
	const [compactNext, setCompactNext] = useState(false);
	const [compactFor, setCompactFor] = useState(scope);
	if (compactFor !== scope) {
		setCompactFor(scope);
		setCompactNext(false);
	}
	const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
	const [trigger, setTrigger] = useState<DocTrigger | null>(null);
	const [dismissed, setDismissed] = useState<{
		from: number;
		query: string;
	} | null>(null);
	const [active, setActive] = useState(0);
	const historyKey = `pl.sent.${scope ?? "none"}`;
	const [stored, setHistory] = usePersistedState<StoredSent[]>(
		historyKey,
		NO_HISTORY,
	);
	// A box with no thread recalls what was last sent from any box (#1101 7 row 13).
	const [anywhere, setAnywhere] = usePersistedState<StoredSent[]>(
		SENT_ANYWHERE,
		NO_HISTORY,
	);
	const history = useMemo(
		() =>
			recallList(
				threadId
					? stored
					: [
							...stored,
							...anywhere.filter(
								(a) => !stored.some((x) => sameDoc(sentDoc(x), sentDoc(a))),
							),
						],
				recallable,
			),
		[stored, anywhere, recallable, threadId],
	);
	/** Up and Down through sent messages: where we are, and the draft to come back to. */
	const recall = useRef<{ at: number; draft: ComposerDoc } | null>(null);
	const picker = useRef<HTMLInputElement>(null);
	const root = useRef<HTMLDivElement>(null);
	useToastClearance(editing ? NO_BOX : root);
	const keysId = useId();
	const rawPaste = useRef(false);
	const client = useComposerClient();
	const compact = useCompactThread(client);
	const resolve = useResolveLinks(client);
	const use = useReferenceUse(client);
	const live = state === "live";
	const keyMode: KeyMode = live
		? "live"
		: state === "interrupted"
			? "resume"
			: given && given.face !== "send"
				? "continue"
				: "draft";
	const blocked = !!blockedReason;
	const parts = useMemo(() => docParts(doc), [doc]);
	const command = parts.command;
	const hasText = !!parts.text;
	const line = given && {
		...given,
		...(given.withPictures &&
		parts.files.some((f) => f.type.startsWith("image/"))
			? given.withPictures
			: command || parts.text.trimStart().startsWith("/")
				? given.asCommand
				: null),
	};
	const [askWaiting, setAskWaiting] = useState(false);
	const [askDock, setAskDock] = useState<AskDockState | null>(null);
	const askShown = !!askDock?.fold;
	// Pressed or focused since the ask came. It stays so when focus moves on, or the ask's own
	// buttons would shift under the pointer.
	const [boxUsed, setBoxUsed] = useState(false);
	const askHeld = !!askDock?.held;
	// biome-ignore lint/correctness/useExhaustiveDependencies: each ask's coming and going starts anew, an answered one's moment aside.
	useEffect(() => {
		if (!askHeld) setBoxUsed(false);
	}, [askShown, askHeld]);
	const wordsSeen = useRef(doc);
	useEffect(() => {
		if (wordsSeen.current === doc) return;
		wordsSeen.current = doc;
		// Sending empties the box: only new words ask for the card's room.
		if (askHeld && !isEmptyDoc(doc)) askDock?.fold?.();
	}, [doc, askHeld, askDock]);
	const onBoxUse = (e: { type: string; target: EventTarget }) => {
		// Focus comes here by itself as a card is answered; that is no use of the box.
		if (askHeld && e.type === "focus") return;
		if ((e.target as Element).closest('[data-testid="composer-editor"]'))
			setBoxUsed(true);
	};
	const toAsk = useAskTab(root);
	// The message draft set aside while the box holds the own answer to a question.
	const [aside, setAside] = useState<ComposerDoc | null>(null);
	const answering = aside !== null;
	const ownKey = askDock?.own?.key;
	const pressedAt = useRef(0);
	const lead = dockLead(askWaiting, hasText && !answering);
	const keptFiles = parts.files.flatMap((f, i) => {
		const got = !f.refusal && files.get(f.key);
		return got
			? [{ key: f.key, file: got.file, at: parts.fileAt[i] ?? 0 }]
			: [];
	});
	const uploads = editing?.uploads;
	const outgoing = parts.files.flatMap((f, i) => {
		const file: EnvelopeAttachment | undefined | false =
			!f.refusal && (files.get(f.key)?.file ?? uploads?.get(f.key));
		return file ? [{ file, at: parts.fileAt[i] ?? 0 }] : [];
	});
	const hasChips =
		outgoing.length > 0 ||
		parts.quotes.length > 0 ||
		parts.references.length > 0;
	// A deferred draft stays locked while it is unchanged; editing it makes a new send.
	const filled = hasText || hasChips || !!command;
	const draftId = JSON.stringify(doc);
	const busy = sending || held.has(draftId) || !!pending;
	const sendable = !busy && !blocked && !holdSend && (filled || !!emptySend);
	// The Enter that waits for the page: only for this box as it was, so an edit drops it.
	const [queued, setQueued] = useState<{
		scope: ComposerScope | null;
		draftId: string;
		now: boolean;
		/** Pressed before this box existed, so the saved draft was not on screen yet either. */
		beforeDraft?: boolean;
	} | null>(() =>
		start.entered && scope
			? {
					scope,
					draftId,
					now: start.entered.now && talksToSession(keyMode),
					beforeDraft: true,
				}
			: null,
	);
	const queuedHolds = queued?.scope === scope && queued.draftId === draftId;
	const { harness } = choice;
	const rating = live || agentless || noRun ? null : ratingNotice(harness);
	// A footer choice that can't change now says why, an open ask included (#1101 6 item 4).
	// The agent picked is why nothing sends: another one can still be picked.
	const lockedWhy = locked
		? KEPT
		: blocked && !blockedByAgent
			? (blockedReason ?? null)
			: null;
	const facts = harness ? HARNESS_REGISTRY[harness.id as HarnessId] : undefined;
	const agentLabel = harness?.label ?? "The agent";
	const agentFacts = {
		label: agentLabel,
		images:
			harness?.checked?.outcome === "answers-acp"
				? harness.checked.images
				: null,
	};

	// The menu opens upward, so it gets the room between the box and the window's top.
	const menuAnchor = useRef<HTMLDivElement>(null);
	const [menuRoom, setMenuRoom] = useState(288);
	useLayoutEffect(() => {
		if (!trigger) return;
		const top = menuAnchor.current?.getBoundingClientRect().top ?? 300;
		setMenuRoom(Math.max(120, Math.min(288, Math.floor(top - 16))));
	}, [trigger]);
	// Esc dismisses one trigger; once it is gone, a new one at the same spot opens again (#1101 6.1).
	// Editing the query after Esc reopens it too.
	const stillDismissed =
		!!dismissed &&
		trigger?.from === dismissed.from &&
		trigger.query === dismissed.query;
	if (dismissed && !stillDismissed) setDismissed(null);
	// The menu: a trigger at the caret, searched as typed; Esc dismisses that trigger only.
	const menuOpen =
		!!trigger &&
		!stillDismissed &&
		!blocked &&
		!(trigger.trigger === "/" && (command || editing));
	const search = useReferenceSearch(
		menuOpen && trigger
			? {
					q: trigger.query,
					trigger: trigger.trigger,
					limit: 20,
					...(threadId
						? { threadId }
						: scope
							? {
									scope,
									...(harness ? { harness: harness.id as HarnessId } : {}),
								}
							: harness
								? { harness: harness.id as HarnessId }
								: {}),
				}
			: null,
		client,
	);
	const result =
		menuOpen && trigger ? menuResult(search.data, trigger, slash) : undefined;
	const groups =
		result && trigger
			? groupHits(result.hits, trigger.trigger, trigger.query)
			: [];
	const rows = menuRows(groups);
	const hitStatuses = useHitStatuses(
		rows.flatMap((h) => (h.ref.kind === "thread" ? [h.ref.id] : [])),
		client,
	).data?.statuses;
	const activeRow = Math.min(active, Math.max(0, rows.length - 1));

	const placeholderNow = useRef(placeholder);
	placeholderNow.current = placeholder;
	const keys = useRef<
		(view: EditorView, e: globalThis.KeyboardEvent) => boolean
	>(() => false);
	const pasted = useRef<
		(view: EditorView, e: globalThis.ClipboardEvent) => boolean
	>(() => false);
	const dropped = useRef<
		(view: EditorView, e: DragEvent, moved: boolean) => boolean
	>(() => false);
	// The editor attaches when its code lands; until then the box is a plain field (#1101 category 12).
	const [editor, setEditor] = useState<Editor | null>(null);
	const [kitReady, setKitReady] = useState(isEditorKitLoaded);
	// The editor starts when the page is idle, or at once when the box is used; a focus the
	// page gives the box (Home's) does not start it inside the start-up (#1101 category 12).
	// Typing in the stand-in carries on in the editor that replaces it.
	const standInFocused = useRef(false);
	// Read as the field is swapped out: its removal can blur it before the editor exists.
	const handOff = useRef(false);
	const attach = useCallback(() => {
		const field = root.current?.querySelector(
			'[data-testid="composer-stand-in"]',
		);
		if (field && field === document.activeElement) handOff.current = true;
		setKitReady(true);
	}, []);
	useEffect(() => {
		let live = true;
		const cancel = whenIdle(
			() => void loadEditorKit().then(() => live && attach()),
		);
		return () => {
			live = false;
			cancel();
		};
	}, [attach]);
	const engage = useCallback(() => void loadEditorKit().then(attach), [attach]);
	// Letters typed before the box could take them land once, at the end (#1101 bar 7.16).
	const editorNow = useRef(editor);
	const editsMessage = !!editing;
	editorNow.current = editor;
	useEffect(() => {
		if (editsMessage || root.current?.closest("[role=dialog]")) return;
		return takeComposeText((text) => {
			const ed = editorNow.current;
			if (ed) {
				ed.chain().focus("end").insertContent(text).run();
				return;
			}
			const d = docNow.current;
			if (!docHasChips(d)) setDoc(textDoc(docText(d) + text));
			handOff.current = true;
			root.current
				?.querySelector<HTMLElement>('[data-testid="composer-stand-in"]')
				?.focus();
		});
	}, []);
	const placeholderOf = useCallback(() => placeholderNow.current, []);
	// Where a chip from the page lands: the cursor once the user has placed one, else the end.
	// Listens before the effects below that focus a new editor at once.
	const placed = useRef(false);
	useEffect(() => {
		if (!editor) return;
		const mark = () => {
			placed.current = true;
		};
		editor.on("focus", mark);
		return () => {
			editor.off("focus", mark);
		};
	}, [editor]);
	useEffect(() => {
		if (!editor) return;
		// A restore that landed while the editor was being created set only the state (#1101 category 7).
		const now = docNow.current;
		if (!sameDoc(readDoc(editor.state.doc), now))
			editor
				.chain()
				.command(({ tr }) => {
					tr.setMeta("addToHistory", false);
					return true;
				})
				.setContent(now)
				.run();
		// Only the focus the swap dropped to the body, taken now: a press since, such as a chip's
		// menu, keeps its focus (Tiptap's own focus lands a frame later, over that press; #1178).
		const dropped =
			document.activeElement === document.body &&
			!selectingOutside(root.current);
		if (dropped && (standInFocused.current || handOff.current))
			editorKit().focusEnd(editor.view);
		handOff.current = false;
	}, [editor]);
	const editorOptions = {
		content: doc,
		immediatelyRender: false,
		shouldRerenderOnTransaction: false,
		editorProps: {
			attributes: {
				class: cn(
					"composer-editor max-h-40 overflow-y-auto text-text-1",
					editing ? "text-read" : "min-h-11 py-0.5 text-body leading-5",
				),
			},
			handleKeyDown: (view, e) => keys.current(view, e),
			handlePaste: (view, e) => pasted.current(view, e),
			handleDrop: (view, e, _slice, moved) => dropped.current(view, e, moved),
			handleDOMEvents: {
				// The menu waits out an IME composition, then reads the committed text.
				compositionend: (view) => {
					setTimeout(() => setTrigger(editorKit().triggerAt(view.state)), 0);
					return false;
				},
			},
		},
		onUpdate: ({ editor: ed }) => {
			const next = readDoc(ed.state.doc);
			setDoc(next);
			setTrigger(ed.view.composing ? null : editorKit().triggerAt(ed.state));
		},
		onSelectionUpdate: ({ editor: ed }: { editor: Editor }) =>
			setTrigger(ed.view.composing ? null : editorKit().triggerAt(ed.state)),
	} satisfies Parameters<EditorKit["EditorHost"]>[0]["options"];
	const view = () => editor?.view ?? null;

	/** Replaces the whole document, outside the undo history (a restore, a recall, a clear). */
	const setContent = (next: ComposerDoc, focusEnd = false) => {
		if (!editor) {
			setDoc(next);
			return;
		}
		editor
			.chain()
			.command(({ tr }) => {
				tr.setMeta("addToHistory", false);
				return true;
			})
			.setContent(next)
			.run();
		if (focusEnd) editor.commands.focus("end");
	};

	// The page's own text (a kept draft, a handoff): an outside change replaces the box.
	// The page has not heard text typed in its stand-in yet: it is told, and never empties it.
	const emitted = useRef(start.typed ? "" : parts.text);
	// biome-ignore lint/correctness/useExhaustiveDependencies: only an outside change of the text.
	useEffect(() => {
		if (keptText === undefined || keptText === emitted.current) return;
		emitted.current = keptText;
		setContent(textDoc(keptText));
	}, [keptText]);
	useEffect(() => {
		if (!onText || parts.text === emitted.current) return;
		emitted.current = parts.text;
		onText(parts.text);
	}, [parts.text, onText]);

	// The draft: journal and server, restored once per scope.
	const [draftKey, setDraftKey] = useState<string | null>(null);
	const draftKeyNow = useRef(draftKey);
	draftKeyNow.current = draftKey;
	// What is kept as the draft is always the message: an answer never overwrites it.
	const draftDoc = aside ?? doc;
	const content = useMemo(
		() => ({ doc: draftDoc, draftKey }),
		[draftDoc, draftKey],
	);
	const draftFiles = useMemo(
		() => (aside ? docParts(aside).files : parts.files),
		[aside, parts.files],
	);
	const pendingFiles = useMemo(
		() =>
			draftFiles
				.filter((f) => !f.refusal)
				.map((f) => ({
					key: f.key,
					name: f.name,
					type: f.type,
					...(f.id ? { id: f.id } : {}),
					...(f.pasted ? { pasted: f.pasted } : {}),
				})),
		[draftFiles],
	);
	const loadFiles = (list: PendingFile[]) => {
		if (!scope || !list.length) return;
		void Promise.all(
			list.map(async (f) => {
				// This browser's copy first, then the draft's upload on the server (#1101).
				const file =
					f.pasted !== undefined
						? new File([f.pasted], f.name, { type: f.type })
						: ((await keptFile(scope, f)) ?? (await draftFileBytes(scope, f)));
				return file ? ([f.key, chipFile(file)] as const) : null;
			}),
		).then((back) => {
			const found = back.filter((x): x is [string, ChipFile] => !!x);
			if (found.length)
				setFiles((m) => {
					const next = new Map(m);
					for (const [k, v] of found) if (!next.has(k)) next.set(k, v);
					return next;
				});
		});
	};
	const draft = useComposerDraft({
		client,
		scope,
		content,
		files: pendingFiles,
		onRestore: (c, journalFiles) => {
			// A restored draft keeps the seed the box opened with, such as an "Ask in a new thread" quote.
			const opened = seeded.current;
			seeded.current = null;
			if (answering) setAside(c.doc);
			// Letters typed while the draft loaded land after it, in order (#1101 bar 7.16).
			const early = draft.loaded ? "" : typedText(docNow.current);
			const typed = early.trim() !== "";
			// An empty draft adds nothing: the box stays as it is, and so does an Enter that waits on it.
			if (!answering && !(typed && !opened && isEmptyDoc(c.doc)))
				setContent(
					withSeed(typed ? appendText(c.doc, early) : c.doc, opened),
					typed,
				);
			setDraftKey(c.draftKey ?? null);
			const inDoc = docParts(c.doc).files.map((f) => ({
				key: f.key,
				name: f.name,
				type: f.type,
				...(f.id ? { id: f.id } : {}),
				...(f.pasted ? { pasted: f.pasted } : {}),
			}));
			loadFiles([
				...inDoc,
				...journalFiles.filter((j) => !inDoc.some((d) => d.key === j.key)),
			]);
		},
	});

	// Added to the box, never replacing it, and only once its saved draft is in: a restore replaces.
	const taken = useRef(0);
	const setContentNow = useRef(setContent);
	setContentNow.current = setContent;
	const boxReady = !scope || draft.loaded;
	const onKey = useRef<string | undefined>(undefined);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the question on screen and the box running empty decide; the rest is read as it is then.
	useLayoutEffect(() => {
		if (!boxReady) return;
		const read = (next: ComposerDoc) => {
			setContentNow.current(next, !!editorNow.current?.isFocused);
			// Not typed: an answered card keeps its place.
			wordsSeen.current = docNow.current;
		};
		const own = askDock?.own;
		const was = onKey.current;
		onKey.current = ownKey;
		if (!own) {
			if (aside) {
				read(aside);
				setAside(null);
			}
			return;
		}
		if (aside) {
			if (was !== ownKey) read(textDoc(own.words()));
			return;
		}
		// Letters on their way into a message stay one, until the box is empty or the card is used.
		const writing =
			!!editorNow.current?.isFocused &&
			Date.now() - pressedAt.current < WRITING_MS;
		const came = was === undefined;
		if (!isEmptyDoc(docNow.current) && (came ? writing : was === ownKey))
			return;
		setAside(docNow.current);
		read(textDoc(own.words()));
	}, [ownKey, boxReady, isEmptyDoc(doc)]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: only what is typed.
	useEffect(() => {
		const own = askDock?.own;
		if (!aside || !own || onKey.current !== ownKey) return;
		if (!hasChips && !command && !parts.files.length) {
			const words = docText(docNow.current);
			if (words !== own.words()) own.onWords(words);
			return;
		}
		// An answer is words alone: with a file, a quote or a command the box is a message again.
		own.onWords("");
		setAside(null);
		if (isEmptyDoc(aside)) return;
		const added = docNow.current.content;
		// A command runs only from the start of a message.
		const content = command
			? [...added, ...aside.content]
			: [...aside.content, ...added];
		setContentNow.current({ ...aside, content }, true);
	}, [doc]);
	useEffect(() => {
		const due = (outside ?? []).filter((x) => x.id > taken.current);
		const last = due.at(-1);
		if (!last || !boxReady) return;
		taken.current = last.id;
		const ed = editorNow.current;
		const before = ed ? readDoc(ed.state.doc) : docNow.current;
		let next = before;
		let held: string | null = null;
		for (const item of due) {
			held = item.kind === "aside" ? otherCommand(next) : null;
			if (!held) next = addOutside(next, item);
		}
		if (next !== before) setContentNow.current(next, !!ed?.isFocused);
		if (!ed) engage();
		if (last.kind === "aside")
			setHint(held ? `Send or clear ${held} first, then ask aside.` : null);
		onOutside?.(last.id);
	}, [outside, onOutside, boxReady, engage]);
	const waits =
		!!sendNeeds?.loading ||
		(queuedHolds && !!queued?.beforeDraft && !draft.loaded);
	const canSend = sendable && !waits;

	// A box that began as the stand-in took focus there; the late editor takes it only from the
	// stand-in, never back from wherever the user has since moved (#1101 category 12).
	const editorFirst = useRef(kitReady);
	useEffect(() => {
		// A late editor takes focus only from the page or the stand-in's field: never from a chip,
		// row or field the person has since moved to, which would close a chip's open popup.
		const at = document.activeElement;
		const free =
			(at === document.body ||
				(!!root.current?.contains(at) && !!at?.matches("textarea"))) &&
			!selectingOutside(root.current);
		// Now, not Tiptap's frame later: text selected in that frame would be let go.
		if (autoFocus && editorFirst.current && free && editor)
			editorKit().focusEnd(editor.view);
	}, [autoFocus, editor]);
	useEffect(() => {
		if (focusSignal) editor?.commands.focus("end");
	}, [focusSignal, editor]);
	useEffect(() => {
		editor?.setEditable(!blocked);
	}, [editor, blocked]);
	// Chips the page sends while the box is still the stand-in start the editor and land once it exists.
	const early = useRef<((ed: Editor) => void)[]>([]);
	const toEditor = useCallback(
		(put: (ed: Editor) => void) => {
			const ed = editorNow.current;
			if (ed) return put(ed);
			early.current.push(put);
			engage();
		},
		[engage],
	);
	useEffect(() => {
		if (editor) for (const put of early.current.splice(0)) put(editor);
	}, [editor]);
	// A quote from the selection popover or a block's Add to composer (#1101).
	useEffect(() => {
		if (!threadId) return;
		return onQuote(threadId, (q) =>
			toEditor((ed) => {
				editorKit().insertChips(
					ed.view,
					[{ chip: "quote", quote: q.quote, cut: q.cut }],
					placed.current
						? ed.state.selection.to
						: ed.state.doc.content.size - 1,
				);
				ed.commands.focus();
			}),
		);
	}, [threadId, toEditor]);
	// A pane's "Attach to message" lands here as a reference chip (#1101 category 16).
	useEffect(() => {
		if (!threadId) return;
		return onReference(threadId, (r) =>
			toEditor((ed) => {
				const have = docParts(readDoc(ed.state.doc)).references;
				if (have.some((x) => x.kind === r.kind && x.id === r.id)) return;
				editorKit().insertChips(
					ed.view,
					[{ chip: "ref", ref: r }],
					placed.current
						? ed.state.selection.to
						: ed.state.doc.content.size - 1,
				);
				ed.commands.focus();
			}),
		);
	}, [threadId, toEditor]);
	// Files added before the editor existed: they become chips once it does.
	const waiting = useRef<{ list: File[]; pastedText?: string }[]>([]);
	// Initial files a page hands in (a prefilled handoff) become chips once.
	const initial = useRef(initialFiles);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, when the editor exists.
	useEffect(() => {
		const list = initial.current;
		if (!editor) return;
		initial.current = undefined;
		if (list?.length) void add(list);
		const queued = waiting.current;
		waiting.current = [];
		for (const w of queued) void add(w.list, undefined, w.pastedText);
	}, [editor]);
	const filesNow = useRef(files);
	filesNow.current = files;
	useEffect(() => {
		if (boxRef)
			boxRef.current = {
				text: parts.text,
				files: keptFiles.map((f) => f.file),
			};
	}, [boxRef, parts.text, keptFiles]);
	const filesChanged = useRef(onFilesChange);
	filesChanged.current = onFilesChange;
	const fileList = keptFiles.map((f) => f.key).join("|");
	// biome-ignore lint/correctness/useExhaustiveDependencies: the key list is the change signal.
	useEffect(() => {
		filesChanged.current?.(keptFiles.map((f) => f.file));
	}, [fileList]);
	useEffect(() => () => release(filesNow.current.values()), []);
	const envelope = (text = parts.text, shift = 0): SendEnvelope => ({
		...envelopeOf(
			text,
			outgoing.map((f) => f.file),
		),
		...(outgoing.length
			? { attachmentsAt: outgoing.map((f) => f.at + shift) }
			: {}),
		quotes: parts.quotes,
		references: parts.references,
	});
	const edited = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the words and files are the change signal.
	useEffect(() => {
		if (edited.current) editing?.onChange(envelope());
		edited.current = true;
	}, [draftId, files]);
	// ARIA for the combobox the editor is; the element is ProseMirror's, so set it here.
	useEffect(() => {
		const dom = editor?.view.dom;
		if (!dom) return;
		const attrs: Record<string, string | null> = {
			role: "combobox",
			"aria-label": placeholder,
			"aria-autocomplete": "list",
			"aria-expanded": String(menuOpen && rows.length > 0),
			"aria-controls": menuOpen ? "composer-menu" : null,
			"aria-activedescendant":
				menuOpen && rows.length ? optionId(activeRow) : null,
			"aria-disabled": blocked ? "true" : null,
			"aria-describedby": agentless ? null : keysId,
			"data-testid": editing ? "edit-input" : "composer-input",
		};
		for (const [k, v] of Object.entries(attrs))
			if (v === null) dom.removeAttribute(k);
			else dom.setAttribute(k, v);
	});

	/** The draft's copy on the server, under its draft key (#1101). */
	const upload = (key: string, file: File) => {
		if (!scope) return;
		const dk = draftKeyNow.current ?? randomId();
		if (!draftKeyNow.current) {
			draftKeyNow.current = dk;
			setDraftKey(dk);
		}
		void uploadThreadAttachment({ draftKey: dk }, file).then(
			(att) => {
				const cur = view();
				if (cur) editorKit().patchFileChip(cur, key, { id: att.id });
			},
			() => {
				// Offline or refused: this browser's copy still holds it.
			},
		);
	};

	const keepBytes = (key: string, file: File) => {
		if (!scope) return;
		void keepFile(scope, key, file).then((ok) => {
			if (!ok)
				setFiles((m) => {
					const at = m.get(key);
					return at ? new Map(m).set(key, { ...at, unsaved: true }) : m;
				});
		});
	};

	/**
	 * Files become chips at the caret (or a drop point) at once, so a pasted image shows
	 * its thumbnail; the downscale and the size checks follow and put a refusal on the chip.
	 */
	const add = async (list: File[], at?: number, pastedText?: string) => {
		const v = view();
		if (!list.length) return;
		// A file picked before the editor loads waits for it, so every attach ends in a chip (#1101 7).
		if (!v) {
			waiting.current.push({
				list,
				...(pastedText !== undefined ? { pastedText } : {}),
			});
			engage();
			return;
		}
		const keyed = list.map((file) => ({ key: randomId(), file }));
		setFiles((m) => {
			const next = new Map(m);
			for (const { key, file } of keyed) next.set(key, chipFile(file));
			return next;
		});
		editorKit().insertChips(
			v,
			keyed.map(({ key, file }) => ({
				chip: "file" as const,
				key,
				name: pastedText !== undefined ? "pasted-text.txt" : file.name,
				type: file.type,
				size: file.size,
				...(pastedText !== undefined ? { pasted: pastedText } : {}),
			})),
			at,
		);
		const ready = await Promise.all(keyed.map((k) => downscaleImage(k.file)));
		// Counted from the chips the box holds now; adds are one user action at a time.
		const others = docParts(docNow.current).files.filter(
			(f) => !f.refusal && !keyed.some((k) => k.key === f.key),
		);
		let count = others.length;
		let bytes = others.reduce((n, f) => n + f.size, 0);
		let why: string | null = null;
		keyed.forEach(({ key }, i) => {
			const file = ready[i] as File;
			const no = attachRefusal(file, { count, bytes }, agentFacts);
			const cur = view();
			if (no) {
				why = no;
				if (cur)
					editorKit().replaceChip(
						cur,
						(a) => a.chip === "file" && a.key === key,
						(s) =>
							editorKit().chipNode(s, {
								...fileAttrs(key, file, pastedText),
								refusal: no,
							}),
						false,
					);
				return;
			}
			count++;
			bytes += file.size;
			if (file !== keyed[i]?.file) {
				setFiles((m) => {
					const had = m.get(key);
					return new Map(m).set(key, {
						...chipFile(file),
						...(had?.preview ? { preview: had.preview } : {}),
					});
				});
				if (cur)
					editorKit().replaceChip(
						cur,
						(a) => a.chip === "file" && a.key === key,
						(s) => editorKit().chipNode(s, fileAttrs(key, file, pastedText)),
						false,
					);
			}
			if (pastedText === undefined) {
				keepBytes(key, file);
				upload(key, file);
			}
		});
		// The latest refusal also shows under the box, where the eye already is.
		setRefusal(why);
	};

	/** Whether the box still holds what was sent: a send that lands after more editing takes none of it. */
	const stillHolds = (sent: ComposerDoc) => {
		// A phone keyboard commits its word or a space as Send is tapped: that is still the sent text (#1193).
		// Quotes and references compare whole: their chip text is only a first line.
		const chipsOf = (d: ComposerDoc) => {
			const parts = docParts(d);
			return JSON.stringify([
				parts.command,
				parts.references,
				parts.quotes,
				parts.files.map((f) => f.key),
			]);
		};
		return (
			sameDoc(docNow.current, sent) ||
			(docText(docNow.current).trim() === docText(sent).trim() &&
				chipsOf(docNow.current) === chipsOf(sent))
		);
	};

	const clear = (sent: ComposerDoc, sentKeys: Set<string>) => {
		const v = view();
		// Words typed after the sent ones stay alone; after any other edit, only the files it carried go.
		if (stillHolds(sent)) setContent(emptyDoc());
		else if (!v || !editorKit().dropSent(v, sent))
			for (const key of Array.from(sentKeys)) {
				if (v)
					editorKit().replaceChip(
						v,
						(a) => a.chip === "file" && a.key === key,
						() => null,
						false,
					);
			}
		if (scope)
			for (const key of Array.from(filesNow.current.keys()))
				if (sentKeys.has(key) || !docHasFile(docNow.current, key))
					void dropFile(scope, key);
		setRefusal(null);
		setHint(null);
		// The server deleted the draft's uploads with the send; the next file starts a new key.
		draftKeyNow.current = null;
		setDraftKey(null);
		draft.sent();
	};

	/** An app command the box runs itself; true when it took the send. `args` null keeps the text. */
	const runApp = (name: string, args: string | null): boolean => {
		// Typed with text: only the command leaves the box, so its quotes and files stay.
		const setArgs = () =>
			args !== null && setContent(dropCommand(docNow.current, name), true);
		const local = slash?.find((c) => c.id === name);
		if (local) {
			setArgs();
			// Picked from the menu, a command reads the box as it stands.
			local.run(args ?? docText(docNow.current));
			return true;
		}
		if (name === "compact") {
			if (!threadId || !facts?.compactCommand) return false;
			if (live) {
				setRefusal("Once the agent pauses");
				return true;
			}
			const sent = docNow.current;
			compact.mutate(
				{
					id: threadId,
					...(facts.compactTakesFocus && args ? { instructions: args } : {}),
				},
				{
					onSuccess: () => clear(sent, new Set()),
					onError: (e) => setRefusal(getErrorMessage(e)),
				},
			);
			return true;
		}
		if (name === "new") {
			openNewThread({
				quotes: parts.quotes.map((quote) => ({
					key: randomId(),
					quote,
					cut: false,
				})),
				references: [
					...parts.references,
					...(threadId
						? [{ kind: "thread" as const, id: threadId, label: "This thread" }]
						: []),
				],
				...(harness ? { harness: harness.id as HarnessId } : {}),
				...(choice.model ? { model: choice.model } : {}),
			});
			setContent(textDoc(args ?? ""), true);
			return true;
		}
		if (name === "model" || name === "effort") {
			setContent(textDoc(args ?? ""), true);
			openControl(name === "effort" ? "effort-chip" : "agent-picker");
			return true;
		}
		if (name === "context") {
			setContent(textDoc(args ?? ""), true);
			openContextMeter();
			return true;
		}
		return false;
	};

	/** Opens the agent control on one part; on its models where the agent has no such part. */
	const openControl = (part: "agent-picker" | "effort-chip") => {
		const button = (id: string) =>
			root.current?.querySelector<HTMLElement>(`[data-testid="${id}"]`);
		if (locked) setHint(KEPT);
		else (button(part) ?? button("agent-picker"))?.click();
	};

	/** Shift+Tab: the next permission level, said in one line (#1101 category 6 item 5). */
	const cyclePermission = () => {
		const now = levelHeld(harness, choice.accessLevel)?.level;
		const why = accessHint ?? lockedWhy;
		if (why) {
			// Names the level it stays on, so the key visibly answered (#1101 category 6).
			setHint(
				`${ACCESS_LEVEL_LABEL[now ?? choice.accessLevel]}: ${why.charAt(0).toLowerCase()}${why.slice(1)}`,
			);
			return;
		}
		const levels = levelsOffered(harness);
		const next =
			levels[(levels.findIndex((l) => l === now) + 1) % levels.length];
		if (!next) return;
		onChoice({ accessLevel: next });
		setHint(`Permission: ${ACCESS_LEVEL_LABEL[next]}`);
	};

	const pick = (hit: ReferenceHit) => {
		const v = view();
		if (!trigger || !v) return;
		setDismissed(null);
		setActive(0);
		if (hit.ref.kind === "command") {
			const name = hit.ref.id.replace(/^agent:/, "");
			const source = hit.source ?? "app";
			if (source === "app" && name !== "compact") {
				editorKit().pickInto(v, trigger, null);
				runApp(name, null);
				return;
			}
			const inputHint =
				hit.inputHint ??
				(name === "compact" && facts?.compactTakesFocus
					? "Focus (optional)"
					: null);
			editorKit().pickInto(v, trigger, {
				chip: "command",
				name,
				source,
				group: hit.group ?? (source === "app" ? "PrismaLens" : agentLabel),
				...(inputHint ? { inputHint } : {}),
			});
			return;
		}
		use.mutate({ kind: hit.ref.kind, id: hit.ref.id });
		editorKit().pickInto(v, trigger, { chip: "ref", ref: hit.ref });
	};

	// The warning the person chose to run past: another agent's, or a changed one, asks again.
	const accepted = useRef<string | null>(null);
	const submit = async (now: boolean, acceptRating = false, to = onSend) => {
		if (answering) {
			const app = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(parts.text);
			if (app && runApp(app[1] as string, (app[2] ?? "").trim())) return;
			if (hasText) askDock?.own?.onSend();
			return;
		}
		if (rating?.broken && (rating.fixed || !acceptRating)) return;
		if (sendable && waits) {
			if (sendNeeds?.failed) return;
			return setQueued({
				...(queuedHolds ? queued : null),
				scope,
				draftId,
				now,
			});
		}
		if (!canSend) return;
		accepted.current = rating?.broken ? rating.text : null;
		const sentDocNow = docNow.current;
		let sentText = parts.text;
		let shift = 0;
		// A picked command goes first in its own turn; typed, the app's command wins (#1024).
		// A waiting message keeps its words: no command runs from it here.
		if (editing) {
			if (command)
				sentText = `/${command.name}${sentText ? ` ${sentText}` : ""}`;
			shift = sentText.length - parts.text.length;
		} else if (command?.source === "app") {
			if (runApp(command.name, sentText)) return;
		} else if (command) {
			sentText = `/${command.name}${sentText ? ` ${sentText}` : ""}`;
			shift = sentText.length - parts.text.length;
		} else {
			const typed = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(sentText);
			if (typed && runApp(typed[1] as string, (typed[2] ?? "").trim())) return;
		}
		const tooLong = textProblem(sentText);
		if (tooLong) return setRefusal(tooLong);
		setSending(true);
		// Send by its button: the button goes dim or becomes Stop, and focus would fall to the page.
		const at = document.activeElement;
		if (
			root.current?.contains(at) ||
			(at === document.body && !coarsePointer())
		)
			editor?.commands.focus();
		const sent = keptFiles;
		const sentKeys = new Set(sent.map((f) => f.key));
		const sentId = draftId;
		// Recorded as it goes out, and taken back if it does not: a send that opens a new
		// thread can unload this page before its promise settles.
		const before = readStored<StoredSent[]>(historyKey, NO_HISTORY);
		const record = (list: StoredSent[]) => {
			writeStored(historyKey, list);
			setHistory(list);
		};
		const recorded = !editing && !(isEmptyDoc(sentDocNow) && !sent.length);
		if (recorded) {
			for (const f of sent) rememberFile(f.key, f.file);
			const kept = [sentDocNow, ...before].slice(0, HISTORY_SIZE);
			void keepSentFiles(
				sent,
				new Set(
					kept.flatMap((d) => docParts(sentDoc(d)).files.map((f) => f.key)),
				),
			);
			record(
				[
					sentDocNow,
					...before.filter((x) => !sameDoc(sentDoc(x), sentDocNow)),
				].slice(0, HISTORY_SIZE),
			);
		}
		const elsewhere = readStored<StoredSent[]>(SENT_ANYWHERE, NO_HISTORY);
		if (recorded) {
			const all = [
				sentDocNow,
				...elsewhere.filter((x) => !sameDoc(sentDoc(x), sentDocNow)),
			].slice(0, HISTORY_SIZE);
			writeStored(SENT_ANYWHERE, all);
			setAnywhere(all);
		}
		const takeBack = () => {
			if (!recorded) return;
			record(before);
			writeStored(SENT_ANYWHERE, elsewhere);
			setAnywhere(elsewhere);
		};
		try {
			const fields = await draft.sendFields();
			const reply = await to(
				{
					...envelope(sentText, shift),
					...fields,
					...extras,
					...(acceptRating ? { acceptRating: true } : {}),
					...(compactNext
						? contextAlternative(context) === "compact"
							? { compact: true }
							: contextAlternative(context) === "fresh"
								? { fresh: true }
								: {}
						: {}),
				},
				now,
			);
			const receipt = typeof reply === "string" ? { result: reply } : reply;
			if (
				receipt.result === "sent" &&
				receipt.keepsFiles &&
				parts.files.length
			) {
				// The cursor returns to the box only if you never left it.
				if (stillHolds(sentDocNow))
					setContent(filesOnly(docNow.current), !!editorNow.current?.isFocused);
				setRefusal(null);
				setHint("Your files are still here. A side question can't take files.");
			} else if (receipt.result === "sent") {
				clear(sentDocNow, sentKeys);
				setCompactNext(false);
			} else if (receipt.result === "deferred") {
				setHeld((h) => new Set(h).add(sentId));
				void receipt.settled?.then(
					(r) => {
						setHeld(without(sentId));
						if (r === "sent") clear(sentDocNow, sentKeys);
						else takeBack();
					},
					(e: unknown) => {
						setHeld(without(sentId));
						takeBack();
						setRefusal(getErrorMessage(e));
					},
				);
			} else takeBack();
		} catch (e) {
			takeBack();
			setRefusal(getErrorMessage(e));
		} finally {
			draft.release();
			setSending(false);
		}
	};

	/** A send key: on an empty box Ctrl+Enter is the first waiting message's, never held or pressed twice. */
	const sendKey = (now: boolean, repeat: boolean) => {
		if (!now || !line?.onEmptyNow || !isEmptyDoc(docNow.current))
			return void submit(now);
		if (repeat || busy || Date.now() - emptiedAt.current < EMPTY_GUARD_MS)
			return;
		line.onEmptyNow();
	};

	useEffect(() => {
		if (!queued) return;
		// A failed read drops it at once, whatever still loads: a Retry must not send it later.
		const kept = queuedHolds && !sendNeeds?.failed;
		if (kept && waits) return;
		setQueued(null);
		if (kept) void submit(queued.now);
	});

	// Only what a plain send would take as text: a command, a file still loading, a quote or a reference is not a reason.
	const declineWithWords =
		onDeclineAsk &&
		canSend &&
		hasText &&
		!command &&
		!rating?.broken &&
		!parts.files.length &&
		!parts.quotes.length &&
		!parts.references.length &&
		!/^\/[\w:.-]+(\s|$)/.test(parts.text)
			? (askId: string) =>
					void submit(false, false, (env) => onDeclineAsk(askId, env))
			: null;

	useEffect(() => {
		if (sendRef)
			sendRef.current = () =>
				submit(false, !!rating?.broken && accepted.current === rating.text);
	});

	/** Up on an empty box, then Up and Down through sent messages with their chips (#1101 row 13). */
	const recallStep = (step: 1 | -1): boolean => {
		const cur = recall.current;
		if (step === 1) {
			if (!cur && !isEmptyDoc(docNow.current)) return false;
			const at = cur ? cur.at + 1 : 0;
			const back = history[at];
			if (!back) return !!cur;
			recall.current = { at, draft: cur?.draft ?? docNow.current };
			showRecalled(back);
			return true;
		}
		if (!cur) return false;
		if (cur.at === 0) {
			recall.current = null;
			setContent(cur.draft, true);
			return true;
		}
		const back = history[cur.at - 1];
		if (!back) return false;
		recall.current = { ...cur, at: cur.at - 1 };
		showRecalled(back);
		return true;
	};
	const showRecalled = (back: ComposerDoc) => {
		setContent(back, true);
		void Promise.all(
			docParts(back).files.map(async (f) => {
				const file =
					sentFile(f.key) ?? (await sentFileBytes(f.key, f.name, f.type));
				return file ? ([f.key, chipFile(file)] as const) : null;
			}),
		).then((list) => {
			const again = list.filter((x): x is [string, ChipFile] => !!x);
			if (again.length)
				setFiles((m) => {
					const next = new Map(m);
					for (const [k, v] of again) if (!next.has(k)) next.set(k, v);
					return next;
				});
		});
	};

	keys.current = (v, e) => {
		pressedAt.current = Date.now();
		const composing = composerKeyOf(e, v.composing).isComposing;
		if (composing) return false;
		if (menuOpen && trigger) {
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				if (!rows.length) return false;
				const step = e.key === "ArrowDown" ? 1 : -1;
				setActive((activeRow + step + rows.length) % rows.length);
				return true;
			}
			if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
				const hit = rows[activeRow];
				// Nothing to pick: Enter sends, Tab moves on; nothing becomes a mention unpicked.
				if (hit) {
					pick(hit);
					return true;
				}
			}
			if (e.key === "Escape") {
				e.stopPropagation();
				setDismissed({ from: trigger.from, query: trigger.query });
				return true;
			}
		}
		const mod = e.ctrlKey || e.metaKey;
		if (mod && e.shiftKey && e.code === "KeyV") {
			rawPaste.current = true;
			return false;
		}
		if (e.altKey && !mod && e.code === "KeyP" && !agentless) {
			openControl("agent-picker");
			return true;
		}
		if (e.key === "Tab" && e.shiftKey && !mod && !e.altKey && !agentless) {
			cyclePermission();
			return true;
		}
		if (e.key === "Tab" && !e.shiftKey && !mod && !e.altKey && toAsk())
			return true;
		if ((e.key === "Backspace" || e.key === "Delete") && !mod && !e.altKey)
			if (editorKit().chipDeleteKey(v, e.key)) return true;
		const chosen = editorKit().selectedChip(v.state);
		if (chosen && e.key === "Enter" && !e.shiftKey && !mod) {
			const dom = v.nodeDOM(chosen.pos) as HTMLElement | null;
			const inner = dom?.querySelector("[data-node-view-wrapper]") ?? dom;
			inner?.dispatchEvent(new Event(CHIP_OPEN_EVENT));
			return true;
		}
		// Focus stays in the editor, so the keyboard's right-click goes to the selected chip.
		if (chosen && isMenuKey(e)) {
			const dom = v.nodeDOM(chosen.pos) as HTMLElement | null;
			const target = dom?.querySelector("[data-surface]");
			const at = target?.getBoundingClientRect();
			target?.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: (at?.left ?? 0) + 8,
					clientY: at?.bottom ?? 0,
				}),
			);
			return true;
		}
		// The chip's own action runs from its view, where its registry context lives.
		if (chosen && matchesShortcut(e, "chip.expand")) {
			const dom = v.nodeDOM(chosen.pos) as HTMLElement | null;
			const inner = dom?.querySelector("[data-node-view-wrapper]") ?? dom;
			inner?.dispatchEvent(new Event(CHIP_EXPAND_EVENT));
			return true;
		}
		if ((e.key === "Home" || e.key === "End") && !mod && !e.altKey)
			return editorKit().lineEdge(
				v,
				e.key === "Home" ? "start" : "end",
				e.shiftKey,
			);
		if (!mod && !e.shiftKey && !e.altKey) {
			if (editing && e.key === "Escape") {
				e.stopPropagation();
				editing.onCancel();
				return true;
			}
			if (!editing && e.key === "ArrowUp" && recallStep(1)) return true;
			if (!editing && e.key === "ArrowDown" && recallStep(-1)) return true;
		}
		if (e.key !== "ArrowUp" && e.key !== "ArrowDown") recall.current = null;
		// Enter inside a fenced block is a new line; Mod+Enter still sends (#1101).
		if (editorKit().fenceEnter(v, e)) return true;
		const key = composerKeyAction(
			composerKeyOf(e, v.composing),
			keyMode,
			// An open ask is what Escape puts away; only the Stop button ends the turn then.
			live && !stopping && !askDock,
		);
		if (!key) return false;
		e.stopPropagation();
		if (key === "blur" && askDock?.fold) {
			askDock.fold();
			return true;
		}
		if (key === "stop") onStop?.();
		else if (key === "blur") v.dom.blur();
		else sendKey(key === "now", e.repeat);
		return true;
	};

	pasted.current = (v, e) => {
		const data = e.clipboardData;
		if (!data) return false;
		// Ctrl/Cmd+Shift+V: the text as it is, line for line, with no folding, chips or conversion.
		if (rawPaste.current) {
			rawPaste.current = false;
			const plain = data.getData("text/plain");
			if (!plain) return false;
			editorKit().pasteLines(v, plain);
			return true;
		}
		const list = Array.from(data.files);
		if (list.length && !noFiles) {
			void add(list);
			return true;
		}
		const plain = data.getData("text/plain");
		// Past what a draft keeps inline, the paste is a file chip that uploads like one (#1101 category 7).
		if (!noFiles && plain.length > DRAFT_PASTE_MAX_CHARS) {
			void add([new File([plain], "pasted-text.txt", { type: "text/plain" })]);
			return true;
		}
		const html = data.getData("text/html");
		// Chips copied from a composer paste back as chips: the editor parses its own HTML.
		if (!plain || html.includes("data-chip")) return false;
		const text = editorKit().pastedMarkdown(
			plain,
			html,
			data.getData("vscode-editor-data"),
		);
		// A long paste becomes a chip, never a refusal, at a fixed threshold (#1024).
		if (!noFiles && shouldFoldPaste(text)) {
			void add(
				[new File([text], "pasted-text.txt", { type: "text/plain" })],
				undefined,
				text,
			);
			return true;
		}
		const url = text.trim();
		if (URL_ONLY.test(url)) {
			void linkChip(url);
			return false;
		}
		editorKit().pasteLines(v, text);
		return true;
	};

	dropped.current = (v, e, moved) => {
		if (moved || noFiles) return false;
		const list = Array.from(e.dataTransfer?.files ?? []);
		if (!list.length) return false;
		const at = v.posAtCoords({ left: e.clientX, top: e.clientY })?.pos;
		void add(list, at);
		return true;
	};

	/** A pasted link a connected source knows becomes `#123 · title` in its place; else a quiet hint. */
	const linkChip = async (url: string) => {
		try {
			const {
				results: [res],
			} = await resolve.mutateAsync({ urls: [url] });
			if (!res || !("ref" in res)) {
				setHint(connectHint(url));
				return;
			}
			const v = view();
			const range = v ? editorKit().findText(v.state.doc, url) : null;
			if (!v || !range) return;
			editorKit().pickInto(v, range, {
				chip: "ref",
				ref: res.ref,
				url,
				...(res.tone ? { tone: res.tone } : {}),
			});
		} catch {
			// Unresolved: the link stays text.
		}
	};

	const pasteAsText = (key: string) => {
		const v = view();
		const a = parts.files.find((f) => f.key === key);
		if (!v || a?.pasted === undefined || a.pasted === null) return;
		const text = a.pasted;
		editorKit().replaceChip(
			v,
			(x) => x.chip === "file" && x.key === key,
			(s) =>
				text.split("\n").flatMap((line, i) => {
					const out = [];
					if (i > 0 && s.schema.nodes.hardBreak)
						out.push(s.schema.nodes.hardBreak.create());
					if (line) out.push(s.schema.text(line));
					return out;
				}),
		);
		v.focus();
	};
	const chipContext: ChipContextValue = {
		files,
		stored: uploads,
		pasteAsText,
		pasteRefusal: (text) =>
			docText(doc).length + text.length > DRAFT_TEXT_MAX_CHARS
				? `Over ${DRAFT_TEXT_MAX_CHARS.toLocaleString("en")} characters`
				: null,
	};

	const face = line?.face ?? "send";
	const FaceIcon = SEND_FACE[face].icon;
	const sendName = answering
		? "Send answer"
		: face === "send"
			? sendLabel
			: SEND_FACE[face].label;
	// The card's own buttons take the typed words, so the box has no second one that sends them.
	const declines =
		askShown && (answering || (!!askDock?.takes && !!declineWithWords));
	const stopOnly = live && (!filled || declines);
	const stop = live && onStop && (
		<Hint label="Stop" keys={askDock ? undefined : ["Esc"]} side="top">
			<PromptInputButton
				aria-label="Stop"
				disabled={stopping}
				onClick={onStop}
				className={cn(
					"w-8 rounded-full",
					stopOnly
						? "bg-text-1 text-canvas hover:bg-text-2"
						: "mr-1 bg-surface-4 text-text-1",
				)}
				data-testid="composer-stop"
			>
				<Square className="size-3 fill-current" />
			</PromptInputButton>
		</Hint>
	);
	const send = (
		<PromptInputSubmit
			// A press leaves focus in the box, which also keeps a phone's keyboard as it was.
			onMouseDown={(e) => e.preventDefault()}
			onClick={(e) => {
				if (!line?.nowLabel || !(e.ctrlKey || e.metaKey)) return;
				e.preventDefault();
				void submit(true);
			}}
			variant={leadVariant(lead, "send")}
			status={busy || queued ? "submitted" : undefined}
			disabled={!canSend || rating?.broken}
			aria-label={sendName}
			data-face={face}
			data-testid="composer-send"
		>
			{line && !busy && !queued ? <FaceIcon className="size-4" /> : undefined}
		</PromptInputSubmit>
	);
	const action =
		stopOnly && stop ? (
			stop
		) : state === "interrupted" && !hasText && onResume ? (
			<Hint label="Resume" side="top">
				<PromptInputButton
					aria-label={resuming ? "Resuming" : "Resume"}
					disabled={resuming}
					onClick={onResume}
					className="w-8 rounded-full bg-text-1 text-canvas hover:bg-text-2"
					data-testid="composer-resume"
				>
					{resuming ? (
						<Ring className="size-3.5" />
					) : (
						<Play className="size-3 fill-current" />
					)}
				</PromptInputButton>
			</Hint>
		) : (
			<>
				{onRepeat && (
					<Hint label="Repeat…" side="top">
						<PromptInputButton
							aria-label="Repeat…"
							disabled={!hasText || busy}
							onClick={() => onRepeat(parts.text)}
							className="w-8 text-text-3"
							data-testid="composer-repeat"
						>
							<Repeat className="size-3.5" />
						</PromptInputButton>
					</Hint>
				)}
				{stop}
				<Hint label={sendName} meta={line?.note} keys={["Enter"]} side="top">
					<span className="inline-flex">
						{line?.nowLabel ? (
							<Surface
								id="composer.send"
								ctx={{
									label: line.nowLabel,
									sendNow: () => void submit(true),
									facts: { is: { sendable: canSend } },
								}}
							>
								{send}
							</Surface>
						) : (
							send
						)}
					</span>
				</Hint>
			</>
		);

	if (ended)
		return (
			<div className="flex flex-col gap-1" data-testid="thread-composer">
				{above}
				<div
					className="flex items-center gap-3 rounded-pool bg-surface-2 px-3 py-2.5 text-text-2"
					data-testid="composer-no-session"
				>
					<span className="min-w-0 flex-1">
						{ended.reason ??
							"This run kept no agent session, so it can't continue. Start a new run."}
					</span>
					{ended.onRecheck && (
						<Button
							variant="secondary"
							onClick={ended.onRecheck}
							data-testid="composer-recheck"
						>
							Investigate again
						</Button>
					)}
					<Button
						variant="secondary"
						onClick={ended.onNewRun}
						data-testid="composer-new-run"
					>
						<Plus />
						New run
					</Button>
				</div>
			</div>
		);

	const clipHint =
		agentFacts.images === true
			? "Attach files or a screenshot"
			: agentFacts.images === false
				? `${agentLabel} can't take images. Other files attach.`
				: "Images: not checked yet. Other files attach.";
	const menu = menuOpen &&
		trigger &&
		(result || search.isFetching || search.error) && (
			<div
				className="absolute bottom-full left-0 z-30 mb-1.5 w-[min(100%,480px)]"
				style={{ "--menu-room": `${menuRoom}px` } as CSSProperties}
			>
				<ComposerMenu
					trigger={trigger.trigger}
					query={trigger.query}
					result={result}
					loading={search.isFetching}
					failed={search.error ? getErrorMessage(search.error) : null}
					active={activeRow}
					onActive={setActive}
					onPick={pick}
					statuses={hitStatuses}
				/>
			</div>
		);
	const field = (className: string) => (
		<ChipContext.Provider value={chipContext}>
			{kitReady ? (
				<KitEditor
					options={editorOptions}
					placeholder={placeholderOf}
					onEditor={setEditor}
					className={className}
					testId={editing ? "edit-editor" : "composer-editor"}
				/>
			) : (
				<EditorStandIn
					doc={doc}
					placeholder={placeholder}
					autoFocus={autoFocus}
					onDoc={setDoc}
					keyMode={keyMode}
					onSendKey={sendKey}
					onFocusChange={(on) => {
						standInFocused.current = on;
					}}
					onEngage={engage}
				/>
			)}
		</ChipContext.Provider>
	);
	if (editing)
		return (
			<div
				ref={root}
				className="flex min-w-0 flex-col gap-1"
				data-testid="message-editor"
			>
				<div className="relative" ref={menuAnchor}>
					{menu}
					{field("w-full min-w-0")}
				</div>
				{refusal && (
					<p
						className="text-meta text-danger"
						data-testid="edit-refusal"
						role="alert"
					>
						{refusal}
					</p>
				)}
			</div>
		);
	const docked = !!dock;
	// On a narrow screen the unused box is one line, so the conversation keeps its room.
	const folded = askShown && !filled && !boxUsed;
	return (
		<DockLeadProvider
			lead={lead}
			empty={isEmptyDoc(doc)}
			setAskWaiting={setAskWaiting}
			setAskDock={setAskDock}
			declineWithWords={declineWithWords}
		>
			<div
				ref={root}
				className="flex flex-col gap-1"
				data-testid="thread-composer"
				data-box={folded ? "folded" : docked ? "docked" : undefined}
			>
				{above}
				{(top || branch || mode) && (
					<div className="flex min-w-0 flex-wrap items-center gap-1.5">
						{top}
						{mode && (
							<span
								className="inline-flex h-7 items-center gap-1 rounded-control bg-surface-3 pr-1 pl-2 text-meta font-medium text-text-1"
								data-testid="composer-mode"
								data-mode={mode.id}
							>
								{mode.label}
								{mode.onClear && (
									<button
										type="button"
										aria-label={`Clear ${mode.label}`}
										onClick={mode.onClear}
										className="rounded-[4px] p-0.5 text-text-3 hover:bg-surface-4 hover:text-text-1"
										data-testid="composer-mode-clear"
									>
										<X className="size-3" />
									</button>
								)}
							</span>
						)}
						{branch && (
							<span
								className="inline-flex h-7 min-w-0 items-center gap-1 px-1.5 text-meta text-text-3"
								data-testid="composer-branch"
							>
								<GitBranch className="size-3.5 shrink-0" aria-hidden />
								<span className="truncate">{branch}</span>
							</span>
						)}
					</div>
				)}
				{draft.conflict && (
					<ConflictLine
						at={draft.conflict.theirs.updatedAt}
						onKeepMine={draft.keepMine}
						onUseTheirs={draft.useTheirs}
					/>
				)}
				{(nextSession ||
					(compactNext && contextAlternative(context) === "fresh")) && (
					<NextSessionLine
						line={
							compactNext && contextAlternative(context) === "fresh"
								? "Starts fresh from summary"
								: (nextSession ?? "")
						}
						detail={
							compactNext && contextAlternative(context) === "fresh"
								? "Next send starts a new session from a summary"
								: nextSessionDetail
						}
					/>
				)}
				{strip && (
					<div
						className="-mb-1 mx-3 flex flex-col"
						data-testid="composer-strip"
					>
						{strip}
					</div>
				)}
				{/* The menu floats above the box at one width and never pushes the page (sheet §0.5, §5). */}
				<div className="relative" ref={menuAnchor}>
					{menu}
					{/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target; the editor and the attach button are the keyboard paths. */}
					<div
						className={cn(
							"raised overflow-hidden rounded-pool focus-within:outline-2 focus-within:outline-focus focus-within:outline-solid",
							floating && "shadow-float",
						)}
						data-testid="composer-box"
						onDragOver={(e) => {
							if (!noFiles && e.dataTransfer?.types.includes("Files"))
								e.preventDefault();
						}}
						onDrop={(e) => {
							// The editor takes drops on itself at the drop point; this catches the rest of the box.
							if (e.defaultPrevented || noFiles) return;
							const list = Array.from(e.dataTransfer?.files ?? []);
							if (!list.length) return;
							e.preventDefault();
							void add(list);
						}}
					>
						{/* One surface inside the box (sheet §5): the dock sits on it over a hairline, and hides when empty. */}
						{docked && (
							<div
								className="relative flex flex-col gap-2.5 px-3 pt-2.5 pb-2 after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-hairline empty:hidden"
								data-testid="composer-dock"
							>
								{dock}
							</div>
						)}
						<PromptInput
							data-live={live ? "" : undefined}
							onFocus={onBoxUse}
							onPointerDown={onBoxUse}
							className={cn(
								"[&>[data-slot=input-group]]:bg-transparent",
								// The words and Send share one line, so the conversation keeps some room.
								"one-line:[&>[data-slot=input-group]]:flex-row one-line:[&>[data-slot=input-group]]:items-center one-line:[&>[data-slot=input-group]]:py-1",
							)}
							onSubmit={() => void submit(false)}
						>
							<PromptInputBody>
								{!agentless && (
									<span id={keysId} className="sr-only">
										Shift+Tab changes the permission level. {FOCUS_BACK}
									</span>
								)}
								{/* The stand-in's height before the editor draws its first frame, so the chips don't jump. */}
								{field(
									cn(
										"min-h-13.5 w-full min-w-0 px-3 pt-2.5",
										"one-line:max-h-16 one-line:min-h-0 one-line:overflow-y-auto one-line:pt-0",
										// Ghost text on one line too; the line still fills a finger's 44px.
										"one-line:[&_.ProseMirror]:py-3 one-line:[&_.is-editor-empty]:overflow-hidden one-line:[&_.is-editor-empty]:whitespace-nowrap",
									),
								)}
							</PromptInputBody>
							<PromptInputFooter className="-ml-1.5 one-line:mt-0 one-line:w-auto one-line:p-0">
								{/* One row on a phone: Effort and Permission shrink to their icons, Send stays put (#1020). */}
								<PromptInputTools
									className="min-w-0 flex-1 flex-wrap gap-0.5 gap-y-1 max-sm:flex-nowrap max-sm:overflow-hidden one-line:hidden [&>*]:shrink-0"
									data-testid="composer-chips"
								>
									{!noFiles && (
										<Hint label={clipHint} side="top">
											<PromptInputButton
												aria-label="Attach a file"
												disabled={blocked}
												onClick={() => picker.current?.click()}
												className="w-8 text-text-3"
												data-testid="composer-attach"
											>
												<Paperclip className="size-3.5" />
											</PromptInputButton>
										</Hint>
									)}
									<input
										ref={picker}
										type="file"
										multiple
										hidden
										onChange={(e) => {
											if (e.target.files) void add(Array.from(e.target.files));
											e.target.value = "";
										}}
										data-testid="composer-file-input"
									/>
									{tools}
									{!agentless && (
										<AgentControl
											scheduled={scheduled}
											harness={harness}
											model={choice.model}
											known={choice.recorded ?? "default"}
											onPick={(h, m) =>
												onChoice({ harnessId: h.id as HarnessId, model: m })
											}
											effort={choice.effort}
											onEffort={(effort) => onChoice({ effort })}
											level={choice.accessLevel}
											onLevel={(accessLevel) => onChoice({ accessLevel })}
											fast={choice.fast ?? null}
											onFast={(fast) => onChoice({ fast })}
											lean={lean}
											locked={lockedWhy}
											permissionLocked={accessHint}
										/>
									)}
									{context && (
										<ContextControl
											choice={context}
											compact={compactNext}
											onCompact={setCompactNext}
											onBreakdown={openContextMeter}
										/>
									)}
									{usageRing && !agentless && (
										<ComposerUsageRing agent={harness?.id} />
									)}
								</PromptInputTools>
								<div className="ml-auto flex shrink-0 items-center gap-0.5">
									{action}
								</div>
							</PromptInputFooter>
						</PromptInput>
					</div>
				</div>
				{rating && (
					<div className="flex flex-wrap items-center gap-1.5 px-3 text-meta text-text-2">
						<span role="status">{rating.text}</span>
						{rating.broken && !rating.fixed && (
							<Button
								type="button"
								variant="text"
								size="sm"
								disabled={!canSend}
								onClick={() => void submit(false, true)}
							>
								Run anyway
							</Button>
						)}
					</div>
				)}
				{((blocked && !blockedQuiet) || refusal || notice) && (
					<p
						className={cn(
							"flex items-start gap-1.5 px-3 text-meta",
							refusal ? "text-danger" : "text-text-2",
						)}
						data-testid={refusal ? "composer-refusal" : "composer-blocked"}
						role={refusal ? "alert" : undefined}
					>
						{refusal && (
							<CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
						)}
						<span>
							{refusal ?? (blocked && !blockedQuiet ? blockedReason : notice)}
						</span>
					</p>
				)}
				{draft.refused && (
					<p
						className="px-3 text-meta text-danger"
						role="alert"
						data-testid="composer-draft-refused"
					>
						{draft.refused}
					</p>
				)}
				{(hint || draft.unsaved) && (
					<p
						className="flex items-center gap-1 px-3 text-meta text-text-3"
						data-testid="composer-hint"
					>
						{hint ?? "Not saved yet"}
						{hint?.startsWith("Connect") && (
							<Button variant="text" size="sm" asChild>
								<Link to="/settings" search={{ tab: "gitHosts" }}>
									Settings
								</Link>
							</Button>
						)}
					</p>
				)}
				{footer && (
					<div className="contents short:one-line:hidden">{footer}</div>
				)}
				{undeliverable && (
					<p
						className="px-3 text-meta text-danger"
						data-testid="composer-undeliverable"
					>
						The run ended before your message reached it.
					</p>
				)}
			</div>
		</DockLeadProvider>
	);
}

/** The loaded kit's editor host; rendered only once `loadEditorKit` resolved. */
function KitEditor(props: Parameters<EditorKit["EditorHost"]>[0]) {
	const { EditorHost } = editorKit();
	return <EditorHost {...props} />;
}

const docHasChips = (doc: ComposerDoc) =>
	doc.content.some((p) => (p.content ?? []).some((n) => n.type === "chip"));

/** The box's typed words alone, without its chips; a line break stays one and spaces stay. */
const typedText = (doc: ComposerDoc) =>
	doc.content
		.map((p) =>
			(p.content ?? [])
				.map((n) =>
					n.type === "text" ? n.text : n.type === "hardBreak" ? "\n" : "",
				)
				.join(""),
		)
		.join("\n");

/** Text outside the box is selected: focus taken now would clear it, and the quote bar with it. */
function selectingOutside(box: Element | null): boolean {
	const sel = window.getSelection();
	return !!sel && !sel.isCollapsed && !box?.contains(sel.anchorNode);
}

/**
 * The box before the editor's code lands (#1101 category 12): the editor's own classes, so
 * nothing moves when it attaches, and what is typed here is the editor's starting text.
 */
function EditorStandIn({
	doc,
	placeholder,
	autoFocus,
	onDoc,
	keyMode,
	onSendKey,
	onFocusChange,
	onEngage,
}: {
	doc: ComposerDoc;
	placeholder: string;
	autoFocus?: boolean;
	onDoc: (doc: ComposerDoc) => void;
	keyMode: KeyMode;
	onSendKey: (now: boolean, repeat: boolean) => void;
	onFocusChange: (focused: boolean) => void;
	/** A key, a press or text in the box: the editor starts. */
	onEngage: () => void;
}) {
	// Focused the way the editor it stands in for is, once, at mount.
	const field = useRef<HTMLTextAreaElement>(null);
	const focusAtMount = useRef(autoFocus || standInHadFocus());
	useEffect(() => {
		if (
			focusAtMount.current &&
			!selectingOutside(field.current) &&
			(standInHadFocus() || document.activeElement === document.body)
		)
			field.current?.focus();
	}, []);
	return (
		<div className="w-full min-w-0 px-3 pt-2.5" data-testid="composer-editor">
			<textarea
				ref={field}
				aria-label={placeholder}
				placeholder={placeholder}
				readOnly={docHasChips(doc)}
				rows={1}
				value={docText(doc)}
				onChange={(e) => {
					onDoc(textDoc(e.target.value));
					onEngage();
				}}
				onFocus={() => onFocusChange(true)}
				onBlur={() => onFocusChange(false)}
				onPointerDown={onEngage}
				onKeyDown={(e) => {
					onEngage();
					const send = plainBoxSend(e.nativeEvent, e.currentTarget, keyMode);
					if (!send) return;
					e.preventDefault();
					onSendKey(send.now, e.nativeEvent.repeat);
				}}
				className={STAND_IN_FIELD}
				data-testid="composer-stand-in"
			/>
		</div>
	);
}
