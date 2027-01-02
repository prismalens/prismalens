// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Action state is read from outside React: compiled, a running control can stay idle or disabled.

import { ChevronDown, Folder } from "lucide-react";
import { AppMark } from "@/components/icons/app-marks";
import {
	type FolderOpener,
	openFolderRow,
} from "@/components/kit/folder-opener";
import { Menu } from "@/components/kit/Menu";
import type { ProjectFolderCtx } from "@/components/projects/project.actions";
import { Hint } from "@/components/shared/Hint";
import { Press } from "@/components/shared/Press";
import { surfaceEntries } from "@/lib/actions/registry";
import { cn } from "@/lib/utils";

const SPLIT =
	"flex h-6 shrink-0 items-center justify-center rounded-control text-text-2 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset data-[state=open]:bg-surface-3 touch:h-9";

/** The folder's actions with nothing but opening it: its Open in rows and its terminal. */
const openOnly = (folder: FolderOpener, path: string): ProjectFolderCtx => ({
	path,
	folder,
	commands: () => {},
	leaveOut: () => {},
	remove: () => {},
	startGit: async () => {},
	facts: { is: { opens: true, terminal: !!folder.terminal } },
});

/**
 * The folder's Open button (#1176): its main part opens the default app, the chevron lists
 * every app found on this computer and PrismaLens's own terminal.
 */
export function OpenFolder({
	folder,
	of,
	path,
	wide,
}: {
	folder: FolderOpener;
	/** What it opens, where several stand on one page: it ends the buttons' names. */
	of?: string;
	/** The folder, under the hint. */
	path?: string;
	/** A button with the word Open, for a page's head. */
	wide?: boolean;
}) {
	const { current, read } = folder;
	const app = folder.apps.find((a) => a.id === current);
	const label = app ? `Open in ${app.label}` : openFolderRow.label;
	// Until the apps and the default are read, the button says so rather than naming one.
	const note =
		read === "loading"
			? "Reading editors"
			: read === "failed"
				? "Editors unavailable; saved default opens"
				: null;
	return (
		<div
			className={cn(
				"flex shrink-0 items-center",
				wide && "rounded-control bg-control shadow-button",
			)}
			data-part="open"
			data-is="here"
		>
			<Hint label={note ?? label} meta={path} side="bottom">
				<Press
					aria-label={of ? `${label}: ${of}` : label}
					aria-busy={read === "loading"}
					data-read={read}
					className={cn(
						SPLIT,
						wide
							? "h-7 gap-1.5 px-2.5 text-body font-medium text-text-1"
							: "w-7 touch:w-9",
					)}
					onClick={folder.open}
					data-testid="details-open-folder"
				>
					{current && current !== "system" ? (
						<AppMark id={current} />
					) : (
						<Folder aria-hidden className="size-4" />
					)}
					{wide && "Open"}
				</Press>
			</Hint>
			<Menu
				label="Open in"
				align="end"
				entries={surfaceEntries(
					"projectFolder.openIn",
					"more",
					openOnly(folder, path ?? ""),
				).flatMap((e) => ("items" in e && e.items) || [e])}
				trigger={
					<Press
						aria-label={of ? `Open ${of} in` : "Open in"}
						className={cn(SPLIT, "w-6 text-text-3 touch:w-9", wide && "h-7")}
						data-testid="details-open-with"
					>
						<ChevronDown aria-hidden className="size-3" />
					</Press>
				}
			/>
		</div>
	);
}
