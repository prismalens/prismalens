// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ComposerDoc,
	type ComposerDraft,
	type ComposerScope,
	DRAFT_TEXT_MAX_CHARS,
	docParts,
	docText,
	draftDoc,
	MAX_ATTACHMENTS_PER_MESSAGE,
	MAX_QUOTES_PER_MESSAGE,
	MAX_REFERENCES_PER_MESSAGE,
	sameDoc,
} from "@prismalens/wire";
import type { QueryClient } from "@tanstack/react-query";
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import {
	fetchServerDraft,
	useSaveDraft,
	useServerDraft,
} from "@/lib/api/hooks/use-drafts-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { type AnyHost, perHost } from "@/lib/host/session";
import {
	type DraftContent,
	isEmptyContent,
	type Journal,
	keepaliveSave,
	type PendingFile,
	readJournal,
	resolveDraft,
	writeJournal,
} from "./draft-store";

/** The server save waits this long after the last change (#1024). */
export const DRAFT_DEBOUNCE_MS = 300;

export interface DraftConflict {
	mine: DraftContent;
	theirs: ComposerDraft;
}

/** A version-2 body: the document, with its flat fields kept for older readers (#1101). */
function bodyOf(c: DraftContent) {
	const parts = docParts(c.doc);
	return {
		version: 2 as const,
		doc: c.doc,
		text: docText(c.doc).slice(0, DRAFT_TEXT_MAX_CHARS),
		draftKey: c.draftKey ?? null,
		// The uploads the box's file chips hold, so another device can fetch them (#1101).
		attachments: parts.files
			.flatMap((f) => (f.id && !f.refusal ? [f.id] : []))
			.slice(0, MAX_ATTACHMENTS_PER_MESSAGE),
		quotes: parts.quotes.slice(0, MAX_QUOTES_PER_MESSAGE),
		references: parts.references.slice(0, MAX_REFERENCES_PER_MESSAGE),
		choice: {},
	};
}

const contentOf = (d: ComposerDraft): DraftContent => ({
	doc: draftDoc(d),
	draftKey: d.draftKey,
});

const conflictCurrent = (e: unknown): ComposerDraft | null => {
	const err = e as { code?: string; data?: { current?: ComposerDraft | null } };
	return err?.code === "CONFLICT" ? (err.data?.current ?? null) : null;
};

/** Why the server refused a draft for good: a 4xx a later save would meet again. */
const refusalOf = (e: unknown): string | null => {
	const status = (e as { status?: number } | null)?.status ?? 0;
	const again = status === 408 || status === 409 || status === 429;
	return status >= 400 && status < 500 && !again ? getErrorMessage(e) : null;
};

/** What a save sends, so the same content is not tried twice. */
const keyOf = (c: DraftContent) => JSON.stringify([c.doc, c.draftKey ?? null]);

interface Refusals {
	/** Each box's refused content and why. The line stays until a save lands, a message goes out or the box is emptied. */
	scopes: Map<ComposerScope, { key: string; why: string }>;
	seen: Set<() => void>;
	/** Counts each box's fresh starts, so a save sent before one can't be refused after it. */
	fresh: Map<ComposerScope, number>;
}
const refusals = perHost<Refusals>(() => ({
	scopes: new Map(),
	seen: new Set(),
	fresh: new Map(),
}));
const isRefused = (host: AnyHost, scope: ComposerScope, c: DraftContent) =>
	refusals(host).scopes.get(scope)?.key === keyOf(c);
/** Every box on that draft hears it: the save may be one an earlier visit to the thread started. */
const refuseScope = (
	host: AnyHost,
	scope: ComposerScope,
	c: DraftContent,
	why: string,
) => {
	const { scopes, seen } = refusals(host);
	scopes.set(scope, { key: keyOf(c), why });
	const kept = readJournal(host, scope);
	if (kept) writeJournal(host, scope, { ...kept, refused: true });
	for (const hear of seen) hear();
};
const endRefusal = (host: AnyHost, scope: ComposerScope) => {
	const { scopes, seen, fresh } = refusals(host);
	fresh.set(scope, (fresh.get(scope) ?? 0) + 1);
	if (scopes.delete(scope)) for (const hear of seen) hear();
};

/**
 * Keeps the box's draft (#1024): a localStorage journal on every change, a debounced
 * server save, a keepalive save on page hide, and the "Changed on another device"
 * choice when the server moved past the journal. Null `scope` keeps nothing.
 */
export function useComposerDraft({
	scope,
	content,
	files,
	onRestore,
	client,
}: {
	client: QueryClient;
	scope: ComposerScope | null;
	content: DraftContent;
	files: PendingFile[];
	/** Puts a restored draft into the box; the journal's pending files come with it. */
	onRestore: (content: DraftContent, files: PendingFile[]) => void;
}) {
	const held = refusals(client);
	const hearRefusals = useCallback(
		(hear: () => void) => {
			held.seen.add(hear);
			return () => held.seen.delete(hear);
		},
		[held],
	);
	const server = useServerDraft(scope, client);
	const save = useSaveDraft(client);
	const [loadedScope, setLoadedScope] = useState<ComposerScope | null>(null);
	const [conflict, setConflict] = useState<DraftConflict | null>(null);
	const [unsaved, setUnsaved] = useState(false);
	const refused = useSyncExternalStore(
		hearRefusals,
		() => (scope ? held.scopes.get(scope)?.why : undefined),
		() => undefined,
	);
	const at = useRef({ rev: 0, generation: 0 });
	// One save at a time: a later one starts from the revision the earlier one returned.
	const saving = useRef<Promise<void>>(Promise.resolve());
	// After a send the box is empty; that is not a draft to save over what the server holds.
	const justSent = useRef(false);
	// From the moment a send reads its fields until it settles, no save goes out: a late
	// save would land after the server's tombstone and bring the sent text back (#1101).
	const holding = useRef(false);
	// Bumps on each landed save, so a slower read of the server never rolls the revision back.
	const landed = useRef(0);
	// The document the server last confirmed: a box that still holds it has nothing to save.
	const savedDoc = useRef<ComposerDoc | null>(null);
	// This load restored text the server had refused; it stays marked until a save lands.
	const refusedBefore = useRef(false);
	const restore = useRef(onRestore);
	restore.current = onRestore;
	const latest = useRef({ content, files });
	latest.current = { content, files };
	const loaded = !!scope && loadedScope === scope;

	// Load once per scope, after the server answered (or failed: the journal still restores).
	useEffect(() => {
		if (!scope || loadedScope === scope || server.isPending) return;
		const journal = readJournal(client, scope);
		const r = resolveDraft(journal, server.data ?? null);
		at.current = { rev: 0, generation: 0 };
		savedDoc.current = server.data ? draftDoc(server.data) : null;
		refusedBefore.current = !!journal?.refused && r.kind !== "server";
		if (r.kind === "journal") {
			const s = server.data;
			// The page-hide save landed without the journal hearing back: the server holds this
			// document at a later rev, which is ours, not another device's.
			at.current =
				s &&
				s.generation === r.journal.generation &&
				s.rev >= r.journal.baseRev &&
				sameDoc(r.journal.doc, draftDoc(s))
					? { rev: s.rev, generation: s.generation }
					: { rev: r.journal.baseRev, generation: r.journal.generation };
			restore.current(r.journal, r.journal.files);
		} else if (r.kind === "server") {
			at.current = { rev: r.draft.rev, generation: r.draft.generation };
			restore.current(contentOf(r.draft), journal?.files ?? []);
		} else if (r.kind === "conflict") {
			// Its own base until the person chooses, so no save or send can take the newer draft's place.
			at.current = {
				rev: r.journal.baseRev,
				generation: r.journal.generation,
			};
			restore.current(r.journal, r.journal.files);
			setConflict({ mine: r.journal, theirs: r.draft });
		}
		setLoadedScope(scope);
	}, [scope, loadedScope, server.isPending, server.data]);

	const journalNow = (dirty: boolean): Journal => ({
		...latest.current.content,
		files: latest.current.files,
		baseRev: at.current.rev,
		generation: at.current.generation,
		dirty,
		at: Date.now(),
		...(scope &&
			(refusedBefore.current || held.scopes.has(scope)) && { refused: true }),
	});

	const push = async (retried = false): Promise<void> => {
		const c = latest.current.content;
		if (!scope || holding.current || isRefused(client, scope, c)) return;
		const began = held.fresh.get(scope);
		try {
			const saved = await save.mutateAsync({
				scope,
				...bodyOf(c),
				baseRev: at.current.rev,
				generation: at.current.generation,
			});
			at.current = { rev: saved.rev, generation: saved.generation };
			landed.current++;
			refusedBefore.current = false;
			endRefusal(client, scope);
			savedDoc.current = c.doc;
			const still =
				JSON.stringify(latest.current.content) === JSON.stringify(c);
			writeJournal(client, scope, journalNow(!still));
		} catch (e) {
			const current = conflictCurrent(e);
			if (!current) {
				const why = refusalOf(e);
				if (why && held.fresh.get(scope) === began)
					refuseScope(client, scope, c, why);
				return; // The journal keeps it for the next load.
			}
			// Another device sent this draft: saving again would bring its sent text back there (#1193).
			const sentElsewhere =
				current.generation > at.current.generation &&
				isEmptyContent(contentOf(current));
			// Another device sent, then typed a new draft: saving again would overwrite it.
			const typedElsewhere =
				current.generation > at.current.generation &&
				!isEmptyContent(contentOf(current)) &&
				!sameDoc(draftDoc(current), c.doc);
			// A send moved the generation, or the server holds what we hold: adopt and save again.
			if (
				!retried &&
				!sentElsewhere &&
				!typedElsewhere &&
				(current.generation !== at.current.generation ||
					sameDoc(draftDoc(current), c.doc))
			) {
				at.current = { rev: current.rev, generation: current.generation };
				return push(true);
			}
			setConflict({ mine: c, theirs: current });
		}
	};

	// Every change: the journal now, the server after the debounce.
	const contentKey = JSON.stringify([content, files.map((f) => f.key)]);
	const pushRef = useRef(() => {
		const next = saving.current.then(() => push());
		saving.current = next.catch(() => {});
		return next;
	});
	pushRef.current = () => {
		const next = saving.current.then(() => push());
		saving.current = next.catch(() => {});
		return next;
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: contentKey is the change signal.
	useEffect(() => {
		if (!scope || !loaded) return;
		if (isEmptyContent(content)) endRefusal(client, scope);
		// While the choice is open the journal still keeps every edit, so a reload loses none.
		const ok = writeJournal(client, scope, journalNow(true));
		setUnsaved(!ok);
		if (conflict) return;
		if (isEmptyContent(content) && at.current.rev === 0) return;
		if (savedDoc.current && sameDoc(content.doc, savedDoc.current)) {
			writeJournal(client, scope, journalNow(false));
			return;
		}
		if (isEmptyContent(content) && justSent.current) return;
		justSent.current = false;
		const t = setTimeout(() => void pushRef.current(), DRAFT_DEBOUNCE_MS);
		return () => clearTimeout(t);
	}, [contentKey, scope, loaded, conflict]);

	// Page hide: one keepalive save; past 60 KiB the journal carries it to the next load.
	useEffect(() => {
		if (!scope) return;
		const flush = () => {
			// Not during a send: a save landing before its consume makes the consume keep the sent text (#1100).
			if (holding.current) return;
			const j = readJournal(client, scope);
			if (!j?.dirty || isRefused(client, scope, j)) return;
			keepaliveSave(client, scope, {
				scope,
				...bodyOf(j),
				baseRev: at.current.rev,
				generation: at.current.generation,
			});
		};
		const onVis = () => document.visibilityState === "hidden" && flush();
		window.addEventListener("pagehide", flush);
		document.addEventListener("visibilitychange", onVis);
		return () => {
			window.removeEventListener("pagehide", flush);
			document.removeEventListener("visibilitychange", onVis);
		};
	}, [scope]);

	return {
		loaded,
		conflict,
		/** "Changed on another device" never shows once storage refuses the journal. */
		unsaved,
		/** Why the server refused this draft; the same content is not sent again. */
		refused,
		/** The envelope's draft fields: the server deletes the draft when `draftRev` is current. */
		sendFields: async () => {
			holding.current = true;
			await saving.current;
			// With no revision the server would clear whatever draft it holds, the unchosen one too.
			return scope && (at.current.rev > 0 || conflict)
				? { draftScope: scope, draftRev: at.current.rev }
				: scope
					? { draftScope: scope }
					: {};
		},
		/** The send settled: saves resume, and one goes out for text a failed send left. */
		release: () => {
			if (!holding.current) return;
			holding.current = false;
			if (!justSent.current) void pushRef.current();
		},
		/**
		 * A send went out: the server tombstoned the draft, unless another device saved a newer
		 * one first. The server's own revision and generation replace the assumed ones, and a
		 * newer draft it kept is offered as "Changed on another device" rather than overwritten.
		 */
		sent: () => {
			if (!scope) return;
			const before = at.current;
			at.current = {
				rev: before.rev + 1,
				generation: before.generation + 1,
			};
			justSent.current = true;
			holding.current = false;
			savedDoc.current = null;
			refusedBefore.current = false;
			writeJournal(client, scope, undefined);
			endRefusal(client, scope);
			const savesBefore = landed.current;
			void fetchServerDraft(client, scope).then(
				(now) => {
					if (!now || landed.current !== savesBefore) return;
					at.current = { rev: now.rev, generation: now.generation };
					// The page answered this send itself (an aside, a declined ask): the server
					// kept the draft, so it is emptied here as a send would have (#1101).
					if (now.generation === before.generation && now.rev === before.rev)
						void pushRef.current();
					else if (now.generation === before.generation && now.rev > before.rev)
						setConflict({ mine: latest.current.content, theirs: now });
				},
				() => {},
			);
		},
		keepMine: () => {
			if (!conflict) return;
			at.current = {
				rev: conflict.theirs.rev,
				generation: conflict.theirs.generation,
			};
			setConflict(null);
			void pushRef.current();
		},
		useTheirs: () => {
			if (!conflict || !scope) return;
			at.current = {
				rev: conflict.theirs.rev,
				generation: conflict.theirs.generation,
			};
			restore.current(contentOf(conflict.theirs), []);
			savedDoc.current = draftDoc(conflict.theirs);
			refusedBefore.current = false;
			endRefusal(client, scope);
			writeJournal(client, scope, undefined);
			setConflict(null);
		},
	};
}
