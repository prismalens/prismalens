// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The nightly demo's own view of the three test accounts, straight from each host's REST API:
// it checks what the app opened and removes it again. The app under test never runs this code.

/** Every branch the demo pushes starts with this; nothing else on the test accounts does. */
export const BRANCH_PREFIX = "pl-nightly/";

/** A branch left by a run that died this long ago is swept by the next run. */
export const STALE_MS = 3 * 60 * 60_000;

/**
 * `pl-nightly/<epoch seconds>-<agent>-<host>`: the time lets a later run tell a leftover from a live one.
 * @param {number} nowMs @param {string} agent @param {string} host
 */
export const branchName = (nowMs, agent, host) =>
	`${BRANCH_PREFIX}${Math.floor(nowMs / 1000)}-${agent}-${host}`;

/** True for a demo branch older than `STALE_MS`; false for any other name. @param {string} name @param {number} nowMs */
export function isStale(name, nowMs) {
	const m = new RegExp(`^${BRANCH_PREFIX}(\\d{10})-`).exec(name);
	return !!m && nowMs - Number(m[1]) * 1000 > STALE_MS;
}

/**
 * @typedef {{ number: number, url: string, branch: string, state: string }} HostPr
 * @typedef {{
 *   id: "github" | "gitlab" | "bitbucket",
 *   cloneUrl: string,
 *   source: { type: string, url: string, credential: Record<string, string>, fields?: Record<string, string> },
 *   prsFor(branch: string): Promise<HostPr[]>,
 *   branches(): Promise<string[]>,
 *   closePr(pr: HostPr): Promise<void>,
 *   deleteBranch(branch: string): Promise<void>,
 * }} Host
 */

/**
 * @param {string} what
 * @param {Response} res
 */
async function failed(what, res) {
	const text = await res.text().catch(() => "");
	return new Error(`${what} → ${res.status}: ${text.slice(0, 200)}`);
}

/** @param {Record<string, string>} headers */
function client(base, headers) {
	/** @param {string} path @param {{ method?: string, body?: unknown, ok404?: boolean }} [init] */
	return async (path, init = {}) => {
		const res = await fetch(base + path, {
			method: init.method ?? "GET",
			headers: {
				...headers,
				...(init.body === undefined
					? {}
					: { "content-type": "application/json" }),
			},
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
			signal: AbortSignal.timeout(30_000),
		});
		// A branch already gone answers 404, or 422 on GitHub's refs API.
		if (init.ok404 && (res.status === 404 || res.status === 422)) return null;
		if (!res.ok) throw await failed(`${init.method ?? "GET"} ${path}`, res);
		const text = await res.text();
		return text ? JSON.parse(text) : null;
	};
}

/** @param {{ token: string, owner: string, repo?: string }} p @returns {Host} */
export function github({ token, owner, repo = "demo-shop" }) {
	const api = client("https://api.github.com", {
		authorization: `Bearer ${token}`,
		accept: "application/vnd.github+json",
		"user-agent": "prismalens-nightly",
	});
	const r = `/repos/${owner}/${repo}`;
	return {
		id: "github",
		cloneUrl: `https://github.com/${owner}/${repo}.git`,
		source: {
			type: "git-host-token",
			url: "https://github.com",
			credential: { kind: "bearer", token },
		},
		async prsFor(branch) {
			const list = await api(
				`${r}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}`,
			);
			return list.map((/** @type {any} */ p) => ({
				number: p.number,
				url: p.html_url,
				branch,
				state: p.state,
			}));
		},
		async branches() {
			const refs = await api(`${r}/git/matching-refs/heads/${BRANCH_PREFIX}`);
			return refs.map((/** @type {any} */ x) =>
				x.ref.replace("refs/heads/", ""),
			);
		},
		async closePr(pr) {
			await api(`${r}/pulls/${pr.number}`, {
				method: "PATCH",
				body: { state: "closed" },
			});
		},
		async deleteBranch(branch) {
			await api(`${r}/git/refs/heads/${branch}`, {
				method: "DELETE",
				ok404: true,
			});
		},
	};
}

/** @param {{ token: string, group: string, repo?: string }} p @returns {Host} */
export function gitlab({ token, group, repo = "demo-shop" }) {
	const api = client("https://gitlab.com/api/v4", { "private-token": token });
	const r = `/projects/${encodeURIComponent(`${group}/${repo}`)}`;
	return {
		id: "gitlab",
		cloneUrl: `https://gitlab.com/${group}/${repo}.git`,
		source: {
			type: "git-host-token",
			url: "https://gitlab.com",
			credential: { kind: "bearer", token },
		},
		async prsFor(branch) {
			const list = await api(
				`${r}/merge_requests?state=all&source_branch=${encodeURIComponent(branch)}`,
			);
			return list.map((/** @type {any} */ m) => ({
				number: m.iid,
				url: m.web_url,
				branch,
				state: m.state,
			}));
		},
		async branches() {
			/** @type {string[]} */
			const names = [];
			for (let page = 1; ; page++) {
				const list = await api(
					`${r}/repository/branches?per_page=100&page=${page}&search=${encodeURIComponent(`^${BRANCH_PREFIX}`)}`,
				);
				names.push(...list.map((/** @type {any} */ b) => b.name));
				if (list.length < 100) return names;
			}
		},
		async closePr(pr) {
			await api(`${r}/merge_requests/${pr.number}`, {
				method: "PUT",
				body: { state_event: "close" },
			});
		},
		async deleteBranch(branch) {
			await api(`${r}/repository/branches/${encodeURIComponent(branch)}`, {
				method: "DELETE",
				ok404: true,
			});
		},
	};
}

/** @param {{ token: string, email: string, workspace: string, repo?: string }} p @returns {Host} */
export function bitbucket({ token, email, workspace, repo = "demo-shop" }) {
	// The app sends the token as Bearer; the demo's own calls use the documented email:token Basic form.
	const api = client("https://api.bitbucket.org/2.0", {
		authorization: `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`,
		accept: "application/json",
	});
	const r = `/repositories/${workspace}/${repo}`;
	return {
		id: "bitbucket",
		cloneUrl: `https://bitbucket.org/${workspace}/${repo}.git`,
		source: {
			type: "git-host-token",
			url: "https://bitbucket.org",
			credential: { kind: "bearer", token },
			fields: { workspace },
		},
		async prsFor(branch) {
			const q = encodeURIComponent(`source.branch.name="${branch}"`);
			const page = await api(
				`${r}/pullrequests?q=${q}&state=OPEN&state=DECLINED&state=MERGED`,
			);
			return page.values.map((/** @type {any} */ p) => ({
				number: p.id,
				url: p.links.html.href,
				branch,
				state: p.state,
			}));
		},
		async branches() {
			const q = encodeURIComponent(`name ~ "${BRANCH_PREFIX}"`);
			/** @type {string[]} */
			const names = [];
			for (let page = 1; ; page++) {
				const list = await api(
					`${r}/refs/branches?pagelen=100&page=${page}&q=${q}`,
				);
				names.push(...list.values.map((/** @type {any} */ b) => b.name));
				if (!list.next) return names.filter((n) => n.startsWith(BRANCH_PREFIX));
			}
		},
		async closePr(pr) {
			await api(`${r}/pullrequests/${pr.number}/decline`, { method: "POST" });
		},
		async deleteBranch(branch) {
			await api(`${r}/refs/branches/${encodeURIComponent(branch)}`, {
				method: "DELETE",
				ok404: true,
			});
		},
	};
}

/** Closes every open request from `branch` and deletes it; returns what it closed. @param {Host} host @param {string} branch */
export async function removeBranch(host, branch) {
	const prs = await host.prsFor(branch);
	const open = prs.filter((p) => ["open", "opened", "OPEN"].includes(p.state));
	for (const pr of open) await host.closePr(pr);
	await host.deleteBranch(branch);
	return open;
}
