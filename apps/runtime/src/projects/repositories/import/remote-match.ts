// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One key per repository address, so a folder's origin matches a URL project (#1239 (c)):
 * host lower-cased, `.git` and a trailing `/` dropped, scp and ssh forms read as https.
 * Only on github.com do owner and repo ignore case (GitHub REST docs: "The name is not case sensitive").
 */
const CASELESS_HOSTS = new Set(["github.com"]);
/** A port is kept unless it is its scheme's own, so two servers on one host never share a key. */
const DEFAULT_PORTS: Record<string, string> = {
	"ssh:": "22",
	"git+ssh:": "22",
	"git:": "9418",
};

export function remoteKey(url: string | null | undefined): string | null {
	if (!url) return null;
	const raw = url.trim();
	let host: string;
	let repoPath: string;
	const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(raw);
	if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
		host = scp[1] as string;
		repoPath = scp[2] as string;
	} else {
		let u: URL;
		try {
			u = new URL(raw);
		} catch {
			return null;
		}
		if (!u.hostname) return null;
		host =
			u.port && u.port !== DEFAULT_PORTS[u.protocol]
				? `${u.hostname}:${u.port}`
				: u.hostname;
		repoPath = u.pathname;
	}
	host = host.toLowerCase();
	let p = repoPath
		.replace(/^\/+/, "")
		.replace(/\/+$/, "")
		.replace(/\.git$/i, "")
		.replace(/\/+$/, "");
	if (!p) return null;
	if (CASELESS_HOSTS.has(host)) p = p.toLowerCase();
	return `https://${host}/${p}`;
}
