// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	DEFAULT_NOTIFY_PREFS,
	DEFAULT_THREAD_CONTEXT_SETTINGS,
	type HarnessSettings,
	type NotifyPrefs,
	noticeGroups,
	type Retention,
	type RunWorkspaceGlobal,
	THREAD_TREE_DEFAULTS,
	type ThreadContextSettings,
	type ThreadSettings,
	type ThreadTreeSettings,
} from "@prismalens/contracts";
import {
	type QueryClient,
	type UseQueryResult,
	useQuery,
} from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { harnessKeys, useHarnesses } from "@/lib/api/hooks";
import { client, orpc } from "@/lib/api/orpc-client";
import { useInterfaceFont } from "@/lib/appearance";
import { onPersonSettings, readPersonSetting } from "@/lib/person-settings";
import { useTheme } from "@/lib/providers/theme-provider";
import { setTranscriptView } from "@/lib/transcript-view";

/** One stored row as the form reads it: the whole record, and how to save one path of it. */
export interface SettingStoreState {
	data: unknown;
	failed: boolean;
	retry: () => void;
	/** False while the server says this device may not change it. */
	canEdit?: boolean;
	/** Why nothing here can be changed, such as an environment variable that decides it. */
	lock?: string;
	/** The same for one path of it. */
	pins?: Readonly<Record<string, string>>;
	/** Saves `value` at `path`; null goes back to unset. Runs after every earlier write. */
	write: (path: string | undefined, value: unknown) => Promise<void>;
}

type Json = Readonly<Record<string, unknown>>;
const isObject = (v: unknown): v is Json =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** The value at a dotted path, undefined where a step is missing. */
export function at(root: unknown, path: string | undefined): unknown {
	if (!path) return root;
	return path
		.split(".")
		.reduce<unknown>((o, k) => (isObject(o) ? o[k] : undefined), root);
}

/** `{a: {b: value}}` for `a.b`. */
const nest = (path: string, value: unknown): Json =>
	path
		.split(".")
		.reverse()
		.reduce<unknown>((v, k) => ({ [k]: v }), value) as Json;

/** Fields whose save takes null for "unset"; the others are saved as their default. */
const CLEARS = new Set([
	"unattendedTurnMinutes",
	"subagentDepth",
	"subagentConcurrency",
	"concurrency.total",
	"useDefaults.delegate",
]);
/** Kept per agent and merged key by key, so a key leaves only by being sent as null. */
const MAPS = new Set([
	"models",
	"efforts",
	"accessLevels",
	"concurrency.perAgent",
]);
/** The whole map as a patch: every key it holds now that `next` leaves out goes as null. */
const mapPatch = (now: unknown, next: unknown): Json => ({
	...Object.fromEntries(
		Object.keys(isObject(now) ? now : {}).map((k) => [k, null]),
	),
	...(isObject(next) ? next : {}),
});

/** How long a finished workspace is kept, as one word: `keep-days-7` carries its days. */
const retentionWord = (r: Retention): string =>
	r.kind === "keep-days" ? `${r.kind}-${r.days}` : r.kind;
const retentionOf = (word: unknown): Retention => {
	const days = /^keep-days-(\d+)$/.exec(String(word))?.[1];
	return days
		? { kind: "keep-days", days: Number(days) }
		: { kind: word as Exclude<Retention["kind"], "keep-days"> };
};

/** Whether a store can forget the value at this path, rather than save the default over it. */
export const clears = (key: string, path: string | undefined): boolean =>
	key !== "HARNESS" ||
	CLEARS.has(path ?? "") ||
	!!path?.startsWith("threadTitles.");

// Several routes replace a whole record, so writes run one at a time, each from what the last saved.
let writes: Promise<unknown> = Promise.resolve();
const inOrder = (run: () => Promise<void>): Promise<void> => {
	const next = writes.then(run, run);
	writes = next.catch(() => undefined);
	return next;
};

const stateOf = (
	q: Pick<UseQueryResult<unknown>, "data" | "isError" | "refetch">,
	write: SettingStoreState["write"],
	canEdit?: boolean,
): SettingStoreState => ({
	data: q.data,
	failed: q.isError && q.data === undefined,
	retry: () => void q.refetch(),
	write: (path, value) => inOrder(() => write(path, value)),
	canEdit,
});

/** The browser's own values and the person's, which save without a request. */
function useLocalStores(): Record<string, SettingStoreState> {
	const layout = useLayoutPrefs();
	const theme = useTheme();
	const [font, setFont] = useInterfaceFont();
	const person = (key: string) => readPersonSetting(key);
	const view = useSyncExternalStore(
		onPersonSettings,
		() => person("pl.transcriptView"),
		() => null,
	);
	const width = useSyncExternalStore(
		onPersonSettings,
		() => person("pl.panelWidth"),
		() => null,
	);
	const local = (
		data: unknown,
		set: (path: string | undefined, value: never) => void,
	): SettingStoreState => ({
		data,
		failed: false,
		retry: () => {},
		write: async (path, value) => set(path, value as never),
	});
	return {
		"pl.layout": local({ sidebarRest: layout.sidebarRest }, (_, v) =>
			layout.setSidebarRest(v),
		),
		"prismalens-theme": local(theme.choice, (_, v) => theme.setTheme(v)),
		"prismalens-font": local(font, (_, v) => setFont(v)),
		"ui.person": local(
			{ values: { pl: { transcriptView: view, panelWidth: width } } },
			(path, v) => {
				if (path === "values.pl.transcriptView") setTranscriptView(v);
			},
		),
	};
}

/** Every stored row the settings registry names, by its store key. */
export function useSettingStores(
	qc: QueryClient,
): Readonly<Record<string, SettingStoreState>> {
	const local = useLocalStores();
	const harness = useQuery(
		orpc.settings.harnesses.getSettings.queryOptions({ input: {} }),
	);
	const pinned = useHarnesses().data?.selection?.pinnedBy === "env";
	const tree = useQuery(
		orpc.threadTree.getSettings.queryOptions({ input: {} }),
	);
	const threads = useQuery(
		orpc.threads.getSettings.queryOptions({ input: {} }),
	);
	const context = useQuery(
		orpc.settings.threadContext.get.queryOptions({ input: {} }),
	);
	const browser = useQuery(
		orpc.browser.getSettings.queryOptions({ input: {} }),
	);
	const images = useQuery(orpc.sources.hostImages.queryOptions({ input: {} }));
	const notify = useQuery(orpc.attention.prefs.queryOptions({ input: {} }));
	const spaces = useQuery(orpc.runWorkspaces.get.queryOptions());
	const telemetry = useQuery(orpc.settings.telemetry.get.queryOptions());
	const prices = useQuery(orpc.usage.prices.queryOptions({ input: {} }));

	const stores: Record<string, SettingStoreState> = {
		...local,
		HARNESS: {
			...stateOf(
				harness,
				async (path = "", value) => {
					const key = orpc.settings.harnesses.getSettings.queryKey({
						input: {},
					});
					const now = qc.getQueryData<HarnessSettings>(key);
					const [head = "", field = ""] = path.split(".");
					// Thread titles are saved as one block; an unset field leaves it.
					const patch =
						head === "threadTitles"
							? {
									threadTitles: {
										...now?.threadTitles,
										[field]: value ?? undefined,
									},
								}
							: nest(
									path,
									MAPS.has(path) ? mapPatch(at(now, path), value) : value,
								);
					const saved =
						await orpc.settings.harnesses.updateSettings.call(patch);
					qc.setQueryData(key, saved);
					void qc.invalidateQueries({ queryKey: harnessKeys.status() });
				},
				harness.data?.canEditRuntime,
			),
			pins: pinned ? { harness: "Set by PRISMALENS_HARNESS" } : undefined,
		},
		"threads.tree": stateOf(tree, async (path = "", value) => {
			const key = orpc.threadTree.getSettings.queryKey({ input: {} });
			const saved = await orpc.threadTree.updateSettings.call({
				...THREAD_TREE_DEFAULTS,
				...qc.getQueryData<ThreadTreeSettings>(key),
				[path]: value,
			});
			qc.setQueryData(key, saved);
		}),
		"threads.list": stateOf(threads, async (path = "", value) => {
			const key = orpc.threads.getSettings.queryKey({ input: {} });
			const now = qc.getQueryData<ThreadSettings>(key);
			if (!now) throw new Error("The current settings have not loaded.");
			const saved = await orpc.threads.updateSettings.call({
				settleAfterDays: now.settleAfterDays,
				...nest(path, value),
			});
			qc.setQueryData(key, saved);
			void qc.invalidateQueries({ queryKey: orpc.threads.feed.key() });
		}),
		"threads.context": stateOf(context, async (path = "", value) => {
			const key = orpc.settings.threadContext.get.queryKey({ input: {} });
			const saved = await orpc.settings.threadContext.update.call({
				...DEFAULT_THREAD_CONTEXT_SETTINGS,
				...qc.getQueryData<ThreadContextSettings>(key),
				[path]: value,
			});
			qc.setQueryData(key, saved);
		}),
		"browser.agent": stateOf(browser, async (path = "", value) => {
			const saved = await client.browser.setSettings({ [path]: value });
			qc.setQueryData(orpc.browser.getSettings.queryKey({ input: {} }), saved);
			void qc.invalidateQueries({ queryKey: orpc.browser.status.key() });
		}),
		"sources.hostImages": stateOf(
			{ ...images, data: images.data?.enabled },
			async (_, value) => {
				await orpc.sources.setHostImages.call({ enabled: value === true });
				await qc.invalidateQueries({ queryKey: orpc.sources.key() });
				void qc.invalidateQueries({ queryKey: orpc.repositories.key() });
			},
		),
		"attention.prefs": stateOf(
			{
				...notify,
				data: notify.data && {
					...notify.data,
					groups: noticeGroups(notify.data),
				},
			},
			async (path = "", value) => {
				const key = orpc.attention.prefs.queryKey({ input: {} });
				const now = qc.getQueryData<NotifyPrefs>(key) ?? DEFAULT_NOTIFY_PREFS;
				const [head, field = ""] = path.split(".");
				const next: NotifyPrefs =
					head === "groups"
						? {
								...now,
								// Naming when to notify turns a silenced app back on.
								mode: now.mode === "off" ? "notifications" : now.mode,
								groups: { ...noticeGroups(now), [field]: value },
							}
						: head === "events"
							? { ...now, events: { ...now.events, [field]: value } }
							: { ...now, [path]: value };
				qc.setQueryData(key, await orpc.attention.setPrefs.call(next));
			},
		),
		"runWorkspace.global": stateOf(
			{
				...spaces,
				data: spaces.data && {
					...spaces.data.settings,
					retention: retentionWord(spaces.data.settings.retention),
				},
			},
			async (path = "", value) => {
				const key = orpc.runWorkspaces.get.queryKey();
				const now = qc.getQueryData<RunWorkspaceGlobal>(key);
				if (!now) throw new Error("The current settings have not loaded.");
				const [head = ""] = path.split(".");
				qc.setQueryData(
					key,
					await orpc.runWorkspaces.update.call({
						...now.settings,
						[head]: head === "retention" ? retentionOf(value) : value,
					}),
				);
				void qc.invalidateQueries({ queryKey: orpc.runWorkspaces.key() });
			},
			spaces.data?.canEdit,
		),
		"runWorkspace.copies": stateOf(
			{ ...spaces, data: spaces.data?.copies },
			async (_, value) => {
				qc.setQueryData(
					orpc.runWorkspaces.get.queryKey(),
					await orpc.runWorkspaces.updateCopies.call({
						location: typeof value === "string" ? value : null,
					}),
				);
			},
			spaces.data?.canEdit,
		),
		TELEMETRY: {
			...stateOf(telemetry, async (_, value) => {
				qc.setQueryData(
					orpc.settings.telemetry.get.queryKey(),
					await orpc.settings.telemetry.update.call({
						choice: value === "on" ? "on" : "off",
					}),
				);
			}),
			lock: telemetry.data?.forcedOff
				? "Off: PRISMALENS_TELEMETRY or --telemetry=off decides it"
				: undefined,
		},
		USAGE_PRICES: stateOf(
			{ ...prices, data: prices.data?.prices },
			async () => {
				throw new Error("Prices are set in their own list.");
			},
		),
	};
	return stores;
}
