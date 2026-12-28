// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FolderAppId } from "@prismalens/wire";
import {
	AppWindow,
	Folder,
	FolderOpen,
	Lock,
	SquareTerminal,
} from "lucide-react";
import { lazyPart } from "@/lib/lazy";
import type { MenuEntry } from "./menu-entries";

/** The logos load with the first menu that shows them; the space is held. */
const AppMark = lazyPart<{ id: FolderAppId }>(
	() => import("@/components/icons/app-marks").then((m) => m.AppMark),
	<span className="size-3.5 shrink-0" aria-hidden />,
);

/** Where a folder opens: an app on this computer, or its file manager. */
export type AppChoice = FolderAppId | "system";

/** What this computer can open one folder in; every menu that opens a folder reads it. */
export interface FolderOpener {
	/** The apps found, in the menu's order, the file manager last. */
	apps: { id: AppChoice; label: string }[];
	/** The app "Open folder" opens; null until it is read. */
	current: AppChoice | null;
	/** Set while the apps or the default are unread: reading, or failed. */
	read?: "loading" | "failed";
	/** False on a device whose pick opens without becoming the default. */
	owner: boolean;
	open: () => void;
	openIn: (app: AppChoice) => void;
	/** Opens PrismaLens's own terminal there; absent where it can't. */
	terminal?: (() => void) | undefined;
}

/** The three rows every menu that opens a folder has, as the parts of its actions. */
export const openFolderRow = {
	label: "Open folder",
	icon: FolderOpen,
	when: (f: { is?: { opens?: boolean } }) => !!f.is?.opens,
	run: (c: { folder?: FolderOpener | undefined }) => c.folder?.open(),
};
export const openInRow = {
	label: "Open in",
	icon: AppWindow,
	when: openFolderRow.when,
	items: (c: { folder?: FolderOpener | undefined }) =>
		c.folder ? appEntries(c.folder) : [],
	run: () => {},
};
export const openTerminalRow = {
	label: "Open terminal here",
	icon: SquareTerminal,
	when: (f: { is?: { terminal?: boolean } }) => !!f.is?.terminal,
	run: (c: { folder?: FolderOpener | undefined }) => c.folder?.terminal?.(),
};

/** Every app found, the default ticked. */
export function appEntries(folder: FolderOpener): MenuEntry[] {
	return [
		...folder.apps.map(
			({ id, label }): MenuEntry => ({
				id: `openIn.${id}`,
				label,
				...(id === "system" ? { icon: Folder } : { mark: <AppMark id={id} /> }),
				checked: folder.current === id,
				onSelect: () => folder.openIn(id),
			}),
		),
		...(folder.owner
			? []
			: [
					{ id: "sep-owner", separator: true } as const,
					{
						id: "ownerDefault",
						label: "Default set by the owner",
						icon: Lock,
						disabled: true,
						onSelect: () => {},
					},
				]),
	];
}

/** The "Open in" menu: every app, then PrismaLens's own terminal where there is one. */
export function openInEntries(folder: FolderOpener): MenuEntry[] {
	return [
		...appEntries(folder),
		...(folder.terminal
			? [
					{ id: "sep-terminal", separator: true } as const,
					{
						id: "openTerminal",
						label: openTerminalRow.label,
						icon: openTerminalRow.icon,
						onSelect: folder.terminal,
					},
				]
			: []),
	];
}
