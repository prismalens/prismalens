// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const fetchPublic = globalThis.fetch;

export async function installProofFetch(input, init) {
	const url = new URL(input instanceof Request ? input.url : input);
	const token = process.env.PRISMALENS_PROOF_GITHUB_TOKEN;
	if (
		!token ||
		url.origin !== "https://api.github.com" ||
		url.pathname !== "/repos/prismalens/prismalens/releases"
	)
		return fetchPublic(input, init);

	const headers = new Headers(
		init?.headers ?? (input instanceof Request ? input.headers : undefined),
	);
	headers.set("authorization", `Bearer ${token}`);
	// The CLI turns a thrown fetch or an aborted body read into "Couldn't reach GitHub"; say which (#1403).
	init?.signal?.addEventListener("abort", () =>
		console.error(`Live GitHub release list aborted: ${init.signal.reason}`),
	);
	const response = await fetchPublic(input, {
		...init,
		headers,
		redirect: "error",
	}).catch((error) => {
		console.error(
			`Live GitHub release list threw: ${error?.name}: ${error?.message}`,
		);
		throw error;
	});
	if (!response.ok)
		console.error(
			`Live GitHub release list returned HTTP ${response.status} (quota remaining: ${response.headers.get("x-ratelimit-remaining") ?? "unknown"})`,
		);
	return response;
}

if (process.env.PRISMALENS_PROOF_GITHUB_PRELOAD === "1")
	globalThis.fetch = installProofFetch;
