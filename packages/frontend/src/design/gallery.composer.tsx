// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AskAction,
	type ChipAttrs,
	type ComposerDoc,
	type ComposerInline,
	type PendingAsk,
	type ReferenceHit,
	type ReferenceSearchResult,
	type ThreadStatusInfo,
	textDoc,
} from "@prismalens/contracts";
import { NodeSelection } from "@tiptap/pm/state";
import { EditorContent, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import type { ComponentProps, ReactNode } from "react";
import { PromptInputSubmit } from "@/components/ai/prompt-input";
import {
	type HeldLine,
	WaitingList,
} from "@/components/investigation/WaitingList";
import { SurfaceMore } from "@/components/kit/Surface";
import { AskActionCard } from "@/components/shared/AskActionCard";
import { AskDock } from "@/components/thread/composer/AskDock";
import { ComposerMenu } from "@/components/thread/composer/ComposerMenu";
import {
	type ContextChoice,
	ContextControl,
} from "@/components/thread/composer/ContextControl";
import { ConflictLine } from "@/components/thread/composer/chips";
import { DockLeadProvider } from "@/components/thread/composer/dock-lead";
import {
	ChipContext,
	type ChipFile,
	ChipView,
} from "@/components/thread/composer/editor/ChipView";
import { composerExtensions } from "@/components/thread/composer/editor/extensions";
import { QuotePicker } from "@/components/thread/composer/QuoteIn";
import { SEND_FACE } from "@/components/thread/composer/send-face";
import { FindBar } from "@/components/thread/find/FindBar";
import type {
	FindState,
	ThreadFind,
} from "@/components/thread/find/use-thread-find";
import { CommandPane } from "@/components/thread/panel/CommandPane";
import { ContextMeter } from "@/components/thread/session/ContextMeter";
import type { EditPlace } from "@/components/thread/use-message-edit";
import type { WaitingMessage } from "@/lib/investigation-events";
import { sendWords } from "@/lib/line-words";
import type { GallerySection } from "./gallery";
import { fixtureId } from "./gallery";

const THREAD = "00000000-0000-4000-8000-000000000001";
const noop = () => {};

const file = (name: string, type: string, size: number) =>
	new File([new Uint8Array(Math.min(size, 16))], name, { type });

const PIXEL =
	"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'><rect width='24' height='24' fill='%23888'/></svg>";

const PASTE = Array.from(
	{ length: 312 },
	(_, i) =>
		`2026-11-11T10:${String(i % 60).padStart(2, "0")}:00Z ERROR pool exhausted`,
).join("\n");

function Box({ children }: { children: ReactNode }) {
	return (
		<div className="max-w-[760px] rounded-[10px] bg-surface-3 px-3 pt-2.5 pb-2">
			{children}
		</div>
	);
}

const hit = (
	label: string,
	group: string,
	extra: Partial<ReferenceHit> = {},
): ReferenceHit => ({
	ref: { kind: "command", id: label.slice(1), label },
	group,
	why: "match",
	score: 1,
	...extra,
});

const MENU: ReferenceSearchResult = {
	hits: [
		hit("/compact", "PrismaLens", {
			source: "app",
			detail: "Compact the conversation",
		}),
		hit("/new", "PrismaLens", { source: "app", detail: "Start a new thread" }),
		hit("/review", "Codex", {
			source: "agent",
			detail: "Review the current changes",
			inputHint: "focus",
		}),
		hit("/init", "Codex", {
			source: "agent",
			detail: "Write an agents file (from the last run)",
		}),
	],
	truncated: false,
	unavailable: [
		{ source: "GitLab", message: "No token for gitlab.example.com" },
	],
};

const chip = (attrs: ChipAttrs): ComposerInline => ({ type: "chip", attrs });
const word = (text: string): ComposerInline => ({ type: "text", text });

const INLINE: ComposerInline[] = [
	word("compare "),
	chip({
		chip: "ref",
		ref: { kind: "thread", id: THREAD, label: "Pool exhaustion on api" },
	}),
	word(" with "),
	chip({
		chip: "ref",
		ref: {
			kind: "pull_request",
			id: "pr-1",
			label: "#123 · Raise the pool size",
		},
		url: "https://example.com/pr/123",
		tone: "Open",
	}),
	word(" and "),
	chip({
		chip: "file",
		key: "img",
		name: "grafana.png",
		type: "image/png",
		size: 812_000,
	}),
];

const FILES: ComposerInline[] = [
	chip({
		chip: "file",
		key: "paste",
		name: "pasted-text.txt",
		type: "text/plain",
		size: PASTE.length,
		pasted: PASTE,
	}),
	word(" "),
	chip({
		chip: "file",
		key: "dump",
		name: "core.dump",
		type: "application/octet-stream",
		size: 31_000_000,
		refusal: "Over 25 MB",
	}),
	word(" "),
	chip({
		chip: "quote",
		quote: {
			source: { threadId: THREAD, kind: "transcript" },
			text: "The pool hit its cap at 10:02",
		},
		cut: true,
	}),
];

/** A long paste folded into a chip mid-sentence (#1101). */
const FOLDED: ComposerInline[] = [
	word("check "),
	chip({
		chip: "file",
		key: "paste",
		name: "pasted-text.txt",
		type: "text/plain",
		size: PASTE.length,
		pasted: PASTE,
	}),
	word(" for the cause"),
];

const GALLERY_FILES: ReadonlyMap<string, ChipFile> = new Map([
	["img", { file: file("grafana.png", "image/png", 16), preview: PIXEL }],
	["diff", { file: file("deploy.diff", "text/plain", 16) }],
]);

/** A real composer line: the editor with chips inline; `chosenAt` puts a chip in the selected state. */
function ChipLine({
	parts,
	doc,
	chosenAt,
}: {
	parts?: ComposerInline[];
	/** A whole document instead of one line of parts. */
	doc?: ComposerDoc;
	chosenAt?: number;
}) {
	const editor = useEditor({
		extensions: composerExtensions({
			chipView: ReactNodeViewRenderer(ChipView, { as: "span" }),
			placeholder: () => "",
		}),
		content: doc ?? {
			type: "doc",
			content: [{ type: "paragraph", content: parts }],
		},
		immediatelyRender: false,
		editorProps: {
			attributes: {
				class: "composer-editor text-body leading-6 text-text-1",
				"aria-label": "Composer example",
			},
		},
		onCreate: ({ editor: ed }) => {
			if (chosenAt === undefined) return;
			ed.view.dispatch(
				ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, chosenAt)),
			);
		},
	});
	return (
		<ChipContext.Provider
			value={{
				files: GALLERY_FILES,
				pasteAsText: noop,
				pasteRefusal: () => null,
			}}
		>
			<EditorContent editor={editor} />
		</ChipContext.Provider>
	);
}

const ask = (over: Partial<PendingAsk>): PendingAsk => ({
	askId: crypto.randomUUID(),
	threadId: THREAD,
	kind: "question",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Which environment should I check?",
	openedAt: "2026-11-11T10:00:00.000Z",
	...over,
});

const QUESTION = ask({
	questions: [
		{
			id: "env",
			prompt: "Which environment should I check?",
			multiSelect: false,
			allowOther: true,
			options: [
				{ id: "prod", label: "Production" },
				{ id: "staging", label: "Staging" },
			],
		},
	],
});
const APPROVAL = ask({
	kind: "permission",
	title: "Run kubectl rollout restart deploy/api",
	detail: "kubectl rollout restart deploy/api",
	permission: {
		toolKind: "execute",
		options: [
			{ optionId: "a", name: "Allow", kind: "allow_once" },
			{ optionId: "d", name: "Deny", kind: "reject_once" },
		],
		identity: "h1",
	},
});
const SCRIPT = [
	"python3 - <<'PY'",
	"import csv, pathlib",
	"rows = list(csv.DictReader(open('orders.csv')))",
	...Array.from(
		{ length: 24 },
		(_, i) => `total_${i} = sum(float(r['line_${i}']) for r in rows)`,
	),
	"pathlib.Path('totals.txt').write_text(str(total_0))",
	"PY",
].join("\n");
const ONCE: NonNullable<PendingAsk["permission"]>["options"] = [
	{ optionId: "a", name: "Allow", kind: "allow_once" },
	{ optionId: "d", name: "Deny", kind: "reject_once" },
];
const PLACE = { cwd: "/home/ada/shop", branch: "fix/cart-totals" };
const COMMANDS: { id: string; title: string; ask: PendingAsk }[] = [
	{
		id: "ask-command-short",
		title: "A command, where it runs and what Always covers",
		ask: ask({
			kind: "permission",
			title: "pnpm test cart",
			permission: {
				toolKind: "execute",
				command: "pnpm test cart",
				options: ONCE,
				...PLACE,
				says: "Run the cart tests",
				allow: { kind: "command", rule: "pnpm test", label: "pnpm test" },
			},
		}),
	},
	{
		id: "ask-command-long",
		title: "A long command keeps its two ends",
		ask: ask({
			// Its "Read all" link carries the id, and the snapshot holds the link.
			askId: "00000000-0000-4000-8000-0000000000a1",
			kind: "permission",
			title: SCRIPT,
			permission: {
				toolKind: "execute",
				command: SCRIPT,
				options: ONCE,
				...PLACE,
				says: "Add up every order line and save the total",
				allow: { kind: "exact", rule: "h", label: SCRIPT.slice(0, 199) },
			},
		}),
	},
	{
		id: "ask-command-push",
		title: "The agent's own push to another branch",
		ask: ask({
			kind: "permission",
			title: "git push origin HEAD:main",
			permission: {
				toolKind: "execute",
				command: "git push origin HEAD:main",
				options: ONCE,
				...PLACE,
				allow: {
					kind: "exact",
					rule: "h",
					label: "git push origin HEAD:main",
				},
				action: {
					kind: "push",
					host: "github",
					repository: "ada/shop",
					repositoryUrl: "https://github.com/ada/shop",
					head: "fix/cart-totals",
					base: "main",
					commits: 2,
				},
			},
		}),
	},
	{
		id: "ask-command-commit",
		title: "The agent's own commit",
		ask: ask({
			kind: "permission",
			title: 'git commit -m "Round totals per line"',
			permission: {
				toolKind: "execute",
				command: 'git commit -m "Round totals per line"',
				options: ONCE,
				...PLACE,
				action: {
					kind: "commit",
					head: "fix/cart-totals",
					message: "Round totals per line",
					changes: {
						total: 1,
						additions: 12,
						deletions: 3,
						files: [{ path: "src/cart.ts", additions: 12, deletions: 3 }],
					},
				},
			},
		}),
	},
];
/** Raw MCP tool ids the agent names its asks by: the dock reads them as words (#1105). */
const MCP_OTHER = ask({
	kind: "permission",
	title: "mcp__github__create_issue",
	permission: {
		toolKind: "other",
		options: [
			{ optionId: "a", name: "Allow", kind: "allow_once" },
			{ optionId: "d", name: "Deny", kind: "reject_once" },
		],
		identity: "h2",
	},
});
const MCP_OURS = ask({
	kind: "permission",
	title: "mcp__prismalens__pl_cron_create",
	permission: {
		toolKind: "other",
		options: [
			{ optionId: "a", name: "Allow", kind: "allow_once" },
			{ optionId: "d", name: "Deny", kind: "reject_once" },
		],
		identity: "h3",
	},
});
const PLAN = ask({
	kind: "permission",
	title: "Plan ready",
	permission: {
		toolKind: "switch_mode",
		variant: "plan",
		options: [{ optionId: "a", name: "Approve", kind: "allow_once" }],
	},
});
const INPUT = ask({
	kind: "input",
	title: "Where should the report go?",
	input: {
		schema: {
			type: "object",
			properties: {
				channel: { type: "string", title: "Channel" },
				urgent: { type: "boolean", title: "Urgent" },
			},
		},
	},
});
const SECRET = ask({
	kind: "secret",
	source: { kind: "tool", tool: "pl_secret_request", requestId: "r" },
	title: "GRAFANA_TOKEN: to read the dashboards",
});
const SHOP = {
	host: "github",
	repository: "acme/shop",
	repositoryUrl: "https://github.com/acme/shop",
	head: "fix/cart-totals",
	base: "main",
	commits: 4,
	changes: {
		total: 3,
		additions: 42,
		deletions: 8,
		files: [
			{ path: "src/cart.ts", additions: 30, deletions: 6 },
			{ path: "src/totals.ts", additions: 8, deletions: 2 },
			{ path: "src/totals.test.ts", additions: 4, deletions: 0 },
		],
	},
} as const;
const SHOP_PR = {
	...SHOP,
	number: 7,
	url: "https://github.com/acme/shop/pull/7",
	title: "Round cart totals per line",
	reviews: [{ login: "ana", state: "approved" as const }],
};
const GREEN = { total: 12, failed: 0, running: 0, passed: 12, failing: [] };

/** What each approval that names its action draws; the last ones leave out what the host never said. */
const ACTIONS: { id: string; title: string; action: unknown }[] = [
	{
		id: "ask-action-merge",
		title: "Merge",
		action: { kind: "merge", method: "squash", ...SHOP_PR, checks: GREEN },
	},
	{
		id: "ask-action-merge-failing",
		title: "Merge while checks fail",
		action: {
			kind: "merge",
			method: "squash",
			...SHOP_PR,
			checks: {
				total: 12,
				failed: 2,
				running: 0,
				passed: 10,
				failing: ["build", "unit tests"],
			},
		},
	},
	{
		id: "ask-action-auto-merge-on",
		title: "Merge when checks pass",
		action: {
			kind: "auto_merge_on",
			method: "squash",
			...SHOP_PR,
			checks: { total: 12, failed: 0, running: 3, passed: 9, failing: [] },
		},
	},
	{
		id: "ask-action-auto-merge-off",
		title: "Turn off auto-merge",
		action: { kind: "auto_merge_off", ...SHOP_PR, checks: GREEN },
	},
	{
		id: "ask-action-mark-ready",
		title: "Mark ready for review",
		action: { kind: "mark_ready", ...SHOP_PR, checks: GREEN },
	},
	{
		id: "ask-action-open",
		title: "Open a pull request",
		action: { kind: "open_pr", ...SHOP, title: "Round cart totals per line" },
	},
	{ id: "ask-action-push", title: "Push", action: { kind: "push", ...SHOP } },
	{
		id: "ask-action-undo",
		title: "Undo a turn",
		action: {
			kind: "undo_turn",
			turn: 3,
			changes: {
				total: 2,
				files: [
					{ path: "src/cart.ts", additions: 12, deletions: 3 },
					{ path: "src/totals.ts", additions: 5, deletions: 1 },
				],
			},
		},
	},
	{
		id: "ask-action-undo-many",
		title: "Undo a turn that changed many files",
		action: {
			kind: "undo_turn",
			turn: 3,
			changes: { ...SHOP.changes, total: 60 },
		},
	},
	{
		id: "ask-action-bare",
		title: "A host that said little: only what is known",
		action: {
			kind: "merge",
			method: "merge",
			host: "gitlab",
			repository: "acme/shop",
			number: 7,
			url: "https://gitlab.com/acme/shop/-/merge_requests/7",
			base: "main",
		},
	},
	{
		id: "ask-action-long",
		title: "Long names",
		action: {
			kind: "merge",
			method: "rebase",
			...SHOP_PR,
			title:
				"Round cart totals per line so a discount of a third never adds up to a cent more than the order",
			head: "fix/cart-totals-round-per-line-before-the-discount-applies",
			checks: GREEN,
		},
	},
];
const actionAsk = (action: unknown): PendingAsk =>
	ask({
		kind: "permission",
		title: "Finish the pull request",
		source: { kind: "tool", tool: "pl_pr_finish", requestId: THREAD },
		permission: {
			toolKind: "other",
			options: [],
			identity: "action",
			action: action as NonNullable<PendingAsk["permission"]>["action"],
		},
	});

const HOST = ask({
	...APPROVAL,
	askId: crypto.randomUUID(),
	requiresHost: true,
});

/** UI 1's states in the gallery (#1024). Only UI 1 edits this file. */
const MARKDOWN = textDoc(
	[
		"Why does **checkout** time out? The pool is set in `db.ts`:",
		"",
		"```ts",
		"export const pool = createPool({ max: 5 });",
		"```",
		"",
		"- check _p99_ on [the dashboard](https://example.com/d/orders)",
		"- then ~~restart~~ raise `max` to 20",
	].join("\n"),
);

/** A placed image and file inside the text (#1101): sent in this order. */
const PLACED: ComposerInline[] = [
	word("the p99 jumps here "),
	chip({
		chip: "file",
		key: "img",
		name: "grafana.png",
		type: "image/png",
		size: 812_000,
	}),
	word(" right after this deploy "),
	chip({
		chip: "file",
		key: "diff",
		name: "deploy.diff",
		type: "text/plain",
		size: 1_200,
	}),
	word(", so compare the two"),
];

/** One find bar per state: the bar paints what the search reports, so a plain object draws each. */
const find = (s: Partial<FindState>): ThreadFind => ({
	open: true,
	query: "orders_created_at",
	caseSensitive: false,
	scope: "all",
	status: "ready",
	total: 12,
	active: 2,
	hits: [
		["0001", 3],
		["0007", 9],
	],
	focus: 0,
	current: null,
	openFind: noop,
	close: noop,
	setQuery: noop,
	setCase: noop,
	setScope: noop,
	next: noop,
	prev: noop,
	retry: noop,
	...s,
});

const FINDS: { id: string; title: string; find: ThreadFind }[] = [
	{ id: "find-hits", title: "Hits: the third of 12", find: find({}) },
	{
		id: "find-before-move",
		title: "Counted, no move yet; Match case on, Tools only",
		find: find({ active: -1, caseSensitive: true, scope: "tools" }),
	},
	{
		id: "find-counting",
		title: "Counting, nothing found yet",
		find: find({ status: "counting", total: 0, active: -1, hits: [] }),
	},
	{
		id: "find-counting-hits",
		title: "Counting, the first page in",
		find: find({ status: "counting", total: 40, active: 0 }),
	},
	{
		id: "find-none",
		title: "No match",
		find: find({ query: "zzz", total: 0, active: -1, hits: [] }),
	},
	{
		id: "find-error",
		title: "The search failed: Retry",
		find: find({ status: "error", total: 0, active: -1, hits: [] }),
	},
	{
		id: "find-empty",
		title: "Opened, nothing typed",
		find: find({ query: "", status: "idle", total: 0, active: -1, hits: [] }),
	},
];

const ASK_AT = "2026-11-11T10:00:00.000Z";
/** Three questions in one ask: one pick with long reasons, several picks, and a pick or your own words. */
const MULTI = ask({
	askId: "4b9e2c1a-7d3f-4e58-9a06-1c2b3d4e5f60",
	title: "Before I change the pool, three questions",
	openedAt: ASK_AT,
	questions: [
		{
			id: "env",
			header: "Environment",
			prompt: "Which environment should I check first?",
			multiSelect: false,
			allowOther: false,
			options: [
				{
					id: "prod",
					label: "Production",
					description:
						"Where the p99 rise was seen. Reading its pool metrics needs the read-only Grafana token, and nothing there is changed; the query plan is read with EXPLAIN only, never ANALYZE, so no statement runs twice.",
				},
				{
					id: "staging",
					label: "Staging",
					description:
						"Has the same deploy and a copy of last week's orders, so the slow query can run there with ANALYZE without touching customers.",
				},
			],
		},
		{
			id: "checks",
			header: "Checks",
			prompt: "Which checks should run after the change?",
			multiSelect: true,
			allowOther: false,
			options: [
				{ id: "unit", label: "Unit tests" },
				{ id: "e2e", label: "Checkout e2e" },
				{ id: "load", label: "Load test, 5 min" },
				{ id: "lint", label: "Lint" },
			],
		},
		{
			id: "size",
			header: "Pool size",
			prompt: "What should the pool's max be?",
			multiSelect: false,
			allowOther: true,
			options: [
				{ id: "20", label: "20" },
				{ id: "40", label: "40" },
			],
		},
	],
});
const ENDED = ask({
	askId: "5c0f3d2b-8e4a-4f69-8b17-2d3c4e5f6071",
	openedAt: ASK_AT,
	questions: QUESTION.questions,
});

const used = 261_000;
const CHOICES: {
	id: string;
	title: string;
	choice: ContextChoice;
	compact: boolean;
}[] = [
	{
		id: "context-keep",
		title: "Keep: the agent can compact, not chosen",
		choice: { used, size: 400_000, autoAt: 85, canCompact: true },
		compact: false,
	},
	{
		id: "context-compact",
		title: "Compact first, near the agent's own compaction point",
		choice: { used: 330_000, size: 400_000, autoAt: 85, canCompact: true },
		compact: true,
	},
	{
		id: "context-fresh",
		title: "Summarize: no compact command, a fresh start instead",
		choice: { used, size: 400_000, canCompact: false, canFresh: true },
		compact: true,
	},
	{
		id: "context-cannot",
		title: "This agent can't compact: Keep, inert",
		choice: { used, size: 400_000, canCompact: false },
		compact: false,
	},
	{
		id: "context-no-window",
		title: "Window size not reported: no share on the ring",
		choice: { used, canCompact: true },
		compact: false,
	},
];

const command = (id: string, detail: string) =>
	hit(`/${id}`, "Codex", { source: "agent", detail });
/** Eight agent commands, untyped: five show, the rest wait for typing. */
const MANY: ReferenceSearchResult = {
	hits: [
		hit("/compact", "PrismaLens", {
			source: "app",
			detail: "Compact the conversation",
		}),
		command("review", "Review the current changes"),
		command("init", "Write an agents file"),
		command("diff", "Show the working diff"),
		command("model", "Choose a model"),
		command("status", "Show the session's status"),
		command("mention", "Mention a file"),
		command("approvals", "Choose what runs without asking"),
		command("logout", "Sign out"),
	],
	truncated: false,
	unavailable: [],
};
const threadHit = (id: string, label: string): ReferenceHit => ({
	ref: { kind: "thread", id, label },
	group: "Threads",
	why: "open",
	score: 1,
});
const THREAD_HITS: ReferenceSearchResult = {
	hits: [
		threadHit("t1", "Checkout p99 after deploy"),
		threadHit("t2", "Pool size review"),
		threadHit("t3", "Payments 502s"),
	],
	truncated: false,
	unavailable: [],
};
const HIT_STATUSES: Record<string, ThreadStatusInfo> = {
	t1: { status: "working" },
	t2: { status: "question" },
	t3: { status: "failed" },
};
const NONE: ReferenceSearchResult = {
	hits: [],
	truncated: false,
	unavailable: [],
};

const menu = (
	trigger: "/" | "@" | "#",
	query: string,
	result: ReferenceSearchResult,
	statuses?: Record<string, ThreadStatusInfo>,
) => (
	<ComposerMenu
		trigger={trigger}
		query={query}
		result={result}
		loading={false}
		failed={null}
		active={0}
		onActive={noop}
		onPick={noop}
		statuses={statuses}
	/>
);

function Stage({
	id,
	caption,
	children,
}: {
	id: string;
	caption: string;
	children: ReactNode;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-2" data-kit-state={id}>
			<span className="text-meta text-text-3">{caption}</span>
			<div>{children}</div>
		</div>
	);
}

/** Composer states mapped from the thread page (find, asks, context, menus). */
const composerStates: GallerySection[] = [
	{
		id: "find-bar",
		title: "Find in thread: each state of the bar",
		render: () => (
			<div className="flex max-w-[760px] flex-col gap-3">
				{FINDS.map((f) => (
					<Stage key={f.id} id={f.id} caption={f.title}>
						<FindBar find={f.find} onClose={noop} />
					</Stage>
				))}
			</div>
		),
	},
	{
		id: "composer-asks-more",
		title: "Asks at the box: three questions, ended with its run",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				<Stage
					id="ask-questions"
					caption="Three questions: one pick, several, or other"
				>
					<Box>
						<AskDock asks={[MULTI]} threadId={THREAD} agent="Codex" />
					</Box>
				</Stage>
				<Stage id="ask-ended" caption="Its run ended: nothing to answer">
					<Box>
						<AskDock asks={[ENDED]} threadId={THREAD} agent="Codex" ended />
					</Box>
				</Stage>
			</div>
		),
	},
	{
		id: "composer-context",
		title: "Context in the footer: each choice, and the meter per cache state",
		render: () => (
			<div className="flex flex-col gap-3">
				<div className="flex flex-wrap gap-4">
					{CHOICES.map((c) => (
						<Stage key={c.id} id={c.id} caption={c.title}>
							<ContextControl
								choice={c.choice}
								compact={c.compact}
								onCompact={noop}
								onBreakdown={noop}
							/>
						</Stage>
					))}
				</div>
				{/* The cache line and Compacting show in each meter's dialog, which a click opens; the snapshot holds the meters only. */}
				<Stage
					id="context-meter-states"
					caption="Meters for cache cold, cache unknown, then Compacting; a click opens each one's dialog"
				>
					<div className="flex gap-4">
						<span className="contents" data-testid="gallery-context-cold">
							<ContextMeter
								usage={{ used: 152_000, size: 200_000 }}
								autoAt={85}
								session={{ cache: "cold", compactCommand: "/compact" }}
								onCompact={noop}
							/>
						</span>
						<span className="contents" data-testid="gallery-context-unknown">
							<ContextMeter
								usage={{ used: 152_000, size: 200_000 }}
								autoAt={85}
								session={{ cache: "unknown", compactCommand: "/compact" }}
								cacheUntil="14:05"
								onCompact={noop}
							/>
						</span>
						<span className="contents" data-testid="gallery-context-compacting">
							<ContextMeter
								usage={{ used: 186_000, size: 200_000 }}
								autoAt={85}
								session={{ cache: "warm", compactCommand: "/compact" }}
								onCompact={noop}
								compacting
							/>
						</span>
					</div>
				</Stage>
			</div>
		),
	},
	{
		id: "composer-menu-more",
		title:
			"Composer menu: nothing recent, no git host, more commands, thread states",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				<Stage id="menu-nothing-recent" caption="@ untyped, nothing used yet">
					{menu("@", "", NONE)}
				</Stage>
				<Stage
					id="menu-connect-host"
					caption="# untyped, no git host connected"
				>
					{menu("#", "", NONE)}
				</Stage>
				<Stage
					id="menu-more-commands"
					caption="/ untyped: five of the agent's commands, then type to filter"
				>
					{menu("/", "", MANY)}
				</Stage>
				<Stage
					id="menu-thread-states"
					caption="@ threads, each with its status"
				>
					{menu("@", "pay", THREAD_HITS, HIT_STATUSES)}
				</Stage>
			</div>
		),
	},
	{
		id: "quote-in-states",
		title: "Quote in another thread: no threads, loading, failed",
		render: () => (
			<div className="grid max-w-[760px] gap-3 md:grid-cols-3">
				{(
					[
						{
							id: "quote-in-none",
							title: "No other thread",
							loading: false,
							failed: false,
						},
						{
							id: "quote-in-loading",
							title: "Threads loading",
							loading: true,
							failed: false,
						},
						{
							id: "quote-in-failed",
							title: "Threads didn't load: Retry",
							loading: false,
							failed: true,
						},
					] as const
				).map(({ id, title, loading, failed }) => (
					<Stage key={id} id={id} caption={title}>
						<div className="rounded-pool bg-surface-2">
							<QuotePicker
								threads={[]}
								loading={loading}
								failed={failed}
								onRetry={noop}
								query=""
								onQuery={noop}
								onNew={noop}
								onPick={noop}
							/>
						</div>
					</Stage>
				))}
			</div>
		),
	},
];

const waits = (
	key: string,
	text: string,
	ago: number,
	more: Partial<WaitingMessage> = {},
): WaitingMessage => ({
	key,
	messageId: key,
	kind: "person",
	text,
	attachments: [],
	at: new Date(Date.now() - ago * 60_000).toISOString(),
	why: "Behind 1 other",
	canSendNow: true,
	...more,
});
const LINE: WaitingMessage[] = [
	waits("w1", "Also check the pool size on checkout-api", 190, {
		attachments: [
			{ id: "f1", name: "pool.log", mimeType: "text/plain", size: 1200 },
		],
	}),
	waits("w2", "The staging token is rotated, use the new one", 121, {
		kind: "thread",
		from: "Fix the login page",
	}),
	waits("w3", "Nightly check", 40, {
		kind: "schedule",
		from: "Schedule",
		noEdit: true,
	}),
	waits("w4", "Then write the changelog entry", 4),
	waits("w5", "2 checks failed on Shared connection pool", 12, {
		kind: "pr",
		from: "Pull request",
		noEdit: true,
	}),
	waits("w6", "Leave the old pool in place for now", 0),
];
const stoppedBy = (
	by: HeldLine["paused"]["by"],
	cause: HeldLine["paused"]["cause"] = "stop",
): HeldLine => ({
	paused: { by, cause, since: "2026-12-20T09:14:00.000Z" },
	onContinue: noop,
});
const YOU = stoppedBy({ kind: "person" });
const editingAs = (
	places: Record<string, EditPlace>,
): NonNullable<ComponentProps<typeof WaitingList>["editing"]> => ({
	open: null,
	placeOf: (m) => places[m.key] ?? null,
	start: noop,
	cancel: noop,
	changed: noop,
	save: async () => {},
	removed: noop,
	pending: false,
});
const WAITING: ({ id: string; title: string; empty?: boolean } & ComponentProps<
	typeof WaitingList
>)[] = [
	{ id: "waiting-working", title: "Working", queued: LINE.slice(0, 2) },
	{
		id: "waiting-box-is-empty",
		title: "The message box is empty",
		empty: true,
		queued: LINE.slice(0, 2),
	},
	{
		id: "waiting-stopped-by-you",
		title: "Stopped by you",
		held: { ...YOU, jobs: 2 },
		queued: LINE,
	},
	{
		id: "waiting-stopped-by-a-thread",
		title: "Stopped by a thread",
		held: stoppedBy({
			kind: "thread",
			name: "Move the checkout service to the shared connection pool and retire the old one",
		}),
		queued: LINE.slice(0, 1),
	},
	{
		id: "waiting-last-run-failed",
		title: "The last run failed",
		held: stoppedBy({ kind: "system" }, "failed_run"),
		queued: LINE.slice(0, 1),
	},
	{
		id: "waiting-edits",
		title: "Edits: left, elsewhere and here",
		queued: LINE.slice(0, 4),
		editing: editingAs({ w1: "left", w2: "elsewhere", w4: "here" }),
	},
	{
		id: "waiting-view-only",
		title: "A device that may only watch",
		held: YOU,
		viewOnly: true,
		queued: LINE.slice(0, 2),
	},
	{
		id: "waiting-not-continued",
		title: "Continue didn't work",
		held: { ...YOU, error: "PrismaLens can't be reached. Try again." },
		queued: LINE.slice(0, 1),
	},
];

export const composerGallery: GallerySection[] = [
	{
		id: "composer-markdown",
		title: "Markdown in the box, styled as typed",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				<Box>
					<ChipLine doc={MARKDOWN} />
				</Box>
				<Box>
					<ChipLine parts={PLACED} />
				</Box>
			</div>
		),
	},
	{
		id: "composer-waiting",
		title: "Messages that wait, above the message box",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				{WAITING.map(({ id, title, empty, editing, ...line }) => (
					<Stage key={id} id={id} caption={title}>
						<Box>
							<DockLeadProvider lead="send" empty={empty} setAskWaiting={noop}>
								<WaitingList
									runId={THREAD}
									nowLabel="Send now, stops Codex's work"
									editing={editing ?? editingAs({})}
									{...line}
								/>
							</DockLeadProvider>
						</Box>
					</Stage>
				))}
			</div>
		),
	},
	{
		id: "composer-send",
		title: "The send button: Send, Add to queue, Save, and a phone's menu",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				<Box>
					<div className="flex justify-end gap-2">
						{Object.entries(SEND_FACE).map(([face, { label, icon: Icon }]) => (
							<PromptInputSubmit
								key={face}
								type="button"
								variant="default"
								aria-label={label}
							>
								<Icon className="size-4" />
							</PromptInputSubmit>
						))}
					</div>
				</Box>
				<div className="h-[72px]">
					<SurfaceMore
						id="composer.send"
						ctx={{
							label: sendWords("working", "Codex").nowLabel,
							sendNow: noop,
							facts: { is: { sendable: true } },
						}}
						open
						align="start"
						trigger={
							<button
								type="button"
								className="inline-flex h-6 items-center rounded-control bg-surface-4 px-1.5 text-meta text-text-1"
							>
								Held on a phone
							</button>
						}
					/>
				</div>
			</div>
		),
	},
	{
		id: "composer-paste-fold",
		title: "A folded paste and its expand control",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				<Box>
					<ChipLine parts={FOLDED} />
				</Box>
				<Box>
					<ChipLine parts={FOLDED} chosenAt={7} />
				</Box>
				<div className="h-[150px]">
					<SurfaceMore
						id="attachment.chip"
						ctx={{
							open: noop,
							remove: noop,
							text: "Pasted text",
							expand: noop,
							facts: { is: { folded: true, overLimit: false } },
						}}
						open
						align="start"
						trigger={
							<button
								type="button"
								className="inline-flex h-6 items-center rounded-control bg-surface-4 px-1.5 text-meta text-text-1"
							>
								Pasted text, 312 lines
							</button>
						}
					/>
				</div>
			</div>
		),
	},
	{
		id: "composer-chips",
		title: "Composer chips, inline",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				<Box>
					<ChipLine parts={INLINE} />
				</Box>
				<Box>
					<ChipLine parts={INLINE} chosenAt={9} />
				</Box>
				<Box>
					<ChipLine parts={FILES} />
				</Box>
				<Box>
					<ChipLine
						parts={[
							chip({
								chip: "command",
								name: "review",
								source: "agent",
								group: "Codex",
								inputHint: "[commit|branch|pr]",
							}),
						]}
					/>
				</Box>
			</div>
		),
	},
	{
		id: "composer-menu",
		title: "Composer menu",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				<ComposerMenu
					trigger="/"
					query=""
					result={MENU}
					loading={false}
					failed={null}
					active={0}
					onActive={noop}
					onPick={noop}
				/>
				<ComposerMenu
					trigger="@"
					query="zzz"
					result={{ hits: [], truncated: false, unavailable: [] }}
					loading={false}
					failed={null}
					active={0}
					onActive={noop}
					onPick={noop}
				/>
				<ComposerMenu
					trigger="@"
					query="pr"
					result={undefined}
					loading
					failed={null}
					active={0}
					onActive={noop}
					onPick={noop}
				/>
				<ComposerMenu
					trigger="#"
					query="12"
					result={undefined}
					loading={false}
					failed="Network error"
					active={0}
					onActive={noop}
					onPick={noop}
				/>
			</div>
		),
	},
	{
		id: "composer-asks",
		title: "Asks at the box",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				{[
					QUESTION,
					APPROVAL,
					MCP_OTHER,
					MCP_OURS,
					PLAN,
					INPUT,
					SECRET,
					HOST,
				].map((a) => (
					<Box key={a.askId}>
						<AskDock asks={[a]} threadId={THREAD} agent="Codex" />
					</Box>
				))}
				<Box>
					<AskDock
						asks={[QUESTION, APPROVAL, PLAN]}
						threadId={THREAD}
						agent="Codex"
					/>
				</Box>
			</div>
		),
	},
	{
		id: "ask-commands",
		title: "An agent's commands",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				{COMMANDS.map((c) => (
					<Stage key={c.id} id={c.id} caption={c.title}>
						<Box>
							<AskDock
								asks={[c.ask]}
								threadId={THREAD}
								agent="Codex"
								harness="codex"
								project="acme/shop"
								accessLevel="supervised"
							/>
						</Box>
					</Stage>
				))}
			</div>
		),
	},
	{
		id: "ask-command-whole",
		title: "A long command, whole, in the right panel",
		render: () => (
			<div className="flex h-[420px] max-w-[560px] flex-col rounded-pool bg-surface-1">
				<CommandPane
					threadId={THREAD}
					askId={COMMANDS[1]?.ask.askId ?? ""}
					asks={COMMANDS.map((c) => c.ask)}
					events={[]}
					agent="codex"
				/>
			</div>
		),
	},
	{
		id: "ask-actions",
		title: "Approvals that name their action",
		render: () => (
			<div className="grid max-w-[760px] gap-3">
				{ACTIONS.map((a) => (
					<Stage key={a.id} id={a.id} caption={a.title}>
						<Box>
							<AskDock
								asks={[actionAsk(a.action)]}
								threadId={THREAD}
								agent="Codex"
								accessLevel="supervised"
							/>
						</Box>
					</Stage>
				))}
				<Stage id="ask-action-row" caption="Beside a sidebar row">
					<div className="floating w-[320px] max-w-full rounded-pool p-3">
						<AskActionCard
							action={ACTIONS[0]?.action as AskAction}
							threadId={THREAD}
							wide={26}
							busy={false}
							keys={{ approve: "Y", decline: "N" }}
							onApprove={noop}
							onDecline={noop}
							testIds={{ approve: "row-yes", decline: "row-no" }}
						/>
					</div>
				</Stage>
			</div>
		),
	},
	{
		id: "composer-conflict",
		title: "Draft changed elsewhere",
		render: () => <ConflictLine onKeepMine={noop} onUseTheirs={noop} />,
	},
	{
		id: "quote-in",
		title: "Quote in another thread: New thread, then any thread (#1195)",
		render: () => (
			<div className="max-w-[520px] rounded-pool bg-surface-2">
				<QuotePicker
					threads={[
						{
							id: fixtureId("t1"),
							title: "Checkout p99 after deploy",
							kind: "chat",
						},
						{ id: fixtureId("t2"), title: "Pool size review", kind: "report" },
						{ id: fixtureId("t3"), title: "Payments 502s", kind: "chat" },
					]}
					loading={false}
					query=""
					onQuery={noop}
					onNew={noop}
					onPick={noop}
				/>
			</div>
		),
	},
	...composerStates,
];
