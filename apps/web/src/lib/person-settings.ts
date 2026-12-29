// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { orpc } from "@/lib/api/orpc-client";
import { ownError } from "@/lib/save-errors";

/**
 * The panel width's key, read by the shell at first paint. `appearancePanelWidth` holds the
 * same literal; a test pins them. Importing the setting would put the registry in the shell.
 */
export const PANEL_WIDTH_KEY = "pl.panelWidth";

/**
 * Settings with `scope: "person"` (the setting registry): one value per person, stored on
 * the server; the browser keeps a cache so a first paint reads the last value (#1101 cat 12).
 */
let server: Record<string, string> = {};
const listeners = new Set<() => void>();
const tell = () =>
	listeners.forEach((l) => {
		l();
	});

/** Re-reads the subscriber when the server's copy or a change lands. */
export function onPersonSettings(l: () => void): () => void {
	listeners.add(l);
	return () => listeners.delete(l);
}

/** The cached value for `key`, or null. */
export function readPersonSetting(key: string): string | null {
	try {
		return window.localStorage.getItem(key);
	} catch {
		return null;
	}
}

function cache(key: string, value: string): void {
	try {
		window.localStorage.setItem(key, value);
	} catch {
		// A private window: the server keeps it.
	}
}

/** Sets it here at once and saves it for the person's other devices. */
export function writePersonSetting(key: string, value: string): void {
	cache(key, value);
	pending.set(key, value);
	server = { ...server, [key]: value };
	tell();
	void save();
}

// Written here and not yet saved: a read of the server's copy that lands first must not undo them (#1197).
const pending = new Map<string, string>();

// Counts saves and reads in order: a read that began before a save holds the older value, however
// late it lands.
let clock = 0;
const savedAt = new Map<string, number>();
let newestRead = 0;

/** Takes in a read of the server's copy, keeping what was written here since it `began`. */
export function applyPersonSettings(
	values: Record<string, string>,
	began: number = ++clock,
): void {
	if (began < newestRead) return;
	newestRead = began;
	const kept = Object.fromEntries(
		Object.entries(server).filter(
			([k]) => pending.has(k) || (savedAt.get(k) ?? 0) > began,
		),
	);
	server = { ...values, ...kept };
	for (const [k, v] of Object.entries(values)) if (!(k in kept)) cache(k, v);
	complete = true;
	landed();
	tell();
	if (pending.size > 0 && !saving) void save();
}

// A save replaces the whole set, so none is sent before the server's copy has been read: until
// then `server` holds only what was written here.
let complete = false;
let landed = () => {};
const firstRead = new Promise<void>((done) => {
	landed = done;
});
async function readNow(): Promise<void> {
	const began = ++clock;
	const { values } = await orpc.settings.person.get.call({});
	applyPersonSettings(values, began);
}

// One save in flight: each replaces the whole set, so two racing could land an older one last.
let saving: Promise<void> | null = null;
let again = false;
function save(): Promise<void> {
	if (saving) {
		again = true;
		return saving;
	}
	let sent = server;
	const send = async () => {
		// Whichever lands first: this read, or the loader's.
		if (!complete) await Promise.race([readNow(), firstRead]);
		again = false;
		sent = server;
		await ownError(
			"Quiet: this browser keeps it, and the next change saves the whole set",
			orpc.settings.person.update.call({ values: sent }),
		);
	};
	saving = send()
		.then(
			() => {
				const at = ++clock;
				for (const [k, v] of Array.from(pending))
					if (sent[k] === v) {
						pending.delete(k);
						savedAt.set(k, at);
					}
			},
			() => {
				// Offline: the cache holds it; the next change saves the whole set.
			},
		)
		.finally(() => {
			saving = null;
			if (again) {
				again = false;
				void save();
			}
		});
	return saving;
}

/** Loads the person's settings into the cache; mounted once by the signed-in layout. */
export function usePersonSettingsLoader(): void {
	const { data } = useQuery({
		queryKey: orpc.settings.person.get.queryKey({ input: {} }),
		queryFn: async ({ signal }) => {
			const began = ++clock;
			const { values } = await orpc.settings.person.get.call({}, { signal });
			return { values, began };
		},
	});
	useEffect(() => {
		if (data) applyPersonSettings(data.values, data.began);
	}, [data]);
}
