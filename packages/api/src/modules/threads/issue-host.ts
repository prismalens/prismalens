// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One issue's address and state on GitHub or GitLab, through the pull request reads' own request function. */
import type { IssueLink, IssueLinkReason } from "@prismalens/contracts";
import { IssueLinkReasonSchema } from "@prismalens/contracts";
import type { AuthenticatedRequestFn } from "@prismalens/integrations";
import { parseWorkItemUrl } from "../references/work-items.provider.js";
import { cachedGet, obj, str } from "./code-hosts/common.js";
import type { EtagCache } from "./pr-hosts.js";
import { workHostOf } from "./work-items.js";

export interface IssueUrl {
	/** Rebuilt from its parts, so one issue has one stored URL. */
	url: string;
	host: string;
	kind: IssueLink["host"];
	repo: string;
	number: number;
}

/** An issue's address as written; nothing about it is trusted yet. Null for anything else. */
export function parseIssueUrl(raw: string): IssueUrl | null {
	let u: URL;
	try {
		u = new URL(raw.trim());
	} catch {
		return null;
	}
	const at = parseWorkItemUrl(u);
	const kind = at && workHostOf(at.host);
	if (at?.kind !== "issue" || (kind !== "github" && kind !== "gitlab"))
		return null;
	const repo = at.repo.toLowerCase();
	return {
		url: `https://${at.host}/${repo}/${kind === "gitlab" ? "-/" : ""}issues/${at.number}`,
		host: at.host,
		kind,
		repo,
		number: at.number,
	};
}

export interface IssueRead {
	title: string;
	state: "open" | "closed";
	reason: IssueLinkReason | null;
	/** GitHub answers a pull request's number here too. */
	pull: boolean;
}

/** Throws `HostReadError` with the host's status when it gives no issue. */
export function readIssue(
	req: AuthenticatedRequestFn,
	at: Pick<IssueUrl, "kind" | "repo" | "number">,
	cache: EtagCache,
): Promise<IssueRead> {
	const path =
		at.kind === "github"
			? `repos/${at.repo}/issues/${at.number}`
			: `projects/${encodeURIComponent(at.repo)}/issues/${at.number}`;
	return cachedGet(req, path, cache, (body) => {
		const o = obj(body);
		const state = o.state === "closed" ? "closed" : "open";
		return {
			title: (str(o.title) ?? "").slice(0, 300),
			state,
			reason:
				state === "closed"
					? (IssueLinkReasonSchema.safeParse(o.state_reason).data ?? null)
					: null,
			pull: !!o.pull_request,
		};
	});
}
