// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import type { AppChoice, FolderOpener } from "@/components/kit/folder-opener";
import { failedWith, resolved } from "@/lib/feedback";
import { useHost } from "@/lib/host/session";
import { ownError } from "@/lib/save-errors";

/** The computer's own file manager, by its name there. */
const FILES_WORD = {
	windows: "File Explorer",
	macos: "Finder",
	linux: "Files",
	other: "Files",
} as const;

export interface OpensFolder {
	os: keyof typeof FILES_WORD;
	owner: boolean;
	/** Without an app the host opens its saved default. */
	open: (app?: AppChoice) => void;
	terminal?: (() => void) | undefined;
}

/** The apps found on this computer and the saved default, for one folder; undefined where it can't open. */
export function useFolderOpener(
	at: OpensFolder | null | undefined,
): FolderOpener | undefined {
	const { orpc } = useHost();
	const enabled = !!at;
	const appsRead = useQuery({
		...orpc.settings.editors.list.queryOptions({ input: {} }),
		staleTime: 60_000,
		enabled,
	});
	const key = orpc.settings.threadContext.get.queryKey({ input: {} });
	const settingsRead = useQuery({
		...orpc.settings.threadContext.get.queryOptions({ input: {} }),
		enabled,
	});
	const settings = settingsRead.data;
	const queryClient = useQueryClient();
	// Last choice sent, its save's number, and the saves in order, so the latest pick wins.
	const sent = useRef<AppChoice | null>(null);
	const seq = useRef(0);
	const saves = useRef<Promise<unknown>>(Promise.resolve());
	if (!at) return undefined;
	const found = appsRead.data?.editors ?? [];
	const saved = settings?.editor;
	const current: AppChoice =
		saved && found.some((a) => a.id === saved) ? saved : "system";
	const openIn = (app: AppChoice) => {
		at.open(app);
		// A file can't open in a terminal, so a terminal is never the default.
		const editor =
			app === "system"
				? app
				: found.find((a) => a.id === app)?.kind === "editor"
					? (app as NonNullable<typeof saved>)
					: null;
		// Only the owner's pick becomes the default; the route replaces the whole record.
		if (
			!at.owner ||
			!settings ||
			!editor ||
			editor === (sent.current ?? current)
		)
			return;
		sent.current = editor;
		const mine = ++seq.current;
		saves.current = saves.current
			.then(() =>
				// The cache as it is when the save goes out, so a setting changed meanwhile is kept.
				ownError(
					"Its own toast names what failed",
					orpc.settings.threadContext.update.call({
						...(queryClient.getQueryData(key) ?? settings),
						editor,
					}),
				),
			)
			.then((next) => {
				queryClient.setQueryData(key, next);
				// Done: the saved default is the cache's again, so a refreshed one is not shadowed.
				if (seq.current === mine) sent.current = null;
				resolved("editor-default");
			})
			.catch((e: unknown) => {
				// A failed save only drops its own pick; a later one still queued stays the latest.
				if (seq.current === mine) sent.current = null;
				failedWith(e, {
					key: "editor-default",
					what: "The default did not change",
				});
			});
	};
	const failed = appsRead.isError || settingsRead.isError;
	const unread = failed || appsRead.isPending || settingsRead.isPending;
	return {
		apps: [
			...found.map(({ id, label }) => ({ id, label })),
			{ id: "system", label: FILES_WORD[at.os] },
		],
		// No default is named or ticked until both reads have landed; the host then opens its own.
		current: unread ? null : current,
		...(unread ? { read: failed ? "failed" : "loading" } : {}),
		owner: at.owner,
		open: () => at.open(unread ? undefined : current),
		openIn,
		terminal: at.terminal,
	};
}
