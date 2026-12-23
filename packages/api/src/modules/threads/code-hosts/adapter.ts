// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PrCheckRun, PrHost, PrHostTerms } from "@prismalens/contracts";
import type { AuthenticatedRequestFn } from "@prismalens/integrations";
import type {
	CheckLogRead,
	EtagCache,
	FilesRead,
	HeadRead,
	HostRead,
	LogLocate,
	LogShape,
	PrActivityItem,
	ReplyPosted,
	ReviewThreadsRead,
} from "./common.js";

/** A host kind that has an adapter; `other` is a link PrismaLens shows but never reads. */
export type CodeHostKind = Exclude<PrHost, "other">;

/** What a log read may call beyond the API: the redirect probe and the signed download. */
export interface CheckLogAccess {
	req: AuthenticatedRequestFn;
	/** The API origin `req` is bound to. */
	apiBase: string;
	locate: LogLocate;
	/** Fetches a host-signed log address; no credential goes with it. */
	download: (url: string) => Promise<Response>;
	/** How much of the log to keep; the panel's tail when absent. */
	shape?: LogShape;
}

/**
 * One git host behind the change-request model (#1122). Every read goes through
 * `req`, already bound to the host's fixed API origin with the repository's credential.
 */
export interface CodeHostAdapter {
	readTarget?(
		req: AuthenticatedRequestFn,
		repo: string,
		number: number,
	): Promise<string | null>;
	finish?(
		req: AuthenticatedRequestFn,
		repo: string,
		number: number,
		input: import("@prismalens/contracts").PrFinishInput,
		detail: import("@prismalens/contracts").PrDetail,
		apiBase: string,
	): Promise<void>;
	readonly kind: CodeHostKind;
	/** The host's own words; the UI renders these from the contract, never its own. */
	readonly terms: PrHostTerms;
	/** The API origin for a web host, from a fixed mapping, never from a URL's path. */
	apiBase(host: string): string;
	/** A change request's repo path and number from its web URL's path segments; null when not this host's. */
	parsePath(
		parts: string[],
	): { repoParts: string[]; number: string | undefined } | null;
	/** The web URL's path after the repo, so stored and compared URLs agree. */
	webPath(number: number): string;
	/** The change request: state, review, checks or pipeline jobs, conflicts and detail. */
	read(
		req: AuthenticatedRequestFn,
		repo: string,
		number: number,
		cache: EtagCache,
	): Promise<HostRead>;
	/** Reviews and comments, oldest first, for the status feed. */
	readActivity(
		req: AuthenticatedRequestFn,
		repo: string,
		number: number,
		cache: EtagCache,
	): Promise<PrActivityItem[]>;
	setReviewResolved?(
		req: AuthenticatedRequestFn,
		threadId: string,
		resolved: boolean,
		apiBase?: string,
	): Promise<void>;
	readReviewThreads(
		req: AuthenticatedRequestFn,
		repo: string,
		number: number,
		apiBase?: string,
	): Promise<ReviewThreadsRead>;
	/**
	 * A person's reply to one review thread, as them (#1101 category 15); never an agent's
	 * (#1131). Throws `HostWriteError` with the cause when the host refuses it.
	 */
	replyToReviewThread(
		req: AuthenticatedRequestFn,
		repo: string,
		number: number,
		threadId: string,
		body: string,
		apiBase?: string,
	): Promise<ReplyPosted>;
	/** One check's or job's failing step and log tail, or why there is none. */
	readCheckLog(
		access: CheckLogAccess,
		repo: string,
		run: PrCheckRun,
	): Promise<CheckLogRead>;
	/** The connected account's login, or null without one: its own comments are not news. */
	readViewer(
		req: AuthenticatedRequestFn,
		cache: EtagCache,
	): Promise<string | null>;
	/** The head branch on the host (#1101 bar 15.1), read beside the change request on each poll. */
	readHead(
		req: AuthenticatedRequestFn,
		repo: string,
		number: number,
		ref: string,
		cache: EtagCache,
	): Promise<HeadRead>;
	/**
	 * Run one check or job again, as the person who asked (#1176 D9). Throws
	 * `HostWriteError` when the host refuses it, "unreachable" when it did not answer.
	 */
	rerunCheck?(
		req: AuthenticatedRequestFn,
		repo: string,
		run: PrCheckRun,
	): Promise<void>;
	/** The files the change request changes, with their patches (#1176 D14). */
	readFiles?(
		req: AuthenticatedRequestFn,
		repo: string,
		number: number,
	): Promise<FilesRead>;
	/**
	 * The change request whose source is the repository's own `branch`, as its web URL: an open
	 * one, else the newest finished after `since`, when the thread began.
	 */
	findByBranch(
		req: AuthenticatedRequestFn,
		repo: string,
		branch: string,
		since: Date,
	): Promise<string | null>;
}
