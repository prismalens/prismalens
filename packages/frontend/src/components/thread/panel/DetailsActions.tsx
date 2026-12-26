// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FileCodeCorner, Folder } from "lucide-react";
import { useRef } from "react";
import type { MenuEntry } from "@/components/kit/Menu";
import { entryOf, surfaceEntries } from "@/components/kit/registry";
import { SurfaceMore } from "@/components/kit/Surface";
import { Hint } from "@/components/shared/Hint";
import { orpc } from "@/lib/api/orpc-client";
import { notice } from "@/lib/feedback";
import { ownError } from "@/lib/save-errors";
import { cn } from "@/lib/utils";
import type { DetailsCtx, EditorChoice } from "./details.actions";

type Row = Exclude<MenuEntry, { separator: true }>;
const row = (e: MenuEntry | null): Row | null =>
	e && !("separator" in e) ? e : null;

const SPLIT =
	"flex h-6 shrink-0 items-center justify-center rounded-control text-text-2 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset data-[state=open]:bg-surface-3 touch:h-9";

/** The computer's own file manager, by its name there. */
const FILES_WORD = {
	windows: "File Explorer",
	macos: "Finder",
	linux: "Files",
	other: "Files",
} as const;

/** The split's choices: the editors on the host's PATH, its file manager, and the saved default. */
export function useOpenWith(
	ctx: DetailsCtx,
	opener: NonNullable<DetailsCtx["opener"]>,
): DetailsCtx {
	const editorsRead = useQuery({
		...orpc.settings.editors.list.queryOptions({ input: {} }),
		staleTime: 60_000,
	});
	const editors = editorsRead.data?.editors;
	const key = orpc.settings.threadContext.get.queryKey({ input: {} });
	const settingsRead = useQuery({
		...orpc.settings.threadContext.get.queryOptions({ input: {} }),
	});
	const settings = settingsRead.data;
	const queryClient = useQueryClient();
	// Last choice sent, its save's number, and the saves in order, so the latest pick wins.
	const sent = useRef<EditorChoice | null>(null);
	const seq = useRef(0);
	const saves = useRef<Promise<unknown>>(Promise.resolve());
	const installed = new Map(editors?.map((e) => [e.id, e.label]) ?? []);
	const saved = settings?.editor;
	const current: EditorChoice =
		saved && saved !== "system" && installed.has(saved) ? saved : "system";
	const label = (e: EditorChoice) =>
		e === "system" ? FILES_WORD[opener.os] : (installed.get(e) ?? e);
	const openIn = (e: EditorChoice) => {
		opener.open(e);
		// Only the owner's pick becomes the default; the route replaces the whole record.
		if (opener.owner && settings && e !== (sent.current ?? current)) {
			sent.current = e;
			const mine = ++seq.current;
			saves.current = saves.current
				.then(() =>
					// The cache as it is when the save goes out, so a setting changed meanwhile is kept.
					ownError(
						"Its own toast names what failed",
						orpc.settings.threadContext.update.call({
							...(queryClient.getQueryData(key) ?? settings),
							editor: e,
						}),
					),
				)
				.then((next) => {
					queryClient.setQueryData(key, next);
					// Done: the saved default is the cache's again, so a refreshed one is not shadowed.
					if (seq.current === mine) sent.current = null;
				})
				.catch(() => {
					// A failed save only drops its own pick; a later one still queued stays the latest.
					if (seq.current === mine) sent.current = null;
					notice({ title: "The default did not change" });
				});
		}
	};
	// Until both reads land, or when one failed, the host opens its own saved default rather
	// than a guessed one.
	const unread =
		editorsRead.isPending ||
		settingsRead.isPending ||
		editorsRead.isError ||
		settingsRead.isError;
	return {
		...ctx,
		openFolder: () => (unread ? opener.open() : openIn(current)),
		// No default is named, ticked or labelled until both reads have landed.
		editor: {
			current: unread ? null : current,
			label,
			...(unread
				? {
						read:
							editorsRead.isError || settingsRead.isError
								? ("failed" as const)
								: ("loading" as const),
					}
				: {}),
		},
		openIn,
		facts: {
			...ctx.facts,
			is: {
				...ctx.facts.is,
				notOwner: !opener.owner,
				...Object.fromEntries(
					(editors ?? []).map((e) => [`has.${e.id}`, true]),
				),
			},
		},
	};
}

/**
 * The folder opener as a split of icons (#1176): the main part opens the default, the
 * chevron lists every opener on this computer and the terminal, the default ticked.
 */
export function DetailsFolder(p: SplitProps) {
	return p.ctx.opener ? (
		<OpenWithSplit {...p} opener={p.ctx.opener} />
	) : (
		<FolderSplit {...p} />
	);
}

interface SplitProps {
	ctx: DetailsCtx;
	/** What it opens, where several stand on one page: it ends the buttons' names. */
	of?: string;
	/** The folder, under the hint. */
	path?: string;
	/** A button with the word Open, for a page's head. */
	wide?: boolean;
}

function OpenWithSplit({
	ctx,
	opener,
	...rest
}: SplitProps & {
	opener: NonNullable<DetailsCtx["opener"]>;
}) {
	return <FolderSplit ctx={useOpenWith(ctx, opener)} {...rest} />;
}

function FolderSplit({ ctx, of, path, wide }: SplitProps) {
	const folder = row(entryOf("details.openFolder", ctx));
	const others = surfaceEntries("thread.details", "more", ctx).length > 0;
	if (!folder) return null;
	// Until the editors and the default are read, the button says so rather than naming one.
	const read = ctx.editor?.read;
	const note =
		read === "loading"
			? "Reading editors"
			: read === "failed"
				? "Editors unavailable; saved default opens"
				: null;
	const app = ctx.editor?.current;
	const Icon = app && app !== "system" ? FileCodeCorner : Folder;
	return (
		<div
			className={cn(
				"flex shrink-0 items-center",
				wide && "rounded-control bg-control shadow-button",
			)}
			data-part="open"
			data-is="here"
		>
			<Hint label={note ?? folder.label} meta={path} side="bottom">
				<button
					type="button"
					aria-label={of ? `${folder.label}: ${of}` : folder.label}
					aria-busy={read === "loading"}
					data-read={read}
					className={cn(
						SPLIT,
						wide
							? "h-7 gap-1.5 px-2.5 text-body font-medium text-text-1"
							: "w-7 touch:w-9",
					)}
					onClick={folder.onSelect}
					data-testid="details-open-folder"
				>
					<Icon aria-hidden className="size-4" />
					{wide && "Open"}
				</button>
			</Hint>
			{others && (
				<SurfaceMore
					id="thread.details"
					ctx={ctx}
					align="end"
					trigger={
						<button
							type="button"
							aria-label={of ? `Open ${of} with` : "Open with"}
							className={cn(SPLIT, "w-6 text-text-3 touch:w-9", wide && "h-7")}
							data-testid="details-open-with"
						>
							<ChevronDown aria-hidden className="size-3" />
						</button>
					}
				/>
			)}
		</div>
	);
}
