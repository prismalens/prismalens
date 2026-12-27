// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { CODE_HOSTS, codeHostOrder } from "@prismalens/wire/config/code-hosts";
import type { GitHostView } from "@prismalens/wire/schemas";
import {
	type EnvGitToken,
	envTokenFor,
	GitCredential,
	type GitCredentialDisplay,
	helperLabel,
	helperName,
	isSshUrl,
	normalizeGitHost,
	repoLabel,
	repoPath,
	shownRepoUrl,
	urlHost,
} from "../../agents/harness/git-credential.js";
import { gitEnv } from "../../agents/harness/git-env.js";
import {
	formatDay,
	GitFailure,
	type GitFailureCode,
} from "../../agents/harness/git-failure.js";
import {
	effectiveGitUrl,
	GIT_PROBE_TIMEOUT_MS,
	GitSpawnError,
	gitConfigRead,
	outsideRepository,
	spawnGit,
} from "../../agents/harness/git-spawn.js";
import * as clock from "../../host/clock.js";
import { Logger } from "../../host/logger/index.js";
import { HttpError } from "../../shared/utils/http-error.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { isLegacyTemplateId } from "../index.js";
import { CredentialsService } from "./crypto/credentials.service.js";
import {
	type CheckedAccess,
	cliPath,
	cliToken,
	GitHostRateLimit,
	gitReach,
	originOf,
	runTwg,
	supported,
	verify,
} from "./git-access.js";
import { type HostToken, pickOf, readHostToken } from "./host-token.js";
import { IntegrationsService } from "./integrations.service.js";
import { shownError } from "./source-query.js";

export {
	GitCredential,
	type GitCredentialDisplay,
} from "../../agents/harness/git-credential.js";
export { isGitHostTemplate, pickOf } from "./host-token.js";
export type GitCredentialSource = GitCredentialDisplay["source"];
type Candidate = NonNullable<
	NonNullable<GitCredentialDisplay["problem"]>["candidates"]
>[number];

/** What both the service row and a run hand in. `pick` is `metadata.credentialConnectionId`; `connectionId` is the discovery link. */
export interface GitRepoRef {
	sourceKind: "folder" | "url";
	url: string;
	connectionId: string | null;
	pick: string | null;
}

export class GitCredentialAmbiguousError extends GitFailure {
	constructor(
		readonly host: string,
		readonly candidates: Candidate[],
	) {
		super(
			"ambiguous",
			`${candidates.length} saved tokens match ${host}: ${candidates.map((c) => c.label).join(", ")}. Pick one on the repository.`,
			"pick-credential",
		);
		this.name = "GitCredentialAmbiguousError";
	}
}

const expired = (t: HostToken, now = clock.date()) =>
	!!t.tokenExpiresAt && t.tokenExpiresAt < now;
const usable = (t: HostToken) => t.status === "ACTIVE" && !expired(t);
/** Every saved token for the host but a revoked one: two make an unpinned repository ambiguous (#848). */
const hostTokens = (tokens: HostToken[], host: string | null) =>
	host ? tokens.filter((t) => t.host === host && t.status !== "REVOKED") : [];
const candidateOf = (t: HostToken): Candidate => ({
	connectionId: t.connectionId,
	label: t.label,
	fingerprint: t.fingerprint,
});

function tokenDisplay(t: HostToken): GitCredentialDisplay {
	return {
		source: "connection",
		label: `token ${t.label}`,
		via: `${t.templateId}, fp ${t.fingerprint}`,
		connectionId: t.connectionId,
		fingerprint: t.fingerprint,
	};
}

const FOLDER: GitCredentialDisplay = {
	source: "none",
	label: "folder",
	via: "none",
};
const PUBLIC: GitCredentialDisplay = {
	source: "none",
	label: "public",
	via: "none",
};
const SSH: GitCredentialDisplay = {
	source: "machine",
	label: "machine git (ssh keys)",
	via: "ssh keys",
};

const FALL_THROUGH_ON: GitFailureCode[] = ["no-access", "token-rejected"];
/** An expired token cannot explain these, so they surface as themselves (#950). */
const UNRELATED_TO_TOKEN: GitFailureCode[] = ["unreachable", "other"];
const PREVIEW_TTL_MS = 60_000;

function blamed(
	passedOver: GitFailure | undefined,
	err: GitFailure,
): GitFailure {
	return passedOver && !UNRELATED_TO_TOKEN.includes(err.code)
		? passedOver
		: err;
}

type Tier = "pin" | "stored" | "env" | "machine" | "public";

interface Resolution {
	display: GitCredentialDisplay;
	effectiveUrl: string;
	tier: Tier;
	token?: HostToken;
	env?: EnvGitToken & { host: string };
	/** An expired unpinned token passed over: its failure names the fix when the next credential fails too (#950). */
	passedOver?: GitFailure;
}

type ProbeResult =
	| { kind: "none" }
	| { kind: "timeout" }
	| {
			kind: "machine";
			credential: GitCredential;
			display: GitCredentialDisplay;
	  };

@Injectable()
export class GitCredentialService {
	private readonly checks = new Map<
		string,
		{ at: number; value: Promise<CheckedAccess>; preferred?: GitCredential }
	>();

	async projectAccess(id: string) {
		const repo = await this.prisma.repository.findUnique({ where: { id } });
		if (!repo) throw new HttpError(404, "Project not found");
		return (
			await this.checkAccess(
				{
					sourceKind: repo.sourceKind === "folder" ? "folder" : "url",
					url: repo.url,
					connectionId: repo.connectionId,
					pick: pickOf(repo.metadata),
				},
				true,
			)
		).access;
	}

	checkAccess(
		ref: GitRepoRef,
		refresh = false,
		purpose: "repository" | "api" = "repository",
		excluded?: ReadonlySet<string>,
	): Promise<CheckedAccess> {
		const key = [ref.sourceKind, ref.url, ref.pick].join("\0");
		const cacheKey = purpose === "repository" ? key : key + "\0api";
		const hit = this.checks.get(cacheKey);
		if (refresh) this.checks.delete(key + "\0api");
		if (!refresh && hit && clock.now() - hit.at < 30_000) return hit.value;
		const value = this.walk(ref, purpose, excluded).catch(
			(error: unknown): CheckedAccess => ({
				credential: new GitCredential(PUBLIC),
				access: {
					state:
						error instanceof GitFailure && !excluded ? "denied" : "unknown",
					fix:
						error instanceof GitFailure
							? error.message
							: "Could not check access. Refresh to try again.",
				},
			}),
		);
		if (excluded) return value;
		if (this.checks.size >= 128) this.checks.clear();
		this.checks.set(cacheKey, { at: clock.now(), value });
		// Only a completed check can suggest a credential. Git never waits on an API probe.
		void value.then(({ credential, access }) => {
			const entry = this.checks.get(cacheKey);
			if (
				entry?.value === value &&
				access.canRead &&
				access.state !== "unknown"
			)
				entry.preferred = credential;
		});
		return value;
	}

	private async choices(
		ref: GitRepoRef,
		url: string,
		host: string,
		cli: "gh" | "glab" | "twg",
		path: string | undefined,
		transport = false,
	) {
		const tokens = await this.tokens();
		const pinned =
			ref.pick &&
			tokens.find((t) => t.connectionId === ref.pick && t.host === host);
		if (pinned && !usable(pinned))
			throw new GitFailure(
				expired(pinned) ? "token-expired" : "token-rejected",
				"Pinned token " +
					pinned.label +
					" is unavailable. Replace it or set Auto.",
				"replace-token",
			);
		const candidates = hostTokens(tokens, host).filter((t) => usable(t));
		if (pinned)
			return [
				() =>
					new GitCredential(tokenDisplay(pinned), pinned.token, {
						host,
						effectiveUrl: url,
					}),
			];
		const env = envTokenFor(host);
		const https = isSshUrl(url) ? "https://" + host + "/" + repoPath(url) : url;
		const machine = (via: string, token: string) =>
			new GitCredential(
				{
					source: "machine",
					label: via,
					via,
					fingerprint: this.fingerprint(host, token),
				},
				undefined,
				{ host, effectiveUrl: url, machineToken: token },
			);
		return [
			...candidates.map(
				(t) => () =>
					new GitCredential(tokenDisplay(t), t.token, {
						host,
						effectiveUrl: url,
					}),
			),
			() =>
				env
					? new GitCredential(
							{
								source: "env",
								label: "env " + env.variable,
								envVar: env.variable,
								via: env.variable,
								fingerprint: this.fingerprint(host, env.token),
							},
							env.token,
							{ host, effectiveUrl: url },
						)
					: undefined,
			async () => {
				if (!path) return;
				if (cli === "twg")
					return transport
						? undefined
						: new GitCredential(
								{ source: "machine", label: "twg", via: "twg" },
								undefined,
								{
									host,
									effectiveUrl: url,
									twg: (args, signal) => runTwg(path, args, signal),
								},
							);
				const token = await cliToken(path, cli, host);
				return token ? machine(cli, token) : undefined;
			},
			async () => {
				const helper = await this.probe(https, host, undefined, url);
				if (transport && helper.kind !== "machine")
					return (await this.urlConfig("credential.helper", url))
						? new GitCredential(
								{
									source: "machine",
									label: "machine git",
									via: "Git credential helper",
								},
								undefined,
								{ effectiveUrl: url },
							)
						: undefined;
				if (helper.kind === "timeout") throw new Error("Git timed out");
				if (helper.kind === "machine") return helper.credential;
				return;
			},
		];
	}

	// PR polling reads the host API without opening a second Git connection on every poll.
	private async walk(
		ref: GitRepoRef,
		purpose: "repository" | "api",
		excluded?: ReadonlySet<string>,
	): Promise<CheckedAccess> {
		const folder = ref.sourceKind === "folder";
		const url = folder
			? await originOf(ref.url).catch((error: unknown) => {
					if (
						!(error instanceof GitSpawnError) ||
						error.timedOut ||
						!/no such remote|not a git repository/i.test(error.stderr)
					)
						throw error;
					return "";
				})
			: ref.url === "https://" + urlHost(ref.url) + "/"
				? ref.url
				: await this.effectiveUrl(ref.url, true);
		const host = urlHost(url);
		const cli = supported(url);
		if (!host || !cli)
			return {
				credential: new GitCredential(FOLDER),
				access: {
					state: "local",
					fix: url
						? "No supported Git host."
						: "Local only. No remote configured.",
				},
			};
		const root = "https://" + host + "/";
		const target = url === root ? undefined : url;
		const path = cliPath(cli);
		const base = { host, cli: path ? cli : undefined };
		const anonymous = new GitCredential(
			isSshUrl(url) ? SSH : PUBLIC,
			undefined,
			{ effectiveUrl: url },
		);
		const options = await this.choices(ref, url, host, cli, path);
		const ssh = isSshUrl(url);
		const sshRead =
			ssh && purpose === "repository"
				? await gitReach(url, anonymous, folder ? ref.url : undefined)
				: undefined;
		let unknown = false;
		let rateLimited = false;
		let denied: CheckedAccess | undefined;
		let readable: CheckedAccess | undefined;
		let gitOnly: GitCredential | undefined;
		for (const get of options) {
			try {
				const credential = await get();
				if (!credential || excluded?.has(credential.key)) continue;
				const via =
					credential.display.source === "connection"
						? credential.display.label
						: credential.display.via;
				const access = await verify(host, target, credential, via).catch(
					(error: unknown) => {
						unknown = true;
						rateLimited ||= error instanceof GitHostRateLimit;
						return null;
					},
				);
				if (!access) {
					if (credential.twg) continue;
					if (
						!ssh &&
						purpose === "repository" &&
						target &&
						(await gitReach(url, credential))
					)
						gitOnly ??= credential;
					continue;
				}
				if (access.state === "denied") {
					denied ??= { credential: anonymous, access: { ...base, ...access } };
					continue;
				}
				if (!target) return { access: { ...base, ...access }, credential };
				const canRead =
					purpose === "api"
						? true
						: ssh
							? sshRead
							: await gitReach(url, credential);
				if (canRead === undefined) {
					unknown = true;
					continue;
				}
				if (!canRead) {
					denied ??= {
						credential,
						access: {
							...base,
							...access,
							state: "denied",
							canRead,
							fix: ssh
								? "Check your SSH key for " + host + "."
								: credential.twg
									? "twg can read the pull requests. Set up Git access or save a Bitbucket token in Git hosts."
									: "Give " +
										(access.account ?? "this account") +
										" Git read access to this repository.",
						},
					};
					continue;
				}
				const result = { credential, access: { ...base, ...access, canRead } };
				if (ssh && purpose === "repository") {
					result.access.via = via + " (API only)";
					result.access.canPush = undefined;
					result.access.fix = "Git reads via SSH. Push access is unverified.";
				}
				if (access.canPush !== false && access.canOpenPr !== false)
					return result;
				readable ??= result;
			} catch {
				unknown = true;
			}
		}
		if (readable) return readable;
		if (excluded && denied && !unknown) return denied;
		const canRead =
			!!gitOnly ||
			(target && purpose === "repository" && (ssh || !ref.pick)
				? ssh
					? sshRead
					: await gitReach(url, anonymous)
				: false);
		if (unknown || canRead === undefined)
			return {
				credential: gitOnly ?? anonymous,
				access: {
					...base,
					canRead,
					state: "unknown",
					fix: rateLimited
						? "Git host rate limit reached. Try again later."
						: "Could not check access. Refresh to try again.",
				},
			};
		if (gitOnly)
			return {
				credential: gitOnly,
				access: {
					...base,
					state: "signed-out",
					canRead: true,
					via: gitOnly.display.via,
					fix: "Git can read this repository. Sign in for pull requests.",
				},
			};
		if (!canRead && denied) return denied;
		return {
			credential: anonymous,
			access: {
				...base,
				state: canRead && !isSshUrl(url) ? "public" : "signed-out",
				canRead,
				fix:
					cli === "twg" && !target
						? "Save a token to list workspaces. For a repository URL, you can also run twg setup bitbucket."
						: canRead
							? "Sign in for pull requests."
							: target
								? `Check the URL or sign in to ${host}.`
								: `Sign in to ${host}.`,
			},
		};
	}

	async remoteCredential(
		ref: GitRepoRef,
		signal?: AbortSignal,
	): Promise<GitCredential> {
		signal?.throwIfAborted();
		if (ref.sourceKind === "folder") return this.resolveForUse(ref, signal);
		const { credential, access } = await this.checkAccess(ref, false, "api");
		if (access.state === "local") return this.resolveForUse(ref, signal);
		signal?.throwIfAborted();
		if (
			access.state === "unknown" ||
			(ref.pick && access.state !== "ready" && access.state !== "read-only")
		)
			throw new GitFailure(
				access.state === "unknown" ? "unreachable" : "no-access",
				access.fix ?? "Check the selected Git account.",
			);
		if (credential.display.connectionId)
			await this.markUsed(credential.display.connectionId);
		return credential;
	}

	// Git decides whether a read works. Host checks only provide a preference or explain a refusal.
	async withAccess<T>(
		ref: GitRepoRef,
		fn: (cred: GitCredential) => Promise<T>,
		signal?: AbortSignal,
	) {
		signal?.throwIfAborted();
		if (ref.sourceKind === "folder")
			return this.withCredential(ref, fn, signal);
		const url = await this.effectiveUrl(ref.url, true);
		const cli = supported(url);
		const host = urlHost(url);
		if (!host || !cli || isSshUrl(url))
			return this.withCredential(ref, fn, signal);
		const choices = await this.choices(ref, url, host, cli, cliPath(cli), true);
		const key = [ref.sourceKind, ref.url, ref.pick].join("\0");
		const cached = this.checks.get(key);
		const recent =
			!ref.pick && cached && clock.now() - cached.at < 30_000
				? cached.preferred
				: undefined;
		const anonymous = new GitCredential(PUBLIC, undefined, {
			effectiveUrl: url,
		});
		if (!ref.pick) choices.push(() => anonymous);
		if (recent?.effectiveUrl === url) choices.unshift(() => recent);
		const tried = new Set<string>();
		let failure: GitFailure | undefined;
		const refused: GitCredential[] = [];
		for (const get of choices) {
			signal?.throwIfAborted();
			let cred: GitCredential | undefined;
			try {
				cred = await get();
			} catch {
				continue;
			}
			if (!cred || tried.has(cred.key)) continue;
			tried.add(cred.key);
			signal?.throwIfAborted();
			try {
				const result = await fn(cred);
				if (cred.display.connectionId)
					await this.markUsed(cred.display.connectionId);
				return { result, credential: cred.display };
			} catch (error) {
				if (!(error instanceof GitFailure)) throw error;
				if (
					![
						...FALL_THROUGH_ON,
						"not-found",
						"machine-rejected",
						"no-credential",
						"token-expired",
					].includes(error.code)
				)
					throw error;
				this.checks.delete(key);
				this.checks.delete(key + "\0api");
				failure ??= error;
				if (cred.authorization(url, "bearer")) refused.push(cred);
				await this.recordFailure(cred, error);
			}
		}
		signal?.throwIfAborted();
		for (const candidate of refused) {
			signal?.throwIfAborted();
			const detail = await verify(
				host,
				url,
				candidate,
				candidate.display.via,
			).catch((error: unknown) => {
				if (error instanceof GitHostRateLimit)
					throw new GitFailure("unreachable", error.message);
				return null;
			});
			if (detail?.state === "denied" && detail.fix)
				throw new GitFailure("no-access", detail.fix);
			if (detail?.account)
				throw new GitFailure(
					"no-access",
					"Git could not read this repository as " +
						detail.account +
						". Check Git read access.",
				);
		}
		throw (
			failure ??
			new GitFailure(
				"no-access",
				"Check the repository URL or sign in to " + host + ".",
			)
		);
	}

	private readonly logger = new Logger(GitCredentialService.name);
	private readonly cache = new Map<
		string,
		{ at: number; value: Promise<GitCredentialDisplay> }
	>();
	private readonly urls = new Map<
		string,
		{ at: number; value: Promise<string> }
	>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly credentials: CredentialsService,
		private readonly integrations: IntegrationsService,
	) {}

	/** For display. Cached 60 s per (URL, pick). No writes, never throws; problems come back as `display.problem`. */
	preview(ref: GitRepoRef): Promise<GitCredentialDisplay> {
		if (ref.sourceKind === "folder") return Promise.resolve(FOLDER);
		const key = `${ref.url}\0${ref.pick ?? ""}\0${ref.connectionId ?? ""}`;
		const hit = this.cache.get(key);
		if (hit && clock.now() - hit.at < PREVIEW_TTL_MS) return hit.value;
		const value = this.resolve(ref, "preview")
			.then((r) => r.display)
			.catch((err: unknown) => {
				this.logger.warn(
					`Could not work out the credential for ${repoLabel(ref.url)}: ${err instanceof Error ? err.message : String(err)}`,
				);
				return PUBLIC;
			});
		this.cache.set(key, { at: clock.now(), value });
		return value;
	}

	/** Drop cached previews, after a pick or a saved token changed. */
	invalidate(): void {
		this.cache.clear();
		this.urls.clear();
		this.checks.clear();
	}

	/** For a git call. Writes Connection.lastUsedAt for a token; throws GitCredentialAmbiguousError or a GitFailure for an unusable pinned token. */
	async resolveForUse(
		ref: GitRepoRef,
		signal?: AbortSignal,
	): Promise<GitCredential> {
		return this.credentialFor(await this.resolveUse(ref, signal));
	}

	/** resolveForUse, run `fn`, and when an unpinned token is refused (`FALL_THROUGH_ON`), run `fn` once more with the next credential. */
	async withCredential<T>(
		ref: GitRepoRef,
		fn: (cred: GitCredential) => Promise<T>,
		signal?: AbortSignal,
	): Promise<{ result: T; credential: GitCredentialDisplay }> {
		const r = await this.resolveUse(ref, signal);
		const cred = this.credentialFor(r);
		try {
			return { result: await fn(cred), credential: cred.display };
		} catch (err) {
			if (!(err instanceof GitFailure)) throw err;
			await this.recordFailure(cred, err);
			if (
				(r.tier !== "stored" && r.tier !== "env") ||
				!FALL_THROUGH_ON.includes(err.code)
			)
				throw blamed(r.passedOver, err);
			const host = urlHost(r.effectiveUrl);
			signal?.throwIfAborted();
			const next = await this.after(r.tier, r.effectiveUrl, host, signal);
			signal?.throwIfAborted();
			const { problem: _problem, ...display } = next.display;
			const fallback = this.credentialFor({
				...next,
				display: {
					...display,
					// A passed-over expired token stays the reason the run left the saved token (#950).
					fallbackFrom: cred.display.fallbackFrom ?? {
						source: cred.display.source,
						label: cred.display.label,
						code: err.code,
					},
				},
			});
			this.logger.info(
				`${host ?? repoLabel(ref.url)} answered ${err.code} to ${cred.display.label}; retrying ${repoLabel(ref.url)} with ${fallback.display.label}`,
			);
			try {
				return { result: await fn(fallback), credential: fallback.display };
			} catch (retryErr) {
				if (!(retryErr instanceof GitFailure)) throw retryErr;
				await this.recordFailure(fallback, retryErr);
				// The token's own refusal names what to fix; the retry's error would not (#848).
				throw blamed(r.passedOver, err);
			}
		}
	}

	/** Every git host a token, a repository or an env token names, with what each step holds (#848). */
	async hosts(
		env: NodeJS.ProcessEnv = process.env,
		verifyAccess = false,
	): Promise<GitHostView[]> {
		// Returning from CLI login also changes which account a repository retry can use.
		if (verifyAccess) this.checks.clear();
		const [tokens, rows] = await Promise.all([
			this.tokens(),
			this.prisma.repository.findMany({
				where: { sourceKind: "url" },
				select: { id: true, url: true, metadata: true },
				orderBy: { createdAt: "asc" },
			}),
		]);
		const repos: {
			host: string;
			repositoryId: string;
			url: string;
			pick: string | null;
		}[] = [];
		for (const row of rows) {
			const effective = await this.effectiveUrl(row.url);
			const host = urlHost(effective);
			if (host && /^https:\/\//i.test(effective))
				repos.push({
					host,
					repositoryId: row.id,
					url: row.url,
					pick: pickOf(row.metadata),
				});
		}
		const envHosts = [
			"github.com",
			"gitlab.com",
			"bitbucket.org",
			...[env.GH_HOST, env.GITLAB_HOST].map((h) =>
				h ? normalizeGitHost(h) : null,
			),
		].filter((h): h is string => !!h && !!envTokenFor(h, env));
		const hosts = [
			...new Set([
				...tokens.map((t) => t.host),
				...(verifyAccess
					? CODE_HOSTS.filter((c) => c.facts.cli).map((c) => c.facts.host)
					: []),
				...repos.map((r) => r.host),
				...envHosts,
			]),
		].sort((a, b) => codeHostOrder(a) - codeHostOrder(b) || a.localeCompare(b));
		const now = clock.date();
		return Promise.all(
			hosts.map(async (host): Promise<GitHostView> => {
				const stored = hostTokens(tokens, host);
				const ids = new Set(stored.map((t) => t.connectionId));
				const onHost = repos.filter((r) => r.host === host);
				const ref = ({ repositoryId, url }: (typeof repos)[number]) => ({
					repositoryId,
					url: shownRepoUrl("url", url),
				});
				const unpinnedRepos = onHost
					.filter((r) => !r.pick || !ids.has(r.pick))
					.map(ref);
				const envToken = envTokenFor(host, env);
				const helper = await this.urlConfig(
					"credential.helper",
					`https://${host}/`,
				);
				const order: GitHostView["order"] = [];
				if (onHost.some((r) => r.pick && ids.has(r.pick))) order.push("pin");
				if (stored.length) order.push("stored");
				if (envToken) order.push("env");
				if (helper) order.push("machine");
				return {
					host,
					access:
						verifyAccess && supported("https://" + host + "/")
							? (
									await this.checkAccess(
										{
											sourceKind: "url",
											url: "https://" + host + "/",
											pick: null,
											connectionId: null,
										},
										true,
									)
								).access
							: undefined,
					order,
					stored: stored.map((t) => ({
						connectionId: t.connectionId,
						label: t.label,
						fingerprint: t.fingerprint,
						status:
							t.status === "ACTIVE" && expired(t, now)
								? "TOKEN_EXPIRED"
								: t.status,
						testedAt: t.testedAt?.toISOString() ?? null,
						pinnedRepos: onHost
							.filter((r) => r.pick === t.connectionId)
							.map(ref),
					})),
					env: envToken
						? {
								variable: envToken.variable,
								fingerprint: this.fingerprint(host, envToken.token),
							}
						: null,
					machine: helper ? { helper: helperLabel(helper) } : null,
					ambiguous: stored.length > 1 && unpinnedRepos.length > 0,
					unpinnedRepos,
				};
			}),
		);
	}

	/** Saved tokens whose host matches, for the picker. */
	async candidates(url: string): Promise<Candidate[]> {
		const host = urlHost(await this.effectiveUrl(url));
		if (!host) return [];
		return (await this.tokens())
			.filter((t) => t.host === host)
			.map(candidateOf);
	}

	/** The saved token `connectionId`, when it is a git host token for `url`'s host. */
	async tokenFor(url: string, connectionId: string): Promise<HostToken | null> {
		const host = urlHost(await this.effectiveUrl(url));
		const token = (await this.tokens()).find(
			(t) => t.connectionId === connectionId,
		);
		return token && token.host === host ? token : null;
	}

	private async resolveUse(
		ref: GitRepoRef,
		signal?: AbortSignal,
	): Promise<Resolution> {
		signal?.throwIfAborted();
		if (ref.sourceKind === "folder")
			return { display: FOLDER, effectiveUrl: ref.url, tier: "public" };
		const r = await this.resolve(ref, "use", signal);
		signal?.throwIfAborted();
		if (r.token) {
			await this.markUsed(r.token.connectionId);
			signal?.throwIfAborted();
		}
		return r;
	}

	private credentialFor(r: Resolution): GitCredential {
		if (r.display === FOLDER) return new GitCredential(FOLDER);
		return new GitCredential(r.display, r.token?.token ?? r.env?.token, {
			effectiveUrl: r.effectiveUrl,
			host: r.token?.host ?? r.env?.host,
		});
	}

	private async resolve(
		ref: GitRepoRef,
		mode: "preview" | "use",
		signal?: AbortSignal,
	): Promise<Resolution> {
		let effectiveUrl = await this.effectiveUrl(ref.url);
		if (isSshUrl(effectiveUrl))
			return { display: SSH, effectiveUrl, tier: "machine" };
		signal?.throwIfAborted();
		const tokens = await this.tokens();
		const picked = ref.pick
			? tokens.find((t) => t.connectionId === ref.pick)
			: undefined;
		let host = urlHost(effectiveUrl);
		let https = /^https:\/\//i.test(effectiveUrl);
		// A cached host mismatch is insufficient evidence to clear a pin.
		if (mode === "use" && picked && (!https || picked.host !== host)) {
			effectiveUrl = await this.effectiveUrl(ref.url, true);
			signal?.throwIfAborted();
			if (isSshUrl(effectiveUrl))
				return { display: SSH, effectiveUrl, tier: "machine" };
			host = urlHost(effectiveUrl);
			https = /^https:\/\//i.test(effectiveUrl);
		}
		const legacy =
			mode === "preview" && ref.connectionId
				? await this.legacyLink(ref.connectionId)
				: undefined;
		const withLegacy = (r: Resolution): Resolution =>
			legacy && !r.display.problem
				? { ...r, display: { ...r.display, problem: legacy } }
				: r;

		if (ref.pick) {
			if (picked && https && picked.host === host) {
				if (usable(picked))
					return {
						display: tokenDisplay(picked),
						effectiveUrl,
						tier: "pin",
						token: picked,
					};
				const why = expired(picked)
					? `expired on ${formatDay(picked.tokenExpiresAt as Date)}`
					: `in error: ${shownError(picked.lastErrorMessage, picked) ?? picked.status}`;
				const message = `Pinned token ${picked.label} is ${why}; replace it or set Auto.`;
				if (mode === "use")
					throw new GitFailure(
						expired(picked) ? "token-expired" : "token-rejected",
						message,
						"replace-token",
					);
				return {
					display: {
						...tokenDisplay(picked),
						problem: { code: "pinned-unusable", message },
					},
					effectiveUrl,
					tier: "pin",
				};
			}
			signal?.throwIfAborted();
			const exists = await this.prisma.connection.findUnique({
				where: { id: ref.pick },
				select: { id: true },
			});
			if (exists && mode === "use") await this.clearPick(ref.pick, ref.url);
		}

		const stored = https ? hostTokens(tokens, host) : [];
		if (stored.length > 1) {
			if (mode === "use")
				throw new GitCredentialAmbiguousError(
					host ?? effectiveUrl,
					stored.map(candidateOf),
				);
			return {
				display: {
					source: "none",
					label: "no token chosen",
					via: "none",
					problem: {
						code: "ambiguous",
						message: `${stored.length} saved tokens match ${host}. Pick the one this repository uses.`,
						candidates: stored.map(candidateOf),
					},
				},
				effectiveUrl,
				tier: "stored",
			};
		}
		const [only] = stored;
		// Unpinned, so an expired token is skipped like a refused one; a pin fails closed above (#950).
		if (
			only &&
			(only.status === "TOKEN_EXPIRED" ||
				(only.status === "ACTIVE" && expired(only)))
		) {
			const next = await this.after("stored", effectiveUrl, host, signal);
			const { label, source } = tokenDisplay(only);
			return withLegacy({
				...next,
				passedOver: new GitFailure(
					"token-expired",
					only.tokenExpiresAt
						? `Token "${only.label}" expired on ${formatDay(only.tokenExpiresAt)}. Replace it in Settings → Git hosts.`
						: `Token "${only.label}" has expired. Replace it in Settings → Git hosts.`,
					"replace-token",
				),
				display: {
					...next.display,
					fallbackFrom: { source, label, code: "token-expired" },
				},
			});
		}
		if (only?.status === "ACTIVE") {
			return withLegacy({
				display: tokenDisplay(only),
				effectiveUrl,
				tier: "stored",
				token: only,
			});
		}
		return withLegacy(await this.after("stored", effectiveUrl, host, signal));
	}

	/** The first credential after `tier` in the order: env, the machine's git, public. */
	private async after(
		tier: Tier,
		effectiveUrl: string,
		host: string | null,
		signal?: AbortSignal,
	): Promise<Resolution> {
		const https = /^https:\/\//i.test(effectiveUrl);
		if (tier === "stored" && https && host) {
			const env = envTokenFor(host);
			if (env)
				return {
					display: {
						source: "env",
						label: `env ${env.variable}`,
						via: env.variable,
						envVar: env.variable,
						fingerprint: this.fingerprint(host, env.token),
					},
					effectiveUrl,
					tier: "env",
					env: { ...env, host },
				};
		}
		let probeTimedOut = false;
		if (host) {
			signal?.throwIfAborted();
			const probe = await this.probe(effectiveUrl, host, signal);
			if (probe.kind === "machine")
				return { display: probe.display, effectiveUrl, tier: "machine" };
			if (probe.kind === "timeout") {
				probeTimedOut = true;
				this.logger.warn(
					`The machine's git helper did not answer for ${host} in 5 s`,
				);
			}
		}
		return {
			display: probeTimedOut
				? {
						...PUBLIC,
						problem: {
							code: "probe-timeout",
							message: "Your machine's git helper did not answer in 5 s.",
						},
					}
				: PUBLIC,
			effectiveUrl,
			tier: "public",
		};
	}

	/** The same 8-hex fingerprint a saved token for `host` would show. */
	fingerprint(host: string, token: string): string {
		return this.credentials.getVault().hmacHex(`${host}:${token}`).slice(0, 8);
	}

	/** Spawns git each time; a PR poll asks once per PR, mostly for the same repository. */
	private effectiveUrl(url: string, refresh = false): Promise<string> {
		const hit = this.urls.get(url);
		if (!refresh && hit && clock.now() - hit.at < PREVIEW_TTL_MS)
			return hit.value;
		const value = effectiveGitUrl(url);
		this.urls.set(url, { at: clock.now(), value });
		return value;
	}

	private async probe(
		effectiveUrl: string,
		host: string,
		signal?: AbortSignal,
		transport = effectiveUrl,
	): Promise<ProbeResult> {
		const helper = await this.urlConfig("credential.helper", effectiveUrl);
		if (!helper) return { kind: "none" };
		const useHttpPath =
			(await this.urlConfig("credential.useHttpPath", effectiveUrl)) === "true";
		const u = new URL(effectiveUrl);
		const path = u.pathname.replace(/^\/+/, "");
		const input = `protocol=${u.protocol.replace(/:$/, "")}\nhost=${host}\n${useHttpPath && path ? `path=${path}\n` : ""}\n`;
		let username = "";
		let password = "";
		try {
			await spawnGit(["credential", "fill"], {
				...outsideRepository(
					gitEnv({ source: "machine", coreSshCommand: null }),
				),
				timeoutMs: GIT_PROBE_TIMEOUT_MS,
				...(signal ? { signal } : {}),
				input,
				onStdoutLine: (line) => {
					if (line.startsWith("username=")) username = line.slice(9);
					else if (line.startsWith("password=")) password = line.slice(9);
				},
			});
		} catch (err) {
			signal?.throwIfAborted();
			if (err instanceof GitSpawnError && err.timedOut)
				return { kind: "timeout" };
			return { kind: "none" };
		}
		if (!password) return { kind: "none" };
		const detail = [helperName(helper), username].filter(Boolean).join(", ");
		return {
			kind: "machine",
			credential: new GitCredential(
				{
					source: "machine",
					label: "Git credential helper",
					via: "Git credential helper",
					fingerprint: this.fingerprint(host, password),
				},
				undefined,
				{
					host,
					effectiveUrl: transport,
					machineToken: password,
					useHelper: true,
				},
			),
			display: {
				source: "machine",
				label: detail ? `machine git (${detail})` : "machine git",
				via: helperLabel(helper),
			},
		};
	}

	private async urlConfig(key: string, url: string): Promise<string> {
		try {
			const { stdout } = await gitConfigRead([
				"config",
				"--get-urlmatch",
				key,
				url,
			]);
			return stdout.trim();
		} catch {
			return "";
		}
	}

	private async tokens(): Promise<HostToken[]> {
		const rows = await this.prisma.connection.findMany({
			include: { integration: true },
			orderBy: { createdAt: "asc" },
		});
		return rows
			.map((row) => readHostToken(row, this.credentials))
			.filter((t): t is HostToken => t !== null);
	}

	private async legacyLink(
		connectionId: string,
	): Promise<GitCredentialDisplay["problem"]> {
		const row = await this.prisma.connection.findUnique({
			where: { id: connectionId },
			select: { integration: { select: { templateId: true } } },
		});
		return row && isLegacyTemplateId(row.integration.templateId)
			? {
					code: "legacy-link",
					message:
						"This repository was linked to a removed GitHub App connection. Add a Git host token, or sign your machine's git in.",
				}
			: undefined;
	}

	private async markUsed(connectionId: string): Promise<void> {
		await this.prisma.connection
			.update({
				where: { id: connectionId },
				data: { lastUsedAt: clock.date() },
			})
			.catch(() => undefined);
	}

	private async recordFailure(
		cred: GitCredential,
		failure: GitFailure,
	): Promise<void> {
		const id = cred.display.connectionId;
		if (
			cred.display.source !== "connection" ||
			!id ||
			(failure.code !== "token-rejected" && failure.code !== "token-expired")
		)
			return;
		await this.integrations
			.recordGitFailure(id, failure)
			.catch((e: unknown) =>
				this.logger.warn(
					`Could not record the git failure on connection ${id}: ${e instanceof Error ? e.message : String(e)}`,
				),
			);
	}

	/**
	 * A pick on a connection that is not a git host token for this URL is dropped. The write
	 * only lands on the metadata it read (as `RepositoriesService.swapMetadata`), so a
	 * concurrent script edit is recomputed from, never overwritten.
	 */
	private async clearPick(connectionId: string, url: string): Promise<void> {
		const rows = await this.prisma.repository.findMany({
			where: { url, metadata: { contains: connectionId } },
			select: { id: true, metadata: true },
		});
		for (const row of rows) {
			let metadata = row.metadata;
			for (let attempt = 0; attempt < 5; attempt++) {
				if (pickOf(metadata) !== connectionId) break;
				const meta = JSON.parse(metadata as string) as Record<string, unknown>;
				delete meta.credentialConnectionId;
				const { count } = await this.prisma.repository.updateMany({
					where: { id: row.id, metadata },
					data: { metadata: JSON.stringify(meta) },
				});
				if (count === 1) break;
				const fresh = await this.prisma.repository.findUnique({
					where: { id: row.id },
					select: { metadata: true },
				});
				metadata = fresh?.metadata ?? null;
			}
		}
		this.invalidate();
	}
}
