// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectPage } from "./ProjectPage";

const folder = {
	id: "r1",
	fullName: "acme/api",
	url: "C:/work/api",
	subPath: null,
	iconUrl: null,
	sourceKind: "folder",
	plain: false,
	services: [],
	syncError: null,
	syncBranch: "main",
	syncHead: null,
};
const h = vi.hoisted(() => ({
	box: null as { runBaseLoading?: boolean } | null,
	repo: null as Record<string, unknown> | null,
}));

vi.mock("@/components/thread/NewThread", () => ({
	NewThread: (props: NonNullable<typeof h.box>) => {
		h.box = props;
		return null;
	},
}));
vi.mock("@/lib/api/hooks/use-repositories-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-repositories-orpc")
	>()),
	useGitAccess: () => ({ isPending: true }),
	useRepository: () => ({
		data: h.repo ?? folder,
		isLoading: false,
		error: null,
		refetch: vi.fn(),
	}),
	useRunBase: () => ({
		data: undefined,
		isPending: true,
		isLoading: true,
		isFetching: true,
		isError: false,
		refetch: vi.fn(),
	}),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadAskState: () => ({
		statusFor: (_id: string, info: unknown) => info,
	}),
	useThreads: () => ({ data: { data: [] }, isLoading: false, error: null }),
}));
vi.mock("@/lib/api/hooks/use-app-settings-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-app-settings-orpc")
	>()),
	useThreadContextSettings: () => ({ data: undefined, isPending: false }),
	useUpdateThreadContextSettings: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/api/hooks/use-project-settings-orpc", () => ({
	useProjectSettings: () => ({
		data: undefined,
		status: "pending",
		fetchStatus: "fetching",
		errorUpdateCount: 0,
		refetch: vi.fn(),
	}),
	useProjectScan: () => ({ data: undefined, isError: false }),
	useProjectMembers: () => ({
		add: { mutate: vi.fn(), isPending: false, error: null },
		remove: { mutate: vi.fn(), isPending: false, error: null },
		update: { mutate: vi.fn(), isPending: false, error: null },
	}),
	useLocateProject: () => ({ mutate: vi.fn(), isPending: false, error: null }),
	useRenameProject: () => ({ mutate: vi.fn(), isPending: false, error: null }),
	useOpenProjectFolder: () => ({
		mutate: vi.fn(),
		isPending: false,
		error: null,
	}),
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ data: undefined }),
}));
vi.mock("@/hooks/use-page-title", () => ({ usePageTitle: vi.fn() }));
vi.mock("@/components/shared/ProjectMark", () => ({ ProjectMark: () => null }));
vi.mock("./RemoveProject", () => ({ RemoveProject: () => null }));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useMutation: () => ({ mutate: vi.fn(), isPending: false }),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
	useNavigate: () => () => {},
	useLocation: () => "",
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.box = null;
	h.repo = null;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("a project page while its run base loads (COMP1)", () => {
	it("tells NewThread the run base is loading for a local git project", async () => {
		await act(async () => root.render(<ProjectPage id="r1" />));
		expect(h.box?.runBaseLoading).toBe(true);
	});

	it("draws the token picker for a project whose credential problem is ambiguous", async () => {
		h.repo = {
			...folder,
			sourceKind: "url",
			url: "https://github.com/acme/api.git",
			credential: {
				source: "machine",
				label: "machine git",
				via: "helper",
				problem: {
					code: "ambiguous",
					message: "Two saved tokens match github.com; pick one.",
					candidates: [
						{ connectionId: "c1", label: "token A", fingerprint: "aaaa1111" },
						{ connectionId: "c2", label: "token B", fingerprint: "bbbb2222" },
					],
				},
			},
		};
		await act(async () => root.render(<ProjectPage id="r1" />));
		expect(
			container.querySelector('[data-testid="project-credential-picker"]')
				?.textContent,
		).toBe("Auto");
		expect(
			container.querySelector('[data-testid="project-credential-problem"]')
				?.textContent,
		).toBe("Two saved tokens match github.com; pick one.");
	});
});
