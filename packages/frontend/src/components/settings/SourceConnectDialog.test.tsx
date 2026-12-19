// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { CODE_HOSTS, memberOf } from "@prismalens/config/code-hosts";
import type { ProbeReport } from "@prismalens/contracts/schemas";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceConnectDialog } from "./SourceConnectDialog";

const { testMutate, connectMutate, toast } = vi.hoisted(() => ({
	testMutate: vi.fn(),
	connectMutate: vi.fn(),
	toast: vi.fn(),
}));

vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useTestSource: () => ({
		mutate: testMutate,
		reset: vi.fn(),
		isPending: false,
		error: null,
	}),
	useConnectSource: () => ({
		mutate: connectMutate,
		// Settles as the test's connectMutate answers through onSuccess.
		mutateAsync: (draft: unknown) =>
			new Promise((onSuccess) => connectMutate(draft, { onSuccess })),
		reset: vi.fn(),
		isPending: false,
		error: null,
		data: undefined,
	}),
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const domStubs: Record<string, () => unknown> = {
	hasPointerCapture: () => false,
	setPointerCapture: () => undefined,
	releasePointerCapture: () => undefined,
	scrollIntoView: () => undefined,
};
for (const [k, v] of Object.entries(domStubs)) {
	if (!(k in Element.prototype)) Object.assign(Element.prototype, { [k]: v });
}

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	testMutate.mockReset();
	connectMutate.mockReset();
	toast.mockReset();
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const byId = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const input = (id: string) =>
	document.body.querySelector<HTMLInputElement>(`#${id}`);
const type = async (el: HTMLInputElement | null, value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(el, value);
		el?.dispatchEvent(new Event("input", { bubbles: true }));
	});
const click = async (el: HTMLElement | null) => act(async () => el?.click());
const submitForm = async () =>
	act(async () => {
		document.body
			.querySelector("form")
			?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	});

const report = (over: Partial<ProbeReport>): ProbeReport => ({
	type: "git-host-token",
	host: "bitbucket.org",
	ok: true,
	probes: [],
	discovered: {},
	...over,
});

const render = async (
	props: Partial<Parameters<typeof SourceConnectDialog>[0]>,
) =>
	act(async () => {
		root.render(<SourceConnectDialog open onOpenChange={vi.fn()} {...props} />);
	});

describe("SourceConnectDialog kinds", () => {
	it.each(CODE_HOSTS.map((c) => memberOf(c)))(
		"offers %s as a kind of source",
		async (member) => {
			await render({});
			expect(byId(`source-kind-${member}`)).not.toBeNull();
		},
	);

	it("lists the code hosts in registry order after the telemetry kinds", async () => {
		await render({});
		expect(
			Array.from(
				document.body.querySelectorAll('[data-testid^="source-kind-"]'),
			).map((el) => el.getAttribute("data-testid")),
		).toEqual([
			"source-kind-prometheus",
			"source-kind-alertmanager",
			"source-kind-loki",
			"source-kind-github",
			"source-kind-gitlab",
			"source-kind-bitbucket",
		]);
	});

	it("describes GitLab as gitlab.com or your own server, and the others as repositories you pick", async () => {
		await render({});
		const description = (member: string) =>
			byId(`source-kind-${member}`)?.querySelector("small")?.textContent;
		expect(description("gitlab")).toBe(
			"Repositories on gitlab.com or your own server, cloned with your token",
		);
		expect(description("github")).toBe(
			"Repositories you pick, cloned with your token",
		);
		expect(description("bitbucket")).toBe(
			"Repositories you pick, cloned with your token",
		);
	});

	it("moves from the Bitbucket kind to Details with its address filled in", async () => {
		await render({});
		await click(byId("source-kind-bitbucket"));
		await click(
			Array.from(document.body.querySelectorAll("button")).find(
				(b) => b.textContent === "Next",
			) ?? null,
		);
		const url = byId("source-url") as HTMLInputElement;
		expect(url.value).toBe("https://bitbucket.org");
		expect(url.readOnly).toBe(false);
	});
});

describe("SourceConnectDialog address follows the kind", () => {
	const button = (label: string) =>
		Array.from(document.body.querySelectorAll("button")).find(
			(b) => b.textContent === label,
		) ?? null;
	const url = () => (byId("source-url") as HTMLInputElement).value;

	it("fills Bitbucket's address and fields after GitHub was chosen, then Back", async () => {
		await render({});
		await click(byId("source-kind-github"));
		await click(button("Next"));
		expect(url()).toBe("https://github.com");
		expect(input("cred-workspace")).toBeNull();
		await click(button("Back"));
		await click(byId("source-kind-bitbucket"));
		await click(button("Next"));
		expect(url()).toBe("https://bitbucket.org");
		expect(input("cred-workspace")).not.toBeNull();
	});

	const typeUrl = (value: string) =>
		type(byId("source-url") as HTMLInputElement, value);

	it("never sends a Bitbucket token to the self-managed GitLab address typed before Back", async () => {
		await render({});
		await click(byId("source-kind-gitlab"));
		await click(button("Next"));
		await typeUrl("https://gitlab.example.com");
		await click(button("Back"));
		await click(byId("source-kind-bitbucket"));
		await click(button("Next"));
		expect(url()).toBe("https://bitbucket.org");
		expect(input("cred-workspace")).not.toBeNull();
		await type(input("cred-token"), "bb-token-1");
		await submitForm();
		expect(testMutate.mock.calls[0]?.[0]).toMatchObject({
			type: "git-host-token",
			url: "https://bitbucket.org",
			credential: { kind: "bearer", token: "bb-token-1" },
		});
	});

	it("keeps a typed self-managed address when the same kind is picked again", async () => {
		await render({});
		await click(byId("source-kind-gitlab"));
		await click(button("Next"));
		await typeUrl("https://gitlab.example.com");
		await click(button("Back"));
		await click(byId("source-kind-gitlab"));
		await click(button("Next"));
		expect(url()).toBe("https://gitlab.example.com");
	});

	it("leaves the address empty when a typed Prometheus address meets Loki after Back", async () => {
		await render({});
		await click(byId("source-kind-prometheus"));
		await click(button("Next"));
		await typeUrl("http://prom.corp.example:9090");
		await click(button("Back"));
		await click(byId("source-kind-loki"));
		await click(button("Next"));
		expect(url()).toBe("");
		expect(byId("source-url")?.getAttribute("placeholder")).toBe(
			"http://loki.internal:3100",
		);
	});

	const value = (el: HTMLElement | null) =>
		(el as HTMLInputElement | null)?.value;

	it("does not carry a GitLab token, name or error into Bitbucket, and Test sends nothing of it", async () => {
		await render({});
		await click(byId("source-kind-gitlab"));
		await click(button("Next"));
		await submitForm();
		expect(document.body.textContent).toContain("Token is required");
		await type(input("cred-token"), "glpat-old");
		await type(byId("source-name") as HTMLInputElement, "old gitlab");
		await click(button("Back"));
		await click(byId("source-kind-bitbucket"));
		await click(button("Next"));
		expect(value(input("cred-token"))).toBe("");
		expect(value(input("cred-workspace"))).toBe("");
		expect(value(byId("source-name"))).toBe("");
		expect(document.body.textContent).not.toContain("Token is required");
		await submitForm();
		expect(testMutate).not.toHaveBeenCalled();
		expect(JSON.stringify(testMutate.mock.calls)).not.toContain("glpat-old");
	});

	it("keeps a GitLab token and name when GitLab is picked again", async () => {
		await render({});
		await click(byId("source-kind-gitlab"));
		await click(button("Next"));
		await type(input("cred-token"), "glpat-old");
		await type(byId("source-name") as HTMLInputElement, "old gitlab");
		await click(button("Back"));
		await click(byId("source-kind-gitlab"));
		await click(button("Next"));
		expect(value(input("cred-token"))).toBe("glpat-old");
		expect(value(byId("source-name"))).toBe("old gitlab");
	});

	it("gives a telemetry kind back its default credential type and empty fields after Back", async () => {
		await render({});
		await click(byId("source-kind-prometheus"));
		await click(button("Next"));
		const trigger = byId("source-credential-kind") as HTMLElement;
		const bearerLabel = trigger.textContent;
		const mouse = (type: string) =>
			new PointerEvent(type, {
				bubbles: true,
				cancelable: true,
				button: 0,
				ctrlKey: false,
				pointerType: "mouse",
			});
		await act(async () => trigger.dispatchEvent(mouse("pointerdown")));
		const basic = Array.from(
			document.body.querySelectorAll<HTMLElement>('[role="option"]'),
		).find((o) => o.textContent === "Username and password");
		await act(async () => {
			basic?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Enter",
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		expect(input("cred-username")).not.toBeNull();
		await type(input("cred-username"), "admin");
		await type(input("cred-password"), "hunter2");
		await type(byId("source-name") as HTMLInputElement, "prom prod");
		await click(button("Back"));
		await click(byId("source-kind-loki"));
		await click(button("Next"));
		expect(byId("source-credential-kind")?.textContent).toBe(bearerLabel);
		expect(input("cred-username")).toBeNull();
		expect(input("cred-password")).toBeNull();
		expect(value(input("cred-token"))).toBe("");
		expect(value(byId("source-name"))).toBe("");
	});

	it("clears a filled git address when the kind goes back to Prometheus", async () => {
		await render({});
		await click(byId("source-kind-github"));
		await click(button("Next"));
		expect(url()).toBe("https://github.com");
		await click(button("Back"));
		await click(byId("source-kind-prometheus"));
		await click(button("Next"));
		expect(url()).toBe("");
		expect(byId("source-url")?.getAttribute("placeholder")).toBe(
			"http://prometheus.internal:9090",
		);
	});
});

describe("SourceConnectDialog git Details", () => {
	it("opens on Details for forHost with its address read-only, the token first and Name last", async () => {
		await render({ forHost: "bitbucket.org" });
		const url = byId("source-url") as HTMLInputElement;
		expect(url.value).toBe("https://bitbucket.org");
		expect(url.readOnly).toBe(true);
		expect(
			Array.from(
				document.body.querySelectorAll(
					'[data-testid="source-token-page"], #cred-token, #cred-workspace, [data-testid="source-url"], [data-testid="source-name"]',
				),
			).map((el) => el.getAttribute("data-testid") ?? el.id),
		).toEqual([
			"source-token-page",
			"cred-token",
			"cred-workspace",
			"source-url",
			"source-name",
		]);
		expect(byId("source-token-page")?.getAttribute("href")).toBe(
			"https://id.atlassian.com/manage-profile/security/api-tokens",
		);
		expect(byId("source-test")?.textContent).toBe("Test token");
	});

	it("shows a Workspace field for Bitbucket only", async () => {
		await render({ forHost: "github.com" });
		expect(input("cred-token")).not.toBeNull();
		expect(input("cred-workspace")).toBeNull();
	});

	it("tests the token with the workspace beside it, never inside the credential, when Enter submits the form", async () => {
		await render({ forHost: "bitbucket.org" });
		await type(input("cred-token"), "bb-token-1");
		await type(input("cred-workspace"), "acme-team");
		await submitForm();
		expect(testMutate).toHaveBeenCalledTimes(1);
		expect(testMutate.mock.calls[0]?.[0]).toEqual({
			type: "git-host-token",
			url: "https://bitbucket.org",
			credential: { kind: "bearer", token: "bb-token-1" },
			fields: { workspace: "acme-team" },
		});
	});

	it("sends a GitHub token with no fields", async () => {
		await render({ forHost: "github.com" });
		await type(input("cred-token"), "ghp_abcdef");
		await type(byId("source-name") as HTMLInputElement, "work");
		await submitForm();
		expect(testMutate.mock.calls[0]?.[0]).toEqual({
			type: "git-host-token",
			url: "https://github.com",
			credential: { kind: "bearer", token: "ghp_abcdef" },
			fields: {},
			label: "work",
		});
	});

	it("runs no test while the token is empty", async () => {
		await render({ forHost: "github.com" });
		await submitForm();
		expect(testMutate).not.toHaveBeenCalled();
	});
});

describe("SourceConnectDialog test result", () => {
	const testWith = async (r: ProbeReport) => {
		testMutate.mockImplementation((_draft, opts) => opts.onSuccess(r));
		await render({ forHost: "bitbucket.org" });
		await type(input("cred-token"), "bb-token-1");
		await submitForm();
	};

	it("reads Token works when the listing passes", async () => {
		await testWith(report({ ok: true, discovered: { repositories: 3 } }));
		expect(byId("source-test-word")?.textContent).toBe("Token works");
	});

	it("reads No repositories, and still lets the token be saved, when it lists none", async () => {
		await testWith(report({ ok: true, discovered: { repositories: 0 } }));
		expect(byId("source-test-word")?.textContent).toBe("No repositories");
		expect(byId("source-save")?.hasAttribute("disabled")).toBe(false);
	});

	it("offers Save anyway, and no plain Save, after a failed check", async () => {
		await testWith(report({ ok: false }));
		expect(byId("source-test-word")?.textContent).toBe("Failed");
		expect(byId("source-save-untested")?.textContent).toBe("Save anyway");
		expect(byId("source-save")?.hasAttribute("disabled")).toBe(true);
	});

	it("saves the checked token and hands the connection to onSaved before closing", async () => {
		const onSaved = vi.fn();
		const onOpenChange = vi.fn();
		connectMutate.mockImplementation((_draft, opts) =>
			opts.onSuccess({ connectionId: "conn-new", report: report({}) }),
		);
		testMutate.mockImplementation((_draft, opts) =>
			opts.onSuccess(report({ ok: true, discovered: { repositories: 1 } })),
		);
		await render({ forHost: "bitbucket.org", onSaved, onOpenChange });
		await type(input("cred-token"), "bb-token-1");
		await submitForm();
		await click(byId("source-save"));
		expect(connectMutate.mock.calls[0]?.[0]).toEqual({
			type: "git-host-token",
			url: "https://bitbucket.org",
			credential: { kind: "bearer", token: "bb-token-1" },
			fields: {},
		});
		expect(onSaved).toHaveBeenCalledExactlyOnceWith("conn-new");
		expect(toast).toHaveBeenCalledWith({ title: "Added bitbucket.org" });
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});
});

describe("SourceConnectDialog replacing a token", () => {
	const replacing = {
		connectionId: "conn-old",
		host: "bitbucket.org",
		label: "work token",
	};

	it("titles the dialog with the token, opens on Details and keeps the address read-only", async () => {
		await render({ replacing });
		expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toBe(
			'Replace the "work token" token',
		);
		const url = byId("source-url") as HTMLInputElement;
		expect(url.value).toBe("https://bitbucket.org");
		expect(url.readOnly).toBe(true);
		expect((byId("source-name") as HTMLInputElement).value).toBe("work token");
	});

	it("checks the new token with the old connection named as replaced, saves it as Save token and toasts", async () => {
		const onSaved = vi.fn();
		testMutate.mockImplementation((_draft, opts) =>
			opts.onSuccess(report({ ok: true, discovered: { repositories: 2 } })),
		);
		connectMutate.mockImplementation((_draft, opts) =>
			opts.onSuccess({ connectionId: "conn-old", report: report({}) }),
		);
		await render({ replacing, onSaved });
		await type(input("cred-token"), "bb-token-2");
		await type(input("cred-workspace"), "acme-team");
		await submitForm();
		expect(testMutate.mock.calls[0]?.[0]).toEqual({
			type: "git-host-token",
			url: "https://bitbucket.org",
			credential: { kind: "bearer", token: "bb-token-2" },
			fields: { workspace: "acme-team" },
			replaces: "conn-old",
			label: "work token",
		});
		expect(byId("source-save")?.textContent).toBe("Save token");
		await click(byId("source-save"));
		expect(connectMutate.mock.calls[0]?.[0]).toMatchObject({
			replaces: "conn-old",
		});
		expect(onSaved).toHaveBeenCalledExactlyOnceWith("conn-old");
		expect(toast).toHaveBeenCalledWith({
			title: 'Replaced the "work token" token',
		});
	});
});
