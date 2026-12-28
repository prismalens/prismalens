// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { signToneFor } from "@prismalens/wire";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUp, Folder, FolderOpen, Link2, Plus } from "lucide-react";
import {
	type DragEvent,
	type ReactNode,
	useDeferredValue,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { TileTabs } from "@/components/kit/Tabs";
import { Text } from "@/components/kit/Text";
import { GitLogin } from "@/components/settings/GitLogin";
import { SourceConnectDialog } from "@/components/settings/SourceConnectDialog";
import { Press } from "@/components/shared/Press";
import { Loading, Problem } from "@/components/shared/State";
import { Kbd } from "@/components/shell/RowAsk";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useOperator } from "@/hooks/use-operator";
import { useGitHosts } from "@/lib/api/hooks/use-app-settings-orpc";
import { useImportAvailability } from "@/lib/api/hooks/use-project-import";
import { useAllRepositories } from "@/lib/api/hooks/use-repositories-orpc";
import { useFolderPicker } from "@/lib/folder-picker";
import { useHost } from "@/lib/host/session";
import {
	BROWSE_ERROR,
	isGitUrl,
	shownEntries,
	sourceOf,
	splitTyped,
} from "@/lib/project-source";
import { bindingOf, isMac, keyCaps } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { type Found, FoundCard, foundAt, foundUrl } from "./FoundCard";
import { type HostChoice, HostRepoPicker, hostChoices } from "./HostRepoPicker";
import { type ImportDone, ImportProjects } from "./ImportProjects";
import { LISTED, LISTED_ROW, moveInList } from "./listed";
import { HostLogo } from "./ProjectParts";

// Whitespace, so no host name (which never has any) can equal a way of adding.
const FOLDER = "source folder";
const URL_ROW = "source url";
const AGENTS_ROW = "source agents";
const FORM = "add-project-form";

interface Way {
	id: string;
	label: string;
	icon: ReactNode;
	testId: string;
}
const waysOf = (choices: readonly HostChoice[], agents: boolean): Way[] => [
	{
		id: FOLDER,
		label: "This computer",
		icon: <Folder aria-hidden className="size-5 text-text-2" />,
		testId: "folder",
	},
	...choices.map((c) => ({
		id: c.host,
		label: c.label,
		icon: <HostLogo host={c.host} size="title" />,
		testId: c.kindId,
	})),
	{
		id: URL_ROW,
		label: "Git URL",
		icon: <Link2 aria-hidden className="size-5 text-text-2" />,
		testId: "url",
	},
	...(agents
		? [
				{
					id: AGENTS_ROW,
					label: "Your agents",
					icon: (
						<span className="flex h-5 items-center gap-1">
							<AgentMark id="claude-code" size="title" />
							<AgentMark id="codex" size="title" />
						</span>
					),
					testId: "agents",
				},
			]
		: []),
];
const TILE =
	"flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-pool px-1 py-2.5 text-meta outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50";

/** No project yet: every way to add one, at once. */
export function AddWays({ onPick }: { onPick: (id: string) => void }) {
	const agents = useImportAvailability().data?.available === true;
	return (
		<div
			className="flex flex-col items-center gap-5 pt-[14vh]"
			data-testid="projects-none"
		>
			<h2 className="text-title text-text-1">Add your first project</h2>
			<div className="grid w-full max-w-120 grid-cols-3 gap-2">
				{waysOf(hostChoices([]), agents).map((w) => (
					<button
						key={w.id}
						type="button"
						onClick={() => onPick(w.id)}
						className={cn(
							TILE,
							"outlined h-22 text-body text-text-1 hover:bg-row-hover",
						)}
						data-testid={`add-first-${w.testId}`}
					>
						{w.icon}
						{w.label}
					</button>
				))}
			</div>
		</div>
	);
}

/**
 * One dialog for every way a project comes in (#1020, #1024): a folder, a code host's
 * repository, a git URL, or the folders the agents worked in. It says what stands behind a
 * pick before it is added, and hands the source back; the caller adds it or fills a field.
 */
export function AddProjectDialog({
	open,
	onOpenChange,
	onChoose,
	title = "Add project",
	submitLabel = "Add project",
	folderOnly = false,
	pending = false,
	error: refusal = null,
	onImported,
	initialPath = "",
	from: startAt,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** A promise that rejects keeps the pick, with `error` beside it. */
	onChoose: (source: string) => void | Promise<unknown>;
	title?: string;
	submitLabel?: string;
	/** A place on disk, not a project: only the folder list, and nothing said about it. */
	folderOnly?: boolean;
	pending?: boolean;
	error?: string | null;
	/** Offers "Your agents": the folders the agents' history names, added and handed back (#1239). */
	onImported?: (done: ImportDone) => void;
	/** A folder already picked elsewhere or a git URL dropped, so it need not be found again. */
	initialPath?: string;
	/** The way it opens at, one of `AddWays`' ids. */
	from?: string;
}) {
	const { orpc } = useHost();
	const [typed, setTyped] = useState(initialPath);
	// What the folder list follows: typing moves it, a press in it does not.
	const [seek, setSeek] = useState(initialPath);
	const put = (path: string) => {
		setTyped(path);
		setSeek(path);
	};
	useEffect(() => {
		if (!open) return;
		setTyped(initialPath);
		setSeek(initialPath);
	}, [open, initialPath]);
	const { managesPairing: host } = useOperator();
	const folders = useFolderPicker(host);
	const hosts = useGitHosts(open && !folderOnly);
	const choices = useMemo(() => hostChoices(hosts.data ?? []), [hosts.data]);
	const agents =
		useImportAvailability(open && !!onImported && !folderOnly).data
			?.available === true && !!onImported;
	const ways = waysOf(choices, agents);
	// This computer leads and stays the default: the order never follows the sign-ins.
	const [way, setWay] = useState(startAt ?? FOLDER);
	const [byKey, setByKey] = useState(false);
	const [repo, setRepo] = useState<Found | null>(null);
	const [connecting, setConnecting] = useState<HostChoice | null>(null);
	const [actions, setActions] = useState<HTMLDivElement | null>(null);
	const [signingIn, setSigningIn] = useState(false);
	// A refusal is about the source it was given for, not the next pick.
	const [tried, setTried] = useState(initialPath);
	const isUrl = !folderOnly && isGitUrl(typed);
	const from = folderOnly ? FOLDER : isUrl ? URL_ROW : way;
	const go = (id: string) => {
		setWay(id);
		setRepo(null);
		put("");
	};
	const choice = choices.find((c) => c.host === from);
	const importing = from === AGENTS_ROW && agents;
	const browsing = from === FOLDER;

	const { dir, prefix } = splitTyped(useDeferredValue(seek));
	const listing = useQuery({
		...orpc.repositories.browseFolders.queryOptions({ input: { path: dir } }),
		enabled: open && host && browsing,
		staleTime: 5_000,
		placeholderData: (prev) => prev,
	});
	const at = listing.data;
	const entries = at?.ok ? shownEntries(at.entries, prefix, false) : [];
	const source = repo?.source ?? sourceOf(typed);
	const error = tried === source ? refusal : null;

	// The folder itself, read as Add would find it.
	const path = useDeferredValue(browsing ? source : "");
	const probe = useQuery({
		...orpc.repositories.browseFolders.queryOptions({ input: { path } }),
		enabled: open && host && browsing && !folderOnly && !!path,
		staleTime: 5_000,
	});
	const projects = useAllRepositories({ enabled: open && !folderOnly }).data
		?.data;
	const found: Found | null = folderOnly
		? null
		: repo
			? repo
			: from === URL_ROW
				? foundUrl(typed, projects)
				: browsing && host && source
					? foundAt(source, probe.data, probe.isError, {
							// A name still being typed is not a folder that is missing.
							typing: entries.length > 0 && !!prefix && seek === typed,
							projects,
						})
					: null;
	const signIn =
		error && found?.host
			? choices.find(
					(c) => c.host === found.host && c.access?.state === "signed-out",
				)
			: undefined;
	const canAdd =
		!!source &&
		!pending &&
		(folderOnly || !found || found.adds) &&
		(from !== URL_ROW || isGitUrl(source));

	const choose = (s: string) => {
		if (!s || pending) return;
		setTried(s);
		// A refusal shows as `error`, so it is no loose rejection here.
		onChoose(s)?.catch(() => {});
	};
	// What the dialog shows when a pick resolves, not when it was clicked.
	const now = useRef({ open, from, pending });
	now.current = { open, from, pending };
	// A pick that resolves after this dialog unmounted (its owner closes it that way) fills nothing.
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	const [picking, setPicking] = useState(false);
	const [pickFailed, setPickFailed] = useState(false);
	const pickNative = async () => {
		setPicking(true);
		setPickFailed(false);
		const got = await folders.pick().finally(() => setPicking(false));
		if (got.status === "failed") setPickFailed(true);
		if (got.status !== "picked") return;
		const cur = now.current;
		if (!mounted.current || !cur.open || cur.from !== FOLDER || cur.pending)
			return;
		put(got.path);
		if (folderOnly) choose(got.path);
	};
	const sep = at?.ok && at.path.includes("\\") ? "\\" : "/";
	const into = (p: string) => put(p.endsWith(sep) ? p : `${p}${sep}`);
	const used = projects?.flatMap((p) => (p.sign ? [p.sign.tone] : [])) ?? [];
	const navigate = useNavigate();

	return (
		<Dialog open={open && !signingIn} onOpenChange={onOpenChange}>
			<DialogContent
				size="lg"
				className="flex h-[min(620px,88dvh)] flex-col gap-3 overflow-hidden"
				onDragOver={(e: DragEvent) => {
					if (!folderOnly && e.dataTransfer.types.includes("text/uri-list"))
						e.preventDefault();
				}}
				onDrop={(e: DragEvent) => {
					const url = e.dataTransfer.getData("text/uri-list").split("\n")[0];
					if (folderOnly || !url || !isGitUrl(url)) return;
					e.preventDefault();
					go(URL_ROW);
					put(url.trim());
				}}
				data-testid="add-project-dialog"
			>
				<DialogTitle className="shrink-0">{title}</DialogTitle>
				{!folderOnly && (
					<TileTabs
						label="Add from"
						value={from}
						disabled={picking || pending}
						items={ways.map((w) => ({
							value: w.id,
							label: w.label,
							icon: w.icon,
							testId: `add-project-row-${w.testId}`,
						}))}
						onPick={(id, keyed) => {
							setByKey(keyed);
							go(id);
						}}
						className="shrink-0 grid-cols-6 max-md:grid-cols-3"
						testId="add-project-from"
					/>
				)}
				<DialogBody
					className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden"
					data-testid="add-project-body"
				>
					{browsing && (
						<>
							<div className="flex shrink-0 items-center gap-2">
								<Input
									autoFocus={!byKey}
									form={FORM}
									value={typed}
									onChange={(e) => put(e.target.value)}
									placeholder={folderOnly ? "Folder" : "Folder path"}
									aria-label={folderOnly ? "Folder" : "Folder path"}
									className="min-w-0 flex-1 font-mono"
									data-testid="add-project-source"
								/>
								{folders.available && (
									<Button
										type="button"
										variant="secondary"
										disabled={picking}
										onClick={() => void pickNative()}
										data-testid="add-project-pick-folder"
									>
										<FolderOpen />
										Browse…
									</Button>
								)}
							</div>
							{pickFailed && (
								<p
									className="text-meta text-danger"
									role="alert"
									data-testid="add-project-pick-failed"
								>
									The folder dialog did not open. Try again.
								</p>
							)}
							{host &&
								(at && !at.ok ? (
									<p
										className="px-1 py-1 text-meta text-text-3"
										data-testid="add-project-browse-error"
										data-error={at.error}
									>
										{BROWSE_ERROR[at.error]}
									</p>
								) : (
									<ul
										aria-label="Folders"
										onKeyDown={moveInList}
										className={LISTED}
										data-testid="add-project-entries"
									>
										{at?.ok && at.parent && (
											<li>
												<button
													type="button"
													className={cn(LISTED_ROW, "text-text-3")}
													onClick={() => at.parent && into(at.parent)}
													data-testid="add-project-up"
												>
													<span className="flex w-5 shrink-0 justify-center">
														<ArrowUp aria-hidden className="size-4" />
													</span>
													<Text overflow="truncate">{at.path}</Text>
												</button>
											</li>
										)}
										{entries.map((e) => (
											<li key={e.path}>
												<button
													type="button"
													aria-pressed={source === e.path}
													// The second press goes into it.
													onClick={() =>
														source === e.path ? into(e.path) : setTyped(e.path)
													}
													className={LISTED_ROW}
													data-testid="add-project-entry"
												>
													<span className="flex w-5 shrink-0 justify-center">
														{e.git ? (
															<HostLogo size="page" />
														) : (
															<Folder
																aria-hidden
																className="size-4 text-text-3"
															/>
														)}
													</span>
													<Text overflow="truncate">{e.name}</Text>
												</button>
											</li>
										))}
										{at?.ok && entries.length === 0 && (
											<li className="px-2.5 py-2 text-meta text-text-3">
												No folders
											</li>
										)}
										{at?.ok && at.truncated && (
											<li className="px-2.5 py-2 text-meta text-text-3">
												More not shown
											</li>
										)}
									</ul>
								))}
						</>
					)}
					{from === URL_ROW && (
						<Input
							autoFocus={!byKey}
							form={FORM}
							value={typed}
							onChange={(e) => {
								setWay(URL_ROW);
								put(e.target.value);
							}}
							placeholder="https://github.com/owner/repository"
							aria-label="Git URL"
							className="shrink-0 font-mono"
							data-testid="add-project-url"
						/>
					)}
					{choice &&
						(hosts.isError && !hosts.data ? (
							<Problem
								text="Code hosts did not load."
								onRetry={() => void hosts.refetch()}
							/>
						) : !hosts.data ? (
							<Loading rows={4} />
						) : choice.connected ? (
							<HostRepoPicker
								key={choice.host}
								choice={choice}
								autoFocus={!byKey}
								picked={source}
								onPick={setRepo}
								onToken={() => setConnecting(choice)}
								projects={projects}
							/>
						) : (
							<SignInTo
								choice={choice}
								onStage={() => setSigningIn(true)}
								onEnd={() => {
									setSigningIn(false);
									void hosts.refetch();
								}}
								onToken={() => setConnecting(choice)}
								onRetry={() => void hosts.refetch()}
							/>
						))}
					{importing && onImported && (
						<div className={LISTED}>
							<ImportProjects
								autoStart
								onDone={onImported}
								onChooseFolder={() => go(FOLDER)}
								actionsIn={actions}
								used={used}
							/>
						</div>
					)}
				</DialogBody>
				{folderOnly
					? error && (
							<p
								className="shrink-0 text-meta text-danger"
								role="alert"
								data-testid="add-project-error"
							>
								{error}
							</p>
						)
					: !importing && (
							<FoundCard
								found={found}
								tone={signToneFor(found?.name ?? "", used)}
								error={
									signIn && error?.startsWith("No credential for ")
										? `Signed out of ${signIn.label}`
										: error
								}
								act={
									signIn ? (
										<SignInButtons
											choice={signIn}
											onStage={() => setSigningIn(true)}
											onEnd={() => {
												setSigningIn(false);
												void hosts.refetch();
											}}
											onToken={() => setConnecting(signIn)}
										/>
									) : found?.is === "unreadable" ? (
										<Button
											variant="secondary"
											onClick={() => void probe.refetch()}
										>
											Retry
										</Button>
									) : found?.already ? (
										<Button
											variant="secondary"
											onClick={() => {
												onOpenChange(false);
												void navigate({
													to: "/projects/$id",
													params: { id: found.already ?? "" },
												});
											}}
											data-testid="add-project-open"
										>
											Open
										</Button>
									) : null
								}
							/>
						)}
				<form
					id={FORM}
					className="hidden"
					onSubmit={(e) => {
						e.preventDefault();
						if (canAdd) choose(source);
					}}
				/>
				<div className="flex shrink-0 justify-end gap-2">
					<Button
						type="button"
						variant="text"
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<div ref={setActions} className="contents" />
					{!importing && (
						<Button
							type="submit"
							form={FORM}
							disabled={!canAdd}
							data-testid="add-project-submit"
							aria-keyshortcuts={isMac() ? "Meta+Enter" : "Control+Enter"}
						>
							{!folderOnly && <Plus />}
							{submitLabel}
							<Kbd>
								{keyCaps(bindingOf("dialog-submit"))[0]?.join(" ") ?? ""}
							</Kbd>
						</Button>
					)}
				</div>
				{connecting && (
					<SourceConnectDialog
						open
						onOpenChange={(o) => {
							if (o) return;
							setConnecting(null);
							void hosts.refetch();
						}}
						forHost={connecting.host}
						// A saved token opens its repositories, where the sign-in stood.
						onSaved={() => void hosts.refetch()}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

interface SignInProps {
	choice: HostChoice;
	onStage: () => void;
	onEnd: () => void;
	onToken: () => void;
}

/** The host's own tool signs in where there is one; a token always can. */
function SignInButtons({ choice, onStage, onEnd, onToken }: SignInProps) {
	const cli = choice.access?.cli;
	return (
		<span className="flex flex-wrap items-center justify-end gap-2">
			{cli && <GitLogin cli={cli} onStage={onStage} onEnd={onEnd} />}
			<Button
				type="button"
				variant={cli ? "text" : "default"}
				onClick={onToken}
				data-testid={`add-project-connect-${choice.kindId}`}
			>
				{cli ? "Use a token" : `Sign in to ${choice.label}`}
			</Button>
		</span>
	);
}

/** Where a host's repositories will be, until it is signed in. */
function SignInTo({
	onRetry,
	...p
}: SignInProps & {
	onRetry: () => void;
}) {
	return (
		<div
			className="flex flex-1 flex-col items-center justify-center gap-4"
			data-testid="add-project-signed-out"
		>
			<HostLogo host={p.choice.host} size="title" />
			{p.choice.access?.state === "unknown" ? (
				<Problem
					text={`Could not check ${p.choice.label}.`}
					onRetry={onRetry}
				/>
			) : (
				<SignInButtons {...p} />
			)}
		</div>
	);
}

/** A field's Browse button: the same dialog, handing the pick back to fill the field. */
export function BrowseButton({
	onPick,
	folderOnly = false,
	disabled = false,
	label = "Browse",
	ariaLabel,
	testId = "browse-folder",
	pending = false,
	error = null,
	size,
	icon = true,
	link,
}: {
	size?: "sm";
	/** Reads as a link in a sentence, with these classes, and not as a button. */
	link?: string;
	/** False where the row beside it already draws a folder. */
	icon?: boolean;
	/** A promise keeps the dialog and its pick open until it resolves; a rejection shows `error` there. */
	onPick: (source: string) => void | Promise<unknown>;
	folderOnly?: boolean;
	disabled?: boolean;
	label?: string;
	/** Names what it is for, where several stand on one page; starts with `label`. */
	ariaLabel?: string;
	testId?: string;
	pending?: boolean;
	error?: string | null;
}) {
	const [open, setOpen] = useState(false);
	return (
		<>
			{link ? (
				<Press
					type="button"
					className={link}
					aria-label={ariaLabel}
					disabled={disabled}
					onClick={() => setOpen(true)}
					data-testid={testId}
				>
					{label}
				</Press>
			) : (
				<Button
					type="button"
					variant="secondary"
					size={size}
					aria-label={ariaLabel}
					disabled={disabled}
					onClick={() => setOpen(true)}
					data-testid={testId}
				>
					{icon && <FolderOpen />}
					{label}
				</Button>
			)}
			{open && (
				<AddProjectDialog
					open
					onOpenChange={setOpen}
					title={folderOnly ? "Choose a folder" : "Choose code"}
					submitLabel="Use"
					folderOnly={folderOnly}
					pending={pending}
					error={error}
					onChoose={(s) => {
						const done = onPick(s);
						if (!done) {
							setOpen(false);
							return;
						}
						return done.then(() => setOpen(false));
					}}
				/>
			)}
		</>
	);
}
