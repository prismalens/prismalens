// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate, useSearch } from "@tanstack/react-router";
import { FolderOpen, Search } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useImportHandOff } from "@/components/home/use-import-handoff";
import { PrismaLensMark } from "@/components/icons/prismalens-mark";
import { AddProjectFlow } from "@/components/projects/AddProjectFlow";
import { ImportProjects } from "@/components/projects/ImportProjects";
import { TitleBarStrip } from "@/components/TitleBarStrip";
import { Button } from "@/components/ui/button";
import { useOperator } from "@/hooks/use-operator";
import { usePageTitle } from "@/hooks/use-page-title";
import { useToast } from "@/hooks/use-toast";
import { useAddRepositorySource } from "@/lib/api/hooks";
import {
	useDismissImport,
	useImportAvailability,
} from "@/lib/api/hooks/use-project-import";
import { orpc } from "@/lib/api/orpc-client";
import { markFirstContent } from "@/lib/first-paint";
import {
	firstRunNext,
	leftFirstRun,
	markLeftFirstRun,
	withDeadline,
} from "@/lib/first-run";
import { useFolderPicker } from "@/lib/folder-picker";
import { getErrorMessage } from "@/lib/get-error-message";
import type { ImportedAgent } from "@/lib/import-agent";

/** `next`: where a redirected load was going. `skip`: leave at once (the desktop window was closed). */
export interface WelcomeSearch {
	next?: string;
	skip?: true;
}

/** The screen's address: `?next=` a path, `?skip` true or "true". */
export const welcomeSearch = (s: Record<string, unknown>): WelcomeSearch => ({
	next: typeof s.next === "string" ? s.next : undefined,
	skip: s.skip === true || s.skip === "true" || undefined,
});

export const WELCOME_TITLE = "Start from the projects you already work in";

/** "Claude Code, Codex and Gemini CLI". */
export const listedNames = (names: readonly string[]) =>
	names.length < 2
		? (names[0] ?? "")
		: `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The screen's column, shared by the route and the gallery. */
export function WelcomeFrame({
	onSkip,
	skipping = false,
	acted = false,
	children,
}: {
	onSkip: () => void;
	skipping?: boolean;
	/** A scan has run, or the screen was opened again: leaving is no longer skipping. */
	acted?: boolean;
	children: ReactNode;
}) {
	return (
		<section
			className="mx-auto flex min-h-full w-full max-w-[560px] flex-col gap-4 pt-[min(12vh,80px)] pb-10"
			aria-labelledby="welcome-title"
			data-testid="welcome"
		>
			<div className="flex items-center gap-2.5 text-body font-semibold text-text-1">
				<PrismaLensMark className="size-[18px]" />
				PrismaLens
				<Button
					type="button"
					variant="text"
					className="-mr-2 ml-auto"
					disabled={skipping}
					onClick={onSkip}
					data-testid="welcome-skip"
				>
					{acted ? "Open PrismaLens" : "Skip"}
				</Button>
			</div>
			<h1 id="welcome-title" className="text-display text-balance text-text-1">
				{WELCOME_TITLE}
			</h1>
			{children}
		</section>
	);
}

/** Before anything is read: what is looked at, that nothing leaves, and the two ways in. */
export function WelcomeAsk({
	names,
	onLook,
	onChooseFolder,
}: {
	names: string;
	onLook: () => void;
	onChooseFolder: () => void;
}) {
	return (
		<div className="grid gap-5">
			<p className="text-body text-text-2">
				PrismaLens can look in your coding agents' history on this computer
				{names ? ` (${names})` : ""} for the folders you work in. Nothing is
				sent anywhere.
			</p>
			<div className="flex flex-wrap items-center gap-3">
				<Button type="button" onClick={onLook} data-testid="import-look">
					<Search />
					Look for projects
				</Button>
				<Button
					type="button"
					variant="secondary"
					onClick={onChooseFolder}
					data-testid="welcome-choose-folder"
				>
					<FolderOpen />
					Choose a folder
				</Button>
			</div>
			<p className="text-meta text-text-2">
				You can do this later from Add project.
			</p>
		</div>
	);
}

/**
 * First run's one-time screen (#1239 (e)): shown before Home until it is skipped or a project
 * arrives, then never again; the server keeps that per workspace. Every way out ends at a composer.
 */
export function Welcome() {
	usePageTitle("Welcome");
	const navigate = useNavigate();
	// Read here, not by the route, so the app's first paint never carries the parser.
	const search = welcomeSearch(useSearch({ strict: false }));
	const queryClient = useQueryClient();
	const { toast } = useToast();
	const handOff = useImportHandOff();
	const dismiss = useDismissImport();
	const avail = useImportAvailability();
	const { managesPairing: host } = useOperator();
	const folders = useFolderPicker(host);
	const addSource = useAddRepositorySource();
	const [adding, setAdding] = useState<{ path?: string; error?: string }>();
	const [looked, setLooked] = useState(false);
	const [openRows, setOpenRows] = useState<number | null>(null);

	const leave = async (to?: {
		repositoryId: string;
		agents: ImportedAgent[];
	}) => {
		// A save that fails still lets this device leave; the next start saves it again.
		await markLeftFirstRun();
		const saved = await withDeadline(
			dismiss.mutateAsync({ dismissed: true }).then(() => true),
			false,
		);
		if (!saved)
			queryClient.setQueryData(
				orpc.projectImport.importAvailable.queryKey({ input: {} }),
				(old) => (old ? { ...old, dismissed: true } : old),
			);
		// Replace: Back never returns to a screen that is done.
		if (!to)
			return navigate({
				href: firstRunNext(search.next) ?? "/new",
				replace: true,
			});
		return navigate({
			to: "/new",
			search: handOff(to.repositoryId, to.agents),
			replace: true,
		});
	};
	// The landing page this replaced never paints, so its first-paint hold ends here.
	useEffect(() => markFirstContent(), []);
	// Closed on the desktop, or already left on this device (a save that failed): leave again.
	const skipped = useRef(false);
	const [checking, setChecking] = useState(true);
	useEffect(() => {
		if (skipped.current) return;
		skipped.current = true;
		if (search.skip) return void leave();
		void leftFirstRun().then((left) => (left ? leave() : setChecking(false)));
	});
	// The desktop app picks in its own window; a browser gets Add project, path and Browse alike.
	const chooseFolder = async () => {
		if (!folders.desktop || !folders.available) return setAdding({});
		const got = await folders.pick();
		if (got.status === "cancelled") return;
		if (got.status !== "picked") return setAdding({});
		try {
			const repo = await addSource.mutateAsync({ source: got.path });
			await leave({ repositoryId: repo.id, agents: [] });
		} catch (err) {
			setAdding({ path: got.path, error: getErrorMessage(err) });
		}
	};
	// Only the host's own session reads history; any other device has nothing to do here.
	if (avail.data && !avail.data.available)
		return <Navigate to="/new" replace />;
	if (search.skip || checking) return null;
	// Every agent the scan reads, as its notes will list them.
	const readers = avail.data?.agents ?? [];

	return (
		<div className="fixed inset-0 z-50 overflow-y-auto bg-canvas px-4 desktop:pt-(--header-h)">
			<TitleBarStrip />
			<WelcomeFrame
				onSkip={() => void leave()}
				skipping={dismiss.isPending}
				acted={
					openRows === 0 ||
					(openRows === null && !looked && avail.data?.dismissed === true)
				}
			>
				<ImportProjects
					onDone={(done) => {
						if (done.added > 1)
							toast({ title: `Added ${done.added} projects` });
						void leave(done);
					}}
					onChooseFolder={() => void chooseFolder()}
					doneAction={{ label: "Open PrismaLens", onClick: () => void leave() }}
					onOpenRows={setOpenRows}
					head={(start) => (
						<WelcomeAsk
							names={listedNames(readers.map((a) => a.name))}
							onLook={() => {
								setLooked(true);
								start();
							}}
							onChooseFolder={() => void chooseFolder()}
						/>
					)}
				/>
			</WelcomeFrame>
			{adding && (
				<AddProjectFlow
					onOpenChange={(open) => {
						if (!open) setAdding(undefined);
					}}
					initialPath={adding.path}
					initialError={adding.error ?? null}
					onAdded={(id) => void leave({ repositoryId: id, agents: [] })}
					onImported={(done) => void leave(done)}
				/>
			)}
		</div>
	);
}
