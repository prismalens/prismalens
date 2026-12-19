// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitCommand, GitResult } from "@prismalens/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import { orpc } from "@/lib/api/orpc-client";
import { getErrorMessage } from "@/lib/get-error-message";
import type { DialogAction } from "./details.actions";

interface Props {
	id: string;
	repository: string;
	action: DialogAction;
	suggested: string;
	onClose: () => void;
	onDone: () => void;
}
type Preview = NonNullable<GitResult["preview"]>;
export function GitDialog(props: Props) {
	const { id, repository, action, onClose, onDone } = props;
	const client = useQueryClient();
	const [dirty, setDirty] = useState(false);
	const [discard, setDiscard] = useState(false);
	const [opener] = useState(() => document.activeElement);
	const review = useQuery({
		queryKey: ["git-preview", id, repository, action],
		gcTime: 0,
		staleTime: Infinity,
		retry: false,
		queryFn: async () => {
			const result = await orpc.threads.gitAction.call({
				id,
				repository,
				command: {
					action: "preview",
					...(action === "createPr" ? { createPr: true } : {}),
					publish: action === "publish",
				},
			});
			if (!result.preview) throw new Error(result.message);
			return result.preview;
		},
	});
	const submit = useMutation({
		mutationFn: async (command: GitCommand) => {
			const result = await orpc.threads.gitAction.call({
				id,
				repository,
				command: {
					...command,
					expectedHead: review.data?.head,
					expectedDestination: review.data?.destination,
				},
			});
			if (result.error) throw new Error(result.message);
			return result;
		},
		onSuccess: (result) => {
			toast({ title: result.message });
			onDone();
			void client.invalidateQueries({
				predicate: (q) =>
					q.queryKey[0] !== "git-preview" &&
					JSON.stringify(q.queryKey).includes(id),
			});
		},
	});
	const cancel = () => {
		if (submit.isPending) return;
		if (discard) setDiscard(false);
		else if (dirty) setDiscard(true);
		else onClose();
	};
	const preview = review.data;
	const label = {
		publish: "Publish",
		commit: "Commit",
		createBranch: "Create branch",
		branchAndPush: "Create branch and push",
		push: "Push",
		createPr: preview?.host === "glab" ? "Create MR" : "Create PR",
	}[action];
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) cancel();
			}}
		>
			<DialogContent
				className="flex flex-col overflow-hidden"
				onCloseAutoFocus={(e) => {
					e.preventDefault();
					requestAnimationFrame(() => {
						const buttons = Array.from(
							document.querySelectorAll<HTMLElement>(
								'[data-testid="details-git-action"]',
							),
						).filter((el) => el.getClientRects().length);
						const trigger = buttons.find((el) => el.dataset.action === action);
						(
							trigger ??
							(opener instanceof HTMLElement &&
							opener.isConnected &&
							opener !== document.body
								? opener
								: buttons[0])
						)?.focus();
					});
				}}
			>
				<DialogHeader>
					<DialogTitle>{discard ? "Discard changes?" : label}</DialogTitle>
					<DialogDescription>
						{discard
							? "Your edits to this form will be lost."
							: repository +
								(preview?.destination ? " (" + preview.destination + ")" : "") +
								(preview?.branch ? " · " + preview.branch : "")}
					</DialogDescription>
				</DialogHeader>
				{review.isPending && (
					<DialogBody>
						<Loading rows={2} />
					</DialogBody>
				)}
				{review.error && (
					<DialogBody>
						<Problem
							text={getErrorMessage(review.error)}
							onRetry={() => void review.refetch()}
						/>
					</DialogBody>
				)}
				{preview && (
					<GitForm
						{...props}
						preview={preview}
						label={label}
						dirty={() => setDirty(true)}
						busy={submit.isPending}
						error={submit.error ? getErrorMessage(submit.error) : ""}
						cancel={cancel}
						discard={discard}
						refresh={async () => {
							const next = await review.refetch();
							if (next.isSuccess) {
								submit.reset();
								return next.data.files;
							}
							return undefined;
						}}
						send={submit.mutate}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function GitForm({
	action,
	suggested,
	preview: p,
	label,
	busy,
	error,
	discard,
	onClose,
	dirty,
	refresh,
	cancel,
	send,
}: Props & {
	preview: Preview;
	label: string;
	busy: boolean;
	error: string;
	discard: boolean;
	dirty: () => void;
	refresh: () => Promise<string[] | undefined>;
	cancel: () => void;
	send: (command: GitCommand) => void;
}) {
	const prefix = useId();
	const form = useRef<HTMLFormElement>(null);
	useLayoutEffect(() => {
		if (!discard)
			form.current
				?.querySelector<HTMLElement>(
					"input,textarea,button[type=submit]:enabled",
				)
				?.focus();
	}, [discard]);
	const [message, setMessage] = useState(p.message);
	const [files, setFiles] = useState(p.files);
	const [branch, setBranch] = useState(suggested);
	const [base, setBase] = useState(p.base);
	const [title, setTitle] = useState(p.title);
	const [body, setBody] = useState(p.body);
	const [name, setName] = useState("");
	const [privateRepo, setPrivate] = useState(true);
	const [account, setAccount] = useState(p.accounts?.[0]);
	const [draft, setDraft] = useState(p.prDraft ?? false);
	const needsBranch = action === "commit" && !p.branch;
	const branchForm = action === "createBranch" || action === "branchAndPush";
	const reason =
		needsBranch && !branch.trim()
			? "Enter a branch name."
			: !p.head && action !== "commit"
				? "Commit your first changes before continuing."
				: action === "publish"
					? !account
						? "Sign in to Git hosts in Settings, then reopen Publish."
						: !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)
							? "Enter a repository name without spaces."
							: ""
					: action === "commit"
						? !p.files.length
							? "No changes. Edit a file first."
							: !files.length
								? "Select files to commit."
								: !message.trim()
									? "Enter a commit message."
									: ""
						: action !== "createBranch" && !p.host
							? "Add a GitHub, GitLab or Bitbucket remote first."
							: branchForm
								? !branch.trim()
									? "Enter a branch name."
									: ""
								: !p.branch
									? "Create a branch first."
									: action === "createPr" &&
											(!title.trim() || !base.trim() || base === p.branch)
										? "Enter a title and choose a different base branch."
										: "";
	function submit() {
		if (busy || reason) return;
		if (action === "publish" && account)
			send({ action, ...account, head: p.branch, name, private: privateRepo });
		else if (action === "commit")
			send({
				action,
				files,
				message,
				revision: p.revision,
				...(needsBranch ? { branch } : {}),
			});
		else if (action === "createPr")
			send({ action, head: p.branch, title, body, base, draft, labels: [] });
		else if (action === "push") send({ action, head: p.branch });
		else send({ action: "branch", branch, push: action === "branchAndPush" });
	}
	if (discard)
		return (
			<DialogFooter>
				<Button variant="secondary" onClick={cancel}>
					Cancel
				</Button>
				<Button variant="danger-fill" onClick={onClose}>
					Discard changes
				</Button>
			</DialogFooter>
		);
	return (
		<form
			ref={form}
			className="flex min-h-0 flex-col gap-3"
			onChange={dirty}
			onSubmit={(e) => {
				e.preventDefault();
				submit();
			}}
		>
			<DialogBody>
				<fieldset disabled={busy} className="grid min-w-0 gap-3 text-body">
					{action === "publish" && (
						<>
							<label htmlFor={prefix + "-1"}>
								Repository name
								<Input
									id={prefix + "-1"}
									value={name}
									onChange={(e) => setName(e.target.value)}
								/>
							</label>
							{p.accounts?.map((a) => (
								<Button
									key={a.host}
									type="button"
									variant="secondary"
									aria-pressed={account === a}
									onClick={() => {
										dirty();
										setAccount(a);
									}}
								>
									{account === a ? "Selected: " : ""}
									{a.account} on {a.host}
								</Button>
							))}
							<label htmlFor={prefix + "-2"} className="flex gap-2">
								<Checkbox
									id={prefix + "-2"}
									checked={privateRepo}
									onCheckedChange={(v) => {
										dirty();
										setPrivate(v === true);
									}}
								/>
								Private repository
							</label>
							{account?.host === "github.com" && (
								<p>
									To create a repository, give your GitHub token Administration
									(write) access.
								</p>
							)}
							{!privateRepo && <p>Anyone can read the published history.</p>}
						</>
					)}
					{action === "commit" && (
						<>
							<label htmlFor={prefix + "-3"}>
								Commit message
								<Textarea
									id={prefix + "-3"}
									value={message}
									onChange={(e) => setMessage(e.target.value)}
								/>
							</label>
							{p.files.length > 0 && (
								<div className="flex items-center justify-between gap-2">
									<label
										htmlFor={prefix + "-all"}
										className="flex min-h-8 items-center gap-2"
									>
										<Checkbox
											id={prefix + "-all"}
											checked={
												files.length === p.files.length
													? true
													: files.length
														? "indeterminate"
														: false
											}
											onCheckedChange={(v) => {
												dirty();
												setFiles(v ? p.files : []);
											}}
										/>
										Select all
									</label>
									<span className="text-meta text-text-2">
										{files.length} of {p.files.length} selected
									</span>
								</div>
							)}
							<div className="max-h-[40dvh] min-w-0 overflow-y-auto overscroll-contain">
								{p.files.map((file, i) => (
									<label
										htmlFor={prefix + "-4" + i}
										className="flex min-h-8 items-center gap-2 break-all"
										key={file}
									>
										<Checkbox
											id={prefix + "-4" + i}
											checked={files.includes(file)}
											onCheckedChange={(checked) => {
												dirty();
												setFiles((old) =>
													checked
														? [...old, file]
														: old.filter((f) => f !== file),
												);
											}}
										/>
										{file}
									</label>
								))}
							</div>
						</>
					)}
					{(branchForm || needsBranch) && (
						<label htmlFor={prefix + "-5"}>
							Branch name
							<Input
								id={prefix + "-5"}
								value={branch}
								onChange={(e) => setBranch(e.target.value)}
							/>
						</label>
					)}
					{action === "createPr" && (
						<>
							<label htmlFor={prefix + "-6"}>
								Title
								<Input
									id={prefix + "-6"}
									value={title}
									onChange={(e) => setTitle(e.target.value)}
								/>
							</label>
							<label htmlFor={prefix + "-7"}>
								Description
								<Textarea
									id={prefix + "-7"}
									value={body}
									onChange={(e) => setBody(e.target.value)}
								/>
							</label>
							<label htmlFor={prefix + "-8"}>
								Base branch
								<Input
									id={prefix + "-8"}
									value={base}
									onChange={(e) => setBase(e.target.value)}
								/>
							</label>
							<label
								htmlFor={prefix + "-9"}
								className="flex items-center gap-2"
							>
								<Checkbox
									id={prefix + "-9"}
									checked={draft}
									onCheckedChange={(v) => {
										dirty();
										setDraft(v === true);
									}}
								/>
								Create as draft
							</label>
						</>
					)}
					{action !== "commit" && action !== "createBranch" && (
						<p>
							Push committed changes through {p.head.slice(0, 8)}. Uncommitted
							files stay local.
						</p>
					)}
					{reason && <p>{reason}</p>}
					{error && <p role="alert">{error}</p>}
				</fieldset>
			</DialogBody>
			<DialogFooter>
				<Button
					type="button"
					variant="secondary"
					disabled={busy}
					onClick={cancel}
				>
					Cancel
				</Button>
				{action === "commit" && error ? (
					<Button
						type="button"
						onClick={() => {
							void refresh().then((next) => {
								if (next) setFiles(next);
							});
						}}
					>
						Review files again
					</Button>
				) : (
					<Button type="submit" disabled={busy || !!reason}>
						{busy ? "Working…" : error ? "Retry" : label}
					</Button>
				)}
			</DialogFooter>
		</form>
	);
}
