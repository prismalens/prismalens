// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as hooks from "@/lib/api/hooks/use-repositories-orpc";
import { waitForUi } from "@/test/wait-for-ui";
import { ProjectList } from "./ProjectList";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => vi.fn(),
	Link: ({ children, to, params, ...props }: Record<string, unknown>) => (
		<a href={String(to)} {...(props as object)}>
			{children as ReactNode}
		</a>
	),
}));
vi.mock("@/components/shared/ProjectMark", () => ({ ProjectMark: () => null }));
vi.mock("./AddProjectFlow", () => ({ AddProjectFlow: () => null }));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const rows = Array.from({ length: 150 }, (_, i) => ({
	id: `p${i}`,
	fullName: `project-${i}`,
	url: `C:/work/project-${i}`,
	subPath: null,
	iconUrl: null,
	syncBranch: null,
	sourceKind: "folder",
	plain: false,
	services: [],
}));
/** Each page the screen asked for, as `limit:offset`. */
let asked: string[] = [];
let failOffset100 = false;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	asked = [];
	failOffset100 = false;
	// GET /repositories as the API answers it: at most 100 rows a call.
	vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
		const url = new URL(
			input instanceof Request ? input.url : String(input),
			window.location.href,
		);
		// What the rows read beside the list: nothing going on, and a device that is not the host.
		if (url.pathname === "/api/threads/projects")
			return Response.json({ projects: [] });
		if (url.pathname === "/api/operator/whoami")
			return Response.json({ via: "local", scopes: [], reason: null });
		if (url.pathname === "/api/sources/host-images")
			return Response.json({ enabled: false });
		if (url.pathname !== "/api/repositories")
			throw new Error(`unexpected call ${url.pathname}`);
		const limit = Number(url.searchParams.get("limit") ?? 20);
		const offset = Number(url.searchParams.get("offset") ?? 0);
		asked.push(`${limit}:${offset}`);
		// Page 2 answers after the first render's act has ended, as on a busy machine.
		if (offset === 100) await new Promise((r) => setTimeout(r, 200));
		if (limit > 100) return new Response("{}", { status: 400 });
		if (offset === 100 && failOffset100)
			return Response.json({ message: "boom" }, { status: 500 });
		return Response.json({
			data: rows.slice(offset, offset + limit),
			total: rows.length,
		});
	});
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});

async function render(node: ReactNode) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	await act(async () =>
		root.render(
			<QueryClientProvider client={client}>{node}</QueryClientProvider>,
		),
	);
}
const rendered = () =>
	container.querySelectorAll('[data-testid="project-row"]').length;

describe("Settings › Projects with more than one page of projects (COMP1)", () => {
	it("renders all 150 rows, asking for offset 100 for the rest", async () => {
		await render(<ProjectList />);
		await waitForUi(() => expect(rendered()).toBe(150));
		expect(asked.map((a) => a.split(":")[1])).toEqual(["0", "100"]);
	});

	it("keeps the 100 rows from page 1 when page 2 fails, shows Retry once, and loads the rest on Retry", async () => {
		failOffset100 = true;
		await render(<ProjectList />);
		await waitForUi(() =>
			expect(
				container.querySelector('[data-testid="state-problem"]')?.textContent,
			).toBe("Couldn't load every project.Retry"),
		);
		expect(rendered()).toBe(100);
		await act(async () => {});
		expect(asked.map((a) => a.split(":")[1])).toEqual(["0", "100"]);

		failOffset100 = false;
		const retry = container.querySelector<HTMLButtonElement>(
			'[data-testid="state-problem"] button',
		);
		if (!retry) throw new Error("Retry button missing");
		await act(async () => retry.click());
		await waitForUi(() => expect(rendered()).toBe(150));
		expect(container.querySelector('[data-testid="state-problem"]')).toBeNull();
		expect(asked.map((a) => a.split(":")[1])).toEqual(["0", "100", "100"]);
	});
});

type All = {
	data?: { data: { id: string }[]; total: number };
	isLoading: boolean;
	isPending: boolean;
	failure: hooks.RepositoriesFailure | null;
	settled: boolean;
};
let got: All | undefined;
function Probe({ useAll }: { useAll: () => All }) {
	got = useAll();
	return null;
}

describe("useAllRepositories (COMP1)", () => {
	it("returns every page's rows in order with the total", async () => {
		const useAll = (hooks as unknown as { useAllRepositories?: () => All })
			.useAllRepositories;
		if (!useAll) throw new Error("useAllRepositories is not exported");
		await render(<Probe useAll={useAll} />);
		await waitForUi(() => expect(got?.data?.data.length).toBe(150));
		expect(got?.data?.data.map((r) => r.id)).toEqual(rows.map((r) => r.id));
		expect(got?.data?.total).toBe(150);
		expect(got?.isLoading).toBe(false);
		expect(got?.failure).toBeNull();
		expect(got?.settled).toBe(true);
	});
});
