// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadFile, ThreadFolder } from "@prismalens/contracts";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { orpc } from "@/lib/api/orpc-client";
import {
	foldersAbove,
	type Listed,
	type Place,
	placeOfRow,
} from "./folder-tree-paths";

/** How soon the disk is asked again: while the agent works, and at rest. */
const EVERY_MS = { live: 3000, rest: 10_000 };
const every = (live: boolean) => (live ? EVERY_MS.live : EVERY_MS.rest);

type Held<T> = Exclude<T, { state: "same" }>;

/** Asks with the stamp of the answer held, and keeps that one when nothing changed since. */
async function sinceHeld<T extends ThreadFolder | ThreadFile>(
	held: Held<T> | undefined,
	ask: (since: { since?: string }) => Promise<T>,
): Promise<Held<T>> {
	const stamp = held?.state === "ok" ? held.stamp : null;
	const got = await ask(stamp ? { since: stamp } : {});
	if (got.state !== "same") return got as Held<T>;
	if (held) return held;
	throw new Error("Unchanged since an answer this page no longer has");
}

type FolderNote = "loading" | "failed" | "unreadable" | "empty";

function noteOf(
	data: Held<ThreadFolder> | undefined,
	failed: boolean,
): FolderNote | null {
	if (!data) return failed ? "failed" : "loading";
	if (data.state === "unavailable")
		return data.reason === "gone" ? null : "unreadable";
	return data.folders.length + data.files.length ? null : "empty";
}

/** The top of the tree and each folder open in it, as they are on disk, asked again on their own. */
export function useFolders(o: {
	threadId: string;
	roots: readonly string[];
	/** Open folder rows. */
	open: readonly string[];
	live: boolean;
}) {
	const client = useQueryClient();
	const { threadId, roots, live } = o;
	const opened = new Set(o.open);
	const asked = [
		"",
		...o.open.filter((row) => foldersAbove(row).every((f) => opened.has(f))),
		// Checkouts in different places share no folder of their own: their rows are the top.
	].filter((row) => roots.includes(placeOfRow(roots, row).root));
	const answers = useQueries({
		queries: asked.map((row) => {
			const { root, path } = placeOfRow(roots, row);
			const at = { id: threadId, root, ...(path ? { path } : {}) };
			const queryKey = orpc.threadFiles.list.queryKey({ input: at });
			return {
				queryKey,
				queryFn: ({ signal }: { signal: AbortSignal }) =>
					sinceHeld<ThreadFolder>(client.getQueryData(queryKey), (since) =>
						orpc.threadFiles.list.call({ ...at, ...since }, { signal }),
					),
				// Many open folders take turns, so a phone's connection stays free.
				refetchInterval: Math.max(every(live), asked.length * 100),
				retry: false,
			};
		}),
	});
	// A closed folder keeps its last names, so it opens at once and is asked again.
	const listed = useRef(
		new Map<string, { folders: string[]; files: string[] }>(),
	);
	const before = useRef<unknown[]>([]);
	const now = [threadId, ...answers.map((a) => a.data)];
	const changed =
		now.length !== before.current.length ||
		now.some((d, i) => d !== before.current[i]);
	const seen = useRef<Listed>(listed.current);
	if (changed) {
		if (before.current[0] !== threadId) listed.current.clear();
		before.current = now;
		answers.forEach((a, i) => {
			if (!a.data) return;
			listed.current.set(
				asked[i] as string,
				a.data.state === "ok" ? a.data : { folders: [], files: [] },
			);
		});
		seen.current = new Map(listed.current);
	}
	const notes = new Map<string, FolderNote>();
	answers.forEach((a, i) => {
		const note = noteOf(a.data, a.isError);
		if (asked[i] && note) notes.set(asked[i], note);
	});
	const top = asked[0] === "" ? answers[0] : undefined;
	return {
		listed: seen.current,
		/** Why an open folder shows no rows, by its row. */
		notes,
		/** Every folder asked for has answered. */
		settled: answers.every((a) => !a.isPending),
		loading: !!top?.isPending,
		failed: !!top?.isError && !top.data,
		/** Rows are shown, and the last read of one of their folders did not finish. */
		behind: answers.some((a) => a.isError && a.data),
		retry: () => {
			for (const a of answers) if (a.isError) void a.refetch();
		},
		gone: top?.data?.state === "unavailable" ? top.data.reason : null,
	};
}

/** One file as it is on disk, asked again on its own. */
export function useDiskFile(threadId: string, at: Place, live: boolean) {
	const client = useQueryClient();
	const input = { id: threadId, root: at.root, path: at.path };
	const queryKey = orpc.threadFiles.read.queryKey({ input });
	return useQuery({
		queryKey,
		queryFn: ({ signal }) =>
			sinceHeld<ThreadFile>(client.getQueryData(queryKey), (since) =>
				orpc.threadFiles.read.call({ ...input, ...since }, { signal }),
			),
		refetchInterval: every(live),
		retry: false,
	});
}

/** Files found by name anywhere in the thread's folders; the last answer stays while the next is found. */
export function useFoundFiles(threadId: string, q: string, live: boolean) {
	return useQuery({
		...orpc.threadFiles.search.queryOptions({ input: { id: threadId, q } }),
		placeholderData: (held) => held,
		refetchInterval: every(live),
		retry: false,
		enabled: q !== "",
	});
}
