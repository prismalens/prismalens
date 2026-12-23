// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Repository } from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { CredentialPicker } from "./CredentialPicker";

// Radix Select opens on a pointer event and reads pointer capture.
const domStubs: Record<string, () => unknown> = {
	hasPointerCapture: () => false,
	setPointerCapture: () => undefined,
	releasePointerCapture: () => undefined,
	scrollIntoView: () => undefined,
};
for (const [k, v] of Object.entries(domStubs)) {
	if (!(k in Element.prototype)) Object.assign(Element.prototype, { [k]: v });
}

/** Each poll flushes inside act, so a query that settles meanwhile is not an update outside it. */
const settle = (check: () => void) =>
	vi.waitFor(async () => {
		await act(async () => {});
		check();
	});

const REPO_ID = "6f1c1b0e-0b0a-4c55-9d52-0d3a0a1a0001";
const TOKEN_A = "6f1c1b0e-0b0a-4c55-9d52-0d3a0a1a00a1";
const TOKEN_B = "6f1c1b0e-0b0a-4c55-9d52-0d3a0a1a00b2";
const MESSAGE = "Two saved tokens match github.com; pick one.";

const base = {
	id: REPO_ID,
	connectionId: null,
	sourceKind: "url",
	fullName: "acme/api",
	url: "https://github.com/acme/api.git",
	subPath: null,
	plain: false,
	description: null,
	language: null,
	defaultBranch: "main",
	isPrivate: true,
	metadata: null,
	syncBranch: null,
	syncHead: null,
	syncError: null,
	syncedAt: null,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
} as const;

const ambiguous: Repository = {
	...base,
	credential: {
		source: "machine",
		label: "machine git",
		via: "helper",
		problem: {
			code: "ambiguous",
			message: MESSAGE,
			candidates: [
				{ connectionId: TOKEN_A, label: "token A", fingerprint: "aaaa1111" },
				{ connectionId: TOKEN_B, label: "token B", fingerprint: "bbbb2222" },
			],
		},
	},
};

const pinned: Repository = {
	...base,
	metadata: { credentialConnectionId: TOKEN_B },
	credential: {
		source: "connection",
		label: "token B",
		via: "pin",
		connectionId: TOKEN_B,
		fingerprint: "bbbb2222",
	},
};

const picker = () =>
	document.body.querySelector<HTMLElement>(
		'[data-testid="project-credential-picker"]',
	);
const problem = () =>
	document.body.querySelector<HTMLElement>(
		'[data-testid="project-credential-problem"]',
	);
const options = () =>
	Array.from(document.body.querySelectorAll('[role="option"]'), (o) =>
		o.textContent?.trim(),
	);

async function open() {
	await act(async () => {
		picker()?.dispatchEvent(
			new PointerEvent("pointerdown", {
				bubbles: true,
				button: 0,
				pointerType: "mouse",
			}),
		);
	});
}

async function choose(text: string) {
	const option = Array.from(
		document.body.querySelectorAll<HTMLElement>('[role="option"]'),
	).find((o) => o.textContent?.trim() === text);
	await act(async () => {
		option?.dispatchEvent(
			new PointerEvent("pointerup", {
				bubbles: true,
				button: 0,
				pointerType: "mouse",
			}),
		);
		option?.click();
	});
}

describe("CredentialPicker (#673)", () => {
	it("shows the ambiguity message and an Auto select offering Auto plus each candidate with its fingerprint", async () => {
		await renderWithApp(<CredentialPicker repo={ambiguous} />, { api: {} });
		expect(problem()?.textContent).toBe(MESSAGE);
		expect(picker()?.textContent).toBe("Auto");
		await open();
		expect(options()).toEqual([
			"Auto",
			"token A, fp aaaa1111",
			"token B, fp bbbb2222",
		]);
	});

	it("labels the picker with the visible text Git token, before the Auto select", async () => {
		const app = await renderWithApp(<CredentialPicker repo={ambiguous} />, {
			api: {},
		});
		expect(app.container.textContent).toBe(`${MESSAGE}Git tokenAuto`);
	});

	it("sends the repository id and the picked candidate's connectionId", async () => {
		const sent: unknown[] = [];
		const app = await renderWithApp(<CredentialPicker repo={ambiguous} />, {
			api: {
				"repositories.setCredential": ({ params, body }) => {
					sent.push({ params, body });
					return ambiguous;
				},
			},
		});
		await open();
		await choose("token B, fp bbbb2222");
		await settle(() => expect(app.calls).toHaveLength(1));
		expect(app.calls).toEqual(["repositories.setCredential"]);
		expect(sent).toEqual([
			{ params: { id: REPO_ID }, body: { connectionId: TOKEN_B } },
		]);
	});

	it("shows the pinned token with its fingerprint and no problem text, and sends connectionId null when Auto is picked", async () => {
		const sent: unknown[] = [];
		await renderWithApp(<CredentialPicker repo={pinned} />, {
			api: {
				"repositories.setCredential": ({ params, body }) => {
					sent.push({ params, body });
					return pinned;
				},
			},
		});
		expect(problem()).toBeNull();
		expect(picker()?.textContent).toBe("B, fp bbbb2222");
		await open();
		await choose("Auto");
		await settle(() => expect(sent).toHaveLength(1));
		expect(sent).toEqual([
			{ params: { id: REPO_ID }, body: { connectionId: null } },
		]);
	});

	it("draws nothing for a url project with no ambiguity and no pin", async () => {
		const app = await renderWithApp(
			<CredentialPicker
				repo={{
					...base,
					credential: { source: "machine", label: "machine git", via: "x" },
				}}
			/>,
			{ api: {} },
		);
		expect(app.container.innerHTML).toBe("");
	});

	it("draws nothing for a project that is not a url, even with a pin", async () => {
		const app = await renderWithApp(
			<CredentialPicker repo={{ ...pinned, sourceKind: "folder" }} />,
			{ api: {} },
		);
		expect(app.container.innerHTML).toBe("");
	});

	it("shows the server's message when the write fails", async () => {
		await renderWithApp(<CredentialPicker repo={ambiguous} />, {
			api: {
				"repositories.setCredential": () => {
					throw new Error("token no longer exists");
				},
			},
		});
		await open();
		await choose("token A, fp aaaa1111");
		await settle(() =>
			expect(document.body.querySelector('[role="alert"]')).not.toBeNull(),
		);
		expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(
			"token no longer exists",
		);
	});
});
