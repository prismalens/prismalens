// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export interface DeployRecord {
	service: { id: string; name: string };
	version: string;
	environment: string;
	status: "succeeded" | "failed" | "started";
	source: string;
	actor?: string | null;
	url?: string | null;
	sha?: string | null;
	repo?: string | null;
	at: Date;
}

const VERB = {
	succeeded: "Deployed",
	failed: "Deploy failed:",
	started: "Deploy started:",
} as const;

export function deployRow(d: DeployRecord) {
	return {
		dedupeKey: `deploy:${d.service.name}:${d.environment}:${d.version}:${d.status}`,
		type: "deployment",
		source: d.source,
		timestamp: d.at,
		serviceId: d.service.id,
		description: `${VERB[d.status]} ${d.service.name} ${d.version} to ${d.environment}`,
		metadata: JSON.stringify({
			version: d.version,
			environment: d.environment,
			status: d.status,
			source: d.source,
			actor: d.actor ?? null,
			url: d.url ?? null,
			sha: d.sha ?? null,
			repo: d.repo ?? null,
		}),
	};
}
