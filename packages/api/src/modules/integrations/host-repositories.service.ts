// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import type { HostRepositories } from "@prismalens/contracts";
import {
	HostAnswerError,
	HostFieldNeeded,
	type HostGet,
	type HostRepositoryPage,
	listHostRepositories,
	verifyHostToken,
} from "@prismalens/integrations";
import {
	GitCredential,
	normalizeGitHost,
} from "../../core/harness/git-credential.js";
import { GitFailure } from "../../core/harness/git-failure.js";
import { supported } from "./git-access.js";
import {
	GitCredentialAmbiguousError,
	GitCredentialService,
} from "./git-credential.service.js";

const TIMEOUT_MS = 10_000;

/** A failure the host gave back, shown on the dialog as is. */
export class HostListingError extends Error {
	constructor(
		message: string,
		/** The host refused the token itself (401), not only the listing. */
		readonly refused = false,
	) {
		super(message);
	}
}

/** What a token's check found: the first page of what it can see. */
export type HostTokenCheck =
	| { ok: true; page: HostRepositoryPage }
	| { ok: false; refused: boolean; message: string };

/**
 * Add project → From a code host (#1024 E), and a draft token's check on Sources. Both read
 * the same listing, so a token that passes its check lists repositories, and a pick becomes
 * the ordinary git-URL source.
 */
@Injectable()
export class HostRepositoriesService {
	// A field rather than a constructor parameter: Nest would try to inject it. Tests set it.
	fetchImpl: typeof fetch = fetch;

	constructor(private readonly credentials: GitCredentialService) {}

	async list(input: {
		host: string;
		search?: string;
		page?: number;
	}): Promise<HostRepositories> {
		const host = normalizeGitHost(input.host);
		if (!host || host.includes("/"))
			throw new HostListingError(`${input.host} isn't a git host name.`);
		const root = `https://${host}/`;
		const probe = supported(root) ? root : root + "_/_";
		const ref = { sourceKind: "url" as const, url: probe, connectionId: null };
		let cred: GitCredential;
		try {
			cred = await this.credentials.remoteCredential({ ...ref, pick: null });
		} catch (error) {
			if (error instanceof GitFailure && error.code === "unreachable")
				throw new HostListingError(error.message);
			// Two saved tokens for one host: list with the first, as Add project has no repo to pin yet.
			if (!(error instanceof GitCredentialAmbiguousError)) throw error;
			const [first] = await this.credentials.candidates(probe);
			if (!first) throw error;
			cred = await this.credentials.remoteCredential({
				...ref,
				pick: first.connectionId,
			});
		}
		// Workspace and repository access tokens can list repositories without access to /user.
		if (
			host === "bitbucket.org" &&
			!cred.twg &&
			!cred.apiAuthorization("https://api.bitbucket.org/2.0")
		)
			cred = await this.credentials.resolveForUse({ ...ref, pick: null });
		const id = cred.display.connectionId;
		const fields = id
			? (await this.credentials.tokenFor(probe, id))?.fields
			: undefined;
		const signed = { yes: false };
		const page = await listHostRepositories(
			host,
			this.signedGet(host, cred, signed),
			{ search: input.search, page: input.page, fields },
		).catch((error: unknown) => {
			if (error instanceof MissingCredential) return null;
			throw listingError(host, error);
		});
		if (!page || !signed.yes)
			return { credential: "none", repositories: [], hasMore: false };
		return { credential: "resolved", ...page };
	}

	/** A draft token's check, before anything is saved: the first page Add project would list. */
	async check(
		host: string,
		token: string,
		fields: Record<string, string>,
	): Promise<HostTokenCheck> {
		const cred = new GitCredential(
			{ source: "connection", label: "draft token", via: "git-host-token" },
			token,
			{ host },
		);
		try {
			const page = await verifyHostToken(
				host,
				this.signedGet(host, cred, { yes: false }),
				fields,
			);
			return { ok: true, page };
		} catch (error) {
			const e = listingError(host, error);
			return { ok: false, refused: e.refused, message: e.message };
		}
	}

	private signedGet(
		host: string,
		cred: GitCredential,
		signed: { yes: boolean },
	): HostGet {
		return async (url) => {
			const authorization = cred.apiAuthorization(url);
			if (!authorization) throw new MissingCredential();
			signed.yes = true;
			const res = await this.fetchImpl(url, {
				headers: { accept: "application/json", authorization },
				redirect: "error",
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			if (!res.ok)
				throw new HostAnswerError(
					res.status,
					res.status === 401
						? `${host} refused the token (401). Check that it was pasted whole and has not expired or been revoked.`
						: `${host} answered ${res.status} when listing repositories${res.status === 403 ? "; the token may lack the scope to list them" : ""}.`,
				);
			return res.json();
		};
	}
}

function listingError(host: string, error: unknown): HostListingError {
	if (error instanceof HostListingError) return error;
	if (error instanceof HostAnswerError)
		return new HostListingError(error.message, error.status === 401);
	if (error instanceof HostFieldNeeded)
		return new HostListingError(error.message);
	if (error instanceof MissingCredential)
		return new HostListingError(`No token PrismaLens can send to ${host}.`);
	const why = error instanceof Error ? error.message : String(error);
	return new HostListingError(`Could not reach ${host}: ${why}`);
}

class MissingCredential extends Error {}
