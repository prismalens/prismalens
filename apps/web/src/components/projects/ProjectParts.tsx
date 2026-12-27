// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectActivity, Repository } from "@prismalens/wire";
/** What the list, a project's page and Add project all draw of a project. */
import { codeHostNamed } from "@prismalens/wire/config/code-hosts";
import {
	Folder,
	Folders,
	FolderX,
	HardDrive,
	type LucideIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { BrandMark } from "@/components/icons/brand-marks";
import { MARK_TONE_CLASS, MARKS } from "@/components/kit/marks";
import { pickerList } from "@/components/kit/Picker";
import { KitPopover } from "@/components/kit/Popover";
import { Status } from "@/components/kit/Status";
import { hostKind } from "@/components/settings/source-words";
import { Hint } from "@/components/shared/Hint";
import type { MarkSize } from "@/components/shared/mark-size";
import { Press } from "@/components/shared/Press";
import { Stay, Swap } from "@/components/shared/Stay";
import { cn } from "@/lib/utils";

export const SMALL =
	"flex h-7 shrink-0 items-center justify-center rounded-control outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset data-[state=open]:bg-surface-3 touch:h-11";
/** Cut short where a hover can show the rest; a phone wraps it. */
export const WRAP =
	"min-w-0 truncate max-md:whitespace-normal max-md:wrap-anywhere";

/** GitHub, GitLab, or the host's own name. */
export const hostName = (host: string) => codeHostNamed(host)?.name ?? host;

/** A code host's logo; without a host, or one with none, Git's. */
export function HostLogo({
	host,
	size = "row",
}: {
	host?: string;
	size?: MarkSize;
}) {
	return <BrandMark id={host ? hostKind(host) : "git"} size={size} />;
}

/** Why a project's folder can't be reached, in the words its page uses too. */
export const LOST = {
	gone: { word: "Not found", Icon: FolderX },
	away: { word: "Drive not connected", Icon: HardDrive },
} as const satisfies Record<string, { word: string; Icon: LucideIcon }>;

type Placed = Pick<
	Repository,
	"place" | "missing" | "plain" | "repositories" | "url" | "subPath"
>;

/** Set once its folder can't be reached; `missing` is what the last start found. */
export function lostOf(p: Placed): keyof typeof LOST | null {
	const state = p.place?.state;
	if (state === "gone" || state === "away") return state;
	return p.missing && state !== "here" ? "gone" : null;
}

/** A Windows path in its own slashes: git answers with the others. */
export const ownSlashes = (path: string) =>
	/^[A-Za-z]:/.test(path) ? path.replaceAll("/", "\\") : path;

export const pathOf = (p: Pick<Repository, "url" | "subPath">) =>
	ownSlashes(p.subPath ? `${p.url}/${p.subPath}` : p.url);

/** Where a project's code lives: one icon and one line. */
export function SourceLine({ p, shown }: { p: Repository; shown: string }) {
	const lost = lostOf(p);
	const remote = p.place?.remote;
	// A name that carries its owner says the repository already, so the line says where it is.
	const where = p.repositories
		? `${p.repositories} repositories`
		: remote && remote.name !== shown
			? remote.name
			: null;
	const Lost = lost && LOST[lost].Icon;
	return (
		<span
			className={cn(
				"flex min-w-0 items-center gap-x-1.5 text-meta",
				lost ? "text-warn max-md:flex-wrap" : "text-text-3",
			)}
			data-testid="project-row-source"
		>
			<Swap
				is={
					lost ?? (p.repositories ? "several" : (remote?.host ?? `${p.plain}`))
				}
			>
				{Lost ? (
					<Lost aria-hidden className="size-3.5" />
				) : p.repositories ? (
					<Folders aria-hidden className="size-3.5" />
				) : p.plain ? (
					<Folder aria-hidden className="size-3.5" />
				) : (
					<HostLogo host={remote?.host} />
				)}
			</Swap>
			<span className="sr-only">
				{p.plain ? "Folder" : remote ? hostName(remote.host) : "Git"}
			</span>
			{lost ? (
				<span className="shrink-0" data-testid="project-row-missing">
					{LOST[lost].word}
				</span>
			) : (
				where && (
					<span
						className={p.repositories ? "shrink-0" : "min-w-0 wrap-anywhere"}
					>
						{where}
					</span>
				)
			)}
			{(lost || !where || p.repositories) && (
				<span
					className={cn(
						WRAP,
						"text-text-3",
						p.repositories && !lost && "max-md:hidden",
					)}
					// The row's own hint shows the whole path.
					data-full-text=""
				>
					{pathOf(p)}
				</span>
			)}
		</span>
	);
}

const count = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

/** One place with its own width, so what comes and goes in it moves nothing beside it. */
function Slot({
	show,
	label,
	onPress,
	children,
	n,
	testId,
}: {
	show: boolean;
	label: string;
	onPress: () => void;
	children: ReactNode;
	n: number;
	testId: string;
}) {
	return (
		<span className="flex w-9 shrink-0 justify-start">
			<Stay show={show}>
				<Hint label={label}>
					<Press
						aria-label={label}
						onClick={onPress}
						className={cn(
							SMALL,
							"relative z-10 min-w-7 gap-1 px-1.5 text-meta text-text-1 tabular-nums",
						)}
						data-testid={testId}
					>
						{children}
						{n > 1 && n}
					</Press>
				</Hint>
			</Stay>
		</span>
	);
}

export function WaitSlot({ n, onPress }: { n: number; onPress: () => void }) {
	return (
		<Slot
			show={n > 0}
			n={n}
			label={`${count(n, "thread waits", "threads wait")} for you`}
			onPress={onPress}
			testId="project-waits"
		>
			<Status kind="question" showWord={false} fact={null} />
		</Slot>
	);
}

export function WorkSlot({ n, onPress }: { n: number; onPress: () => void }) {
	return (
		<Slot
			show={n > 0}
			n={n}
			label={count(n, "thread works", "threads work")}
			onPress={onPress}
			testId="project-works"
		>
			<Status kind="working" showWord={false} fact={null} />
		</Slot>
	);
}

type Pull = ProjectActivity["pulls"][number];
const pulls = MARKS.changeRequest;
function PullGlyph({ tone }: { tone: Pull["tone"] }) {
	const Icon =
		(pulls.icons as Partial<Record<string, LucideIcon>>)[tone] ?? pulls.icon;
	return (
		<Swap is={tone}>
			<Icon
				aria-hidden
				className={cn("size-4", MARK_TONE_CLASS[pulls.tones[tone]])}
			/>
		</Swap>
	);
}
const away = (url: string) => void window.open(url, "_blank", "noreferrer");

/** Its open pull requests: one opens, several list, the one that needs most first. */
export function PullSlot({
	activity,
	name,
}: {
	activity: ProjectActivity | undefined;
	name: string;
}) {
	const [open, setOpen] = useState(false);
	const List = pickerList.useLoaded(open)?.PickerList;
	const all = activity?.pulls ?? [];
	const n = activity?.pullCount ?? 0;
	const first = all[0];
	const says = first
		? n === 1
			? `Pull request: ${pulls.words[first.tone]}`
			: `${n} open pull requests, the first: ${pulls.words[first.tone]}`
		: "";
	if (n < 2 || !first)
		return (
			<Slot
				show={!!first}
				n={n}
				label={says}
				onPress={() => first && away(first.url)}
				testId="project-pulls"
			>
				<PullGlyph tone={first?.tone ?? "open"} />
			</Slot>
		);
	return (
		<span className="flex w-9 shrink-0 justify-start">
			<KitPopover
				family="picker"
				align="end"
				label={`${name}'s pull requests`}
				hint={says}
				open={open}
				onOpenChange={setOpen}
				dismiss="tab-out"
				contentProps={{ onOpenAutoFocus: (e) => e.preventDefault() }}
				trigger={
					<Press
						aria-label={says}
						className={cn(
							SMALL,
							"relative z-10 min-w-7 gap-1 px-1.5 text-meta text-text-1 tabular-nums",
						)}
						data-testid="project-pulls"
					>
						<PullGlyph tone={first.tone} />
						{n}
					</Press>
				}
			>
				{List && (
					<List
						label={`${name}'s pull requests`}
						values={[]}
						emptyText="No open pull request"
						options={all.map((p) => ({
							id: p.url,
							name: `#${p.number} ${p.title ?? pulls.words[p.tone]}`,
							mark: <PullGlyph tone={p.tone} />,
						}))}
						pick={(o) => {
							setOpen(false);
							away(o.id);
						}}
					/>
				)}
			</KitPopover>
		</span>
	);
}
