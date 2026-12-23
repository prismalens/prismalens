// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQueryClient } from "@tanstack/react-query";
import {
	createContext,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { allSettings } from "@/components/kit/registry";
import { useOperator } from "@/hooks/use-operator";
import { toast } from "@/hooks/use-toast";
import { desktopBridge } from "@/lib/desktop";
import { getErrorMessage } from "@/lib/get-error-message";
import type { SettingDef, SettingValueSpec } from "@/registry/kinds/setting";
import { idleCompactionApplies } from "./idle-compaction";
import { useKeepAwake } from "./keep-awake";
import {
	at,
	clears,
	type SettingStoreState,
	useSettingStores,
} from "./setting-stores";

/** A registered setting that holds a value. */
export type SettingEntry = Extract<SettingDef, { default: unknown }>;
export const holdsValue = (s: SettingDef): s is SettingEntry => !("nav" in s);

/** The row's link target, which search and Copy link use. */
export const anchorOf = (s: { id: string; anchor?: string }): string =>
	s.anchor ?? `setting-${s.id.replace(/\./g, "-")}`;

/** What the last change to a setting is doing. */
type Change =
	| { state: "saving"; value: unknown; from: unknown }
	| { state: "saved"; from: unknown }
	| { state: "failed"; value: unknown; from: unknown; why: string };

export interface SettingState {
	/** The value in force, its default when nothing is stored; undefined until read. */
	value: unknown;
	changed: boolean;
	/** `loading` and `failed` are the read; a failed save is in `change`. */
	read: "loading" | "failed" | "ready";
	reread: () => void;
	change?: Change;
	/** Why it can't be changed here. */
	locked?: string;
	save: (value: unknown) => void;
	reset: () => void;
	undo: () => void;
	/** The page is left: a finished save stops offering Undo. */
	leave: () => void;
	retry: () => void;
}

export const HOST_ONLY = "Only on the computer running PrismaLens";

interface Form {
	stores: Readonly<Record<string, SettingStoreState>>;
	changes: Readonly<Record<string, Change>>;
	send: (s: SettingEntry, value: unknown, from: unknown) => void;
	leave: (id: string) => void;
	host: boolean;
}
const FormContext = createContext<Form | null>(null);

const same = (a: unknown, b: unknown) =>
	a === b || JSON.stringify(a) === JSON.stringify(b);

/** Nothing chosen: absent, or an empty text, list or map. */
export const isUnset = (v: unknown): boolean =>
	v === undefined ||
	v === null ||
	v === "" ||
	(typeof v === "object" && Object.keys(v).length === 0);

/** Holds every setting's stored value and last change, above the pages, so a save outlives its page. */
export function SettingFormProvider({ children }: { children: ReactNode }) {
	const server = useSettingStores(useQueryClient());
	const keepAwake = useKeepAwake();
	const stores: Form["stores"] = useMemo(
		() => ({ ...server, "keep-awake.json": keepAwake }),
		[server, keepAwake],
	);
	const { managesPairing: host } = useOperator();
	const [changes, setChanges] = useState<Readonly<Record<string, Change>>>({});
	const latest = useRef(stores);
	latest.current = stores;
	const live = useRef(true);
	useEffect(() => {
		live.current = true;
		return () => {
			live.current = false;
		};
	}, []);
	// Only the newest save of a setting reports; an older one that lands late says nothing.
	const turn = useRef(new Map<string, number>());

	const send = useCallback((s: SettingEntry, value: unknown, from: unknown) => {
		const n = (turn.current.get(s.id) ?? 0) + 1;
		turn.current.set(s.id, n);
		const put = (c: Change | undefined) => {
			if (turn.current.get(s.id) !== n) return;
			setChanges(({ [s.id]: _, ...rest }) =>
				c ? { ...rest, [s.id]: c } : rest,
			);
		};
		put({ state: "saving", value, from });
		const store = latest.current[s.store.key];
		const saved = store
			? store.write(s.store.path, value)
			: Promise.reject(new Error("This setting has nowhere to be saved."));
		saved.then(
			() => {
				put({ state: "saved", from });
			},
			(e: unknown) => {
				const why = getErrorMessage(e);
				put({ state: "failed", value, from, why });
				if (!live.current)
					toast({ title: `${s.label} was not saved`, description: why });
			},
		);
	}, []);

	const leave = useCallback(
		(id: string) =>
			setChanges((all) => {
				if (all[id]?.state !== "saved") return all;
				const { [id]: _, ...rest } = all;
				return rest;
			}),
		[],
	);

	const form = useMemo(
		() => ({ stores, changes, send, leave, host }),
		[stores, changes, send, leave, host],
	);
	return <FormContext value={form}>{children}</FormContext>;
}

function useForm(): Form {
	const form = use(FormContext);
	if (!form) throw new Error("A setting is drawn outside SettingFormProvider");
	return form;
}

const defaultOf = (s: SettingValueSpec): unknown =>
	"value" in s.default ? s.default.value : null;

function stateOf(form: Form, s: SettingEntry): SettingState {
	const store = form.stores[s.store.key];
	const raw = at(store?.data, s.store.path);
	const change = form.changes[s.id];
	const fallback = defaultOf(s);
	const stored = isUnset(raw) ? fallback : raw;
	// While it saves, the row shows the choice; a failure goes back to what is in force.
	const value = change?.state === "saving" ? change.value : stored;
	const shown = isUnset(value) ? fallback : value;
	const cleared = clears(s.store.key, s.store.path) ? null : fallback;
	const to = (v: unknown) => (isUnset(v) ? cleared : v);
	return {
		value: shown,
		changed: !same(shown, fallback) && !isUnset(shown),
		read: store?.failed
			? "failed"
			: store?.data === undefined
				? "loading"
				: "ready",
		reread: store?.retry ?? (() => {}),
		change,
		locked:
			store?.lock ??
			(s.store.path ? store?.pins?.[s.store.path] : undefined) ??
			(store?.canEdit === false || (s.hostOnly && !form.host)
				? HOST_ONLY
				: undefined),
		save: (v) => {
			if (!same(v, shown)) form.send(s, to(v), stored);
		},
		reset: () => form.send(s, resetTo(s, cleared), stored),
		undo: () => change && form.send(s, to(change.from), stored),
		leave: () => form.leave(s.id),
		retry: () => {
			if (change?.state === "failed") form.send(s, change.value, change.from);
		},
	};
}

/** Stores that keep no "unset" take the default itself. */
const resetTo = (s: SettingEntry, cleared: unknown) =>
	"value" in s.default && s.store.key !== "HARNESS" ? s.default.value : cleared;

export const useSetting = (s: SettingEntry): SettingState =>
	stateOf(useForm(), s);

/** Whether another setting this one needs is off. */
export function useNeeds(s: SettingEntry): SettingEntry | null {
	const form = useForm();
	const needed = s.needs
		? allSettings()
				.filter(holdsValue)
				.find((n) => n.id === s.needs)
		: undefined;
	return needed && stateOf(form, needed).value === false ? needed : null;
}

/** Drawn here: a desktop setting only in the desktop app, and none that could do nothing. */
export const appliesHere = (s: SettingDef): boolean =>
	(!s.desktop || !!desktopBridge()) &&
	(s.id !== "agent.compactIdle" || idleCompactionApplies());

/** Every setting set away from its default, in registry order. */
export function useChangedSettings(): SettingEntry[] {
	const form = useForm();
	return allSettings()
		.filter(holdsValue)
		.filter(appliesHere)
		.filter((s) => {
			const now = stateOf(form, s);
			return now.read === "ready" && now.changed;
		});
}
