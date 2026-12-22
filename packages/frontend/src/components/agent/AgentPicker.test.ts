// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
	agentCurrentModel,
	agentModelLabel,
	chipModel,
	shortModel,
	defaultModel,
	ModelChip,
	EffortChip,
	effortLevels,
	ModeChip,
	modelName,
	unreadyLine,
	unreadyReason,
} from "./AgentPicker";

vi.mock("@/components/kit/Popover", () => ({
	KitPopover: ({ trigger, children }: { trigger: React.ReactNode; children: React.ReactNode }) =>
		React.createElement(React.Fragment, null, trigger, children),
}));
vi.mock("@/hooks/use-media-query", () => ({ useMediaQuery: () => true }));
vi.mock("@/components/ui/popover", () => ({
	Popover: ({ children }: { children: React.ReactNode }) => children,
	PopoverTrigger: ({ children }: { children: React.ReactNode }) => children,
	PopoverContent: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ label, children }: { label: string; children: React.ReactNode }) =>
		React.createElement("span", { "data-hint": label }, children),
}));
const hooks = vi.hoisted(() => ({
	harnesses: [] as unknown[],
	settings: {} as Record<string, unknown>,
}));
vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () => ({ data: { harnesses: hooks.harnesses }, isLoading: false }),
	useHarnessSettings: () => ({ data: hooks.settings, isLoading: false }),
	useUpdateHarnessSettings: () => ({ mutate: vi.fn() }),
	useCheckHarness: () => ({ mutate: vi.fn(), isPending: false }),
}));

const claude = (over: Partial<HarnessStatus> = {}): HarnessStatus => ({
	id: "claude-code",
	label: "Claude Code",
	binary: "claude",
	installed: true,
	runnable: true,
	tested: null,
	install: "",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "",
	configDir: null,
	providerKeys: [],
	envVars: [],
	models: {
		source: "harness",
		asOf: "",
		entries: [{ id: "claude-sonnet-5-5", name: "Sonnet 5.5", status: null }],
	},
	checked: {
		at: "",
		outcome: "answers-acp",
		detail: "answers ACP",
		version: null,
		companionVersion: null,
		servedModel: "claude-sonnet-5-5",
		effort: null,
		modes: [
			{ id: "default", name: "Manual", description: "Always ask before making changes" },
			{ id: "bypassPermissions", name: "Bypass permissions", description: "Accepts all permissions" },
		],
		efforts: [
			{ id: "default", name: "Default", default: false },
			{ id: "high", name: "High", default: true },
		],
		images: true,
		sandbox: null,
	},
	...over,
});

describe("the box's chips (#673)", () => {
	it("names a real model with none picked, never a bare default (#907)", () => {
		expect(chipModel(claude(), "")).toBe("Sonnet 5.5");
		// Nothing reports a model: the list's first entry, by its name.
		expect(chipModel(claude({ checked: null }), "")).toBe("Sonnet 5.5");
		expect(chipModel(claude({ checked: null, models: { source: "harness", asOf: "", entries: [] } }), "")).toBe(
			"Claude Code",
		);
	});

	it("greys an installed agent whose check did not answer, with its reason", () => {
		const codex = claude({
			id: "codex",
			label: "Codex",
			checked: {
				...(claude().checked as NonNullable<HarnessStatus["checked"]>),
				outcome: "sign-in-needed",
				detail: "sign in needed",
			},
		});
		// The same words a run that fails on sign-in shows (#831 w7-3).
		expect(unreadyReason(codex)).toBe(
			"Codex is not signed in to its model provider. Sign in with its own CLI, then retry.",
		);
		expect(
			unreadyReason({
				...codex,
				loginHint: "`codex login`, or `OPENAI_API_KEY` in env",
			}),
		).toBe(
			"Codex is not signed in to its model provider. Run codex login in a terminal, then retry.",
		);
		expect(
			unreadyReason(
				claude({
					checked: {
						...(claude().checked as NonNullable<HarnessStatus["checked"]>),
						outcome: "no-answer",
						detail: "no answer in 10s",
					},
				}),
			),
		).toBe("Claude Code: no answer in 10s");
		expect(unreadyReason(claude())).toBeNull();
	});

	it("ends the run gate's line with one full stop per sentence (#673 w9-1)", () => {
		const codex = claude({
			id: "codex",
			label: "Codex",
			checked: {
				...(claude().checked as NonNullable<HarnessStatus["checked"]>),
				outcome: "sign-in-needed",
				detail: "sign in needed",
			},
		});
		expect(unreadyLine(codex)).toBe(
			"Codex is not signed in to its model provider. Sign in with its own CLI, then retry. Check it in Settings, Agent.",
		);
		expect(unreadyLine(claude())).toBeNull();
	});

	it("shows the effort and the window in one trigger, and offers the window alone without levels", () => {
		const on = renderToStaticMarkup(
			React.createElement(EffortChip, {
				harness: claude(),
				model: "claude-sonnet-5-5",
				effort: null,
				onEffort: () => {},
				onModel: () => {},
			}),
		);
		expect(on).toContain("High · 200k");
		expect(on.match(/data-testid="effort-option"/g)).toHaveLength(2);
		expect(on.match(/data-testid="window-option"/g)).toHaveLength(2);
		// The agent's pick is a tooltip, by the agent's name; the no-level entry reads "Default" (#1020).
		expect(on).toMatch(/data-hint="Claude Code(&#x27;|')s pick"/);
		expect(on).toMatch(/>Default</);
		expect(effortLevels(claude({ checked: null }))).toEqual([]);
		const off = renderToStaticMarkup(
			React.createElement(EffortChip, {
				harness: claude({ checked: null }),
				model: "gemma4:31b-cloud",
				effort: null,
				onEffort: () => {},
				onModel: () => {},
			}),
		);
		expect(off).toContain('aria-label="Effort: 200k"');
		expect(off).not.toContain('data-locked=""');
		expect(off).not.toContain('data-testid="effort-option"');
		const windows = Array.from(
			off.matchAll(
				/data-testid="window-option"[\s\S]*?<span[^>]*truncate[^>]*>([^<]+)<\/span>/g,
			),
			(m) => m[1],
		);
		expect(windows).toEqual(["200k", "1M"]);
	});

	// $adab5e11c: a mode that is one of the four levels takes the level's name; the agent's name joins the tooltip.
	it("names a level's mode by the level, ticks it, and keeps the description and the agent's name in its tooltip", () => {
		const html = renderToStaticMarkup(
			React.createElement(ModeChip, {
				harness: claude(),
				level: "supervised",
				onPick: () => {},
			}),
		);
		expect(html).toContain('aria-label="Permission: Ask always"');
		expect(html).toContain('data-testid="access-mode-default"');
		expect(html).toContain('data-testid="access-mode-bypassPermissions"');
		expect(html).toMatch(/data-on="true"[^>]*data-testid="access-mode-default"/);
		expect(html).toContain(
			'data-hint="Always ask before making changes. The agent calls it Manual."',
		);
		expect(html).not.toContain("Always ask before making changes<");
		expect(html).not.toContain('data-testid="access-level-supervised"');
	});

	it("ticks a picked mode no level maps to, and falls back to the four levels for an agent with no modes", () => {
		const picked = renderToStaticMarkup(
			React.createElement(ModeChip, {
				harness: claude({
					checked: {
						...(claude().checked as NonNullable<HarnessStatus["checked"]>),
						modes: [
							{ id: "default", name: "Manual" },
							{ id: "plan", name: "Plan" },
						],
					},
				}),
				level: "supervised",
				agentMode: "plan",
				onPick: () => {},
			}),
		);
		expect(picked).toContain('aria-label="Permission: Plan"');
		const levels = renderToStaticMarkup(
			React.createElement(ModeChip, {
				harness: claude({ checked: null }),
				level: "auto-edits",
				onPick: () => {},
			}),
		);
		expect(levels.match(/data-testid="access-level-[a-z-]+"/g)).toEqual([
			'data-testid="access-level-supervised"',
			'data-testid="access-level-auto-edits"',
			'data-testid="access-level-auto"',
			'data-testid="access-level-full-access"',
		]);
		expect(levels).toMatch(/data-on="true"[^>]*data-testid="access-level-auto-edits"/);
	});

	it("locks the permission with the run's reason", () => {
		const html = renderToStaticMarkup(
			React.createElement(ModeChip, {
				harness: claude(),
				level: "supervised",
				onPick: () => {},
				lockedHint: "Kept from the run",
			}),
		);
		expect(html).toContain('data-hint="Kept from the run"');
		expect(html).toContain('data-locked=""');
		expect(html).not.toContain('data-testid="access-mode-default"');
	});

	// The trigger alone: the menu rows beside it carry icons of their own.
	const accessTrigger = (html: string) => {
		const trigger = html.match(
			/<button[^>]*data-testid="access-chip"[^>]*>[\s\S]*?<\/button>/,
		);
		expect(trigger).not.toBeNull();
		return (trigger as RegExpMatchArray)[0];
	};
	const opencode = (agentMode?: string) =>
		renderToStaticMarkup(
			React.createElement(ModeChip, {
				harness: claude({
					id: "opencode",
					label: "OpenCode",
					checked: {
						...(claude().checked as NonNullable<HarnessStatus["checked"]>),
						modes: [
							{ id: "build", name: "Build" },
							{ id: "plan", name: "Plan" },
						],
					},
				}),
				level: "supervised",
				agentMode,
				onPick: () => {},
			}),
		);

	it("shows the lock on the trigger when OpenCode's build runs as Ask always, never the unmapped dot", () => {
		const trigger = accessTrigger(opencode());
		expect(trigger).toContain('aria-label="Permission: Ask always"');
		expect(trigger).toContain("lucide-lock");
		expect(trigger).not.toContain("lucide-circle-dot");
		expect(trigger).not.toContain("lucide-hand");
	});

	it("keeps the plan eye on the trigger where no level maps the mode", () => {
		const trigger = accessTrigger(opencode("plan"));
		expect(trigger).toContain('aria-label="Permission: Plan"');
		expect(trigger).toContain("lucide-eye");
		expect(trigger).not.toContain("lucide-lock");
		expect(trigger).not.toContain("lucide-circle-dot");
	});

	it("shows the lock on the trigger for Ask always in the four-level fallback", () => {
		const trigger = accessTrigger(
			renderToStaticMarkup(
				React.createElement(ModeChip, {
					harness: claude({ checked: null }),
					level: "supervised",
					onPick: () => {},
				}),
			),
		);
		expect(trigger).toContain('aria-label="Permission: Ask always"');
		expect(trigger).toContain("lucide-lock");
		expect(trigger).not.toContain("lucide-hand");
	});

	// The menu rows, not the trigger: a row's left icon and its right-hand caution mark.
	const modeRows = (harness: HarnessStatus, level: "supervised" | "full-access" = "supervised") => {
		const html = renderToStaticMarkup(
			React.createElement(ModeChip, { harness, level, onPick: () => {} }),
		);
		const row = (id: string) => {
			const from = html.indexOf(`data-testid="access-mode-${id}"`);
			expect(from).toBeGreaterThan(-1);
			const next = html.indexOf('data-testid="access-mode-', from + 1);
			return html.slice(from, next < 0 ? undefined : next);
		};
		return row;
	};
	const withModes = (
		modes: { id: string; name: string }[],
		permission: { level: "full-access" } | null = null,
	) =>
		claude({
			localDefault: {
				permission: permission && { ...permission, file: "settings.json", value: "bypassPermissions" },
			},
			checked: { ...(claude().checked as NonNullable<HarnessStatus["checked"]>), modes },
		});
	const claudeModes = [
		{ id: "default", name: "Manual" },
		{ id: "acceptEdits", name: "Accept Edits" },
		{ id: "auto", name: "Auto" },
		{ id: "bypassPermissions", name: "Bypass Permissions" },
		{ id: "yolo", name: "YOLO" },
	];

	it("warns on Full access only: Auto-accept edits and Auto rows carry no orange triangle", () => {
		const row = modeRows(withModes(claudeModes));
		expect(row("default")).not.toContain("lucide-triangle-alert");
		expect(row("acceptEdits")).not.toContain("lucide-triangle-alert");
		expect(row("auto")).not.toContain("lucide-triangle-alert");
		expect(row("acceptEdits")).toContain("lucide-pencil");
		expect(row("auto")).toContain("lucide-shield");
		expect(row("auto")).not.toContain("lucide-shield-off");
		expect(row("bypassPermissions")).toContain("lucide-triangle-alert");
	});

	it.each([
		["no agent default", null],
		["the agent's default", { level: "full-access" as const }],
	])("puts ShieldOff on the left and the triangle on the right of Full access with %s", (_label, permission) => {
		const full = modeRows(withModes(claudeModes, permission), "full-access")("bypassPermissions");
		expect(full).toContain("lucide-shield-off");
		expect(full).toContain("lucide-triangle-alert");
		expect(full.indexOf("lucide-shield-off")).toBeLessThan(full.indexOf("lucide-triangle-alert"));
		expect(full).not.toContain("lucide-circle-dot");
	});

	it("warns on a dangerous agent mode no level maps to (yolo), with ShieldOff on its left", () => {
		const yolo = modeRows(withModes(claudeModes))("yolo");
		expect(yolo).toContain("lucide-shield-off");
		expect(yolo).toContain("lucide-triangle-alert");
		expect(yolo.indexOf("lucide-shield-off")).toBeLessThan(yolo.indexOf("lucide-triangle-alert"));
	});

	// The four-level fallback (an agent that reports no modes): rows carry access-level-<level>.
	const levelRow = (selected: "supervised" | "auto-edits" | "auto" | "full-access", id: string) => {
		const html = renderToStaticMarkup(
			React.createElement(ModeChip, {
				harness: claude({ checked: null }),
				level: selected,
				onPick: () => {},
			}),
		);
		const from = html.indexOf(`data-testid="access-level-${id}"`);
		expect(from).toBeGreaterThan(-1);
		const next = html.indexOf('data-testid="access-level-', from + 1);
		return html.slice(from, next < 0 ? undefined : next);
	};

	it("shows a lock, not a hand, on the Ask always row of the four-level fallback", () => {
		const row = levelRow("auto", "supervised");
		expect(row).toContain("lucide-lock");
		expect(row).not.toContain("lucide-hand");
		expect(row).not.toContain("lucide-triangle-alert");
	});

	it.each(["auto-edits", "auto"] as const)(
		"carries no orange triangle on the %s row of the four-level fallback",
		(id) => {
			expect(levelRow("supervised", id)).not.toContain("lucide-triangle-alert");
		},
	);

	it.each(["supervised", "full-access"] as const)(
		"puts ShieldOff on the left and the triangle on the right of the fallback's Full access row, with %s picked",
		(selected) => {
			const full = levelRow(selected, "full-access");
			expect(full).toContain("lucide-shield-off");
			expect(full).toContain("lucide-triangle-alert");
			expect(full.indexOf("lucide-shield-off")).toBeLessThan(full.indexOf("lucide-triangle-alert"));
		},
	);
});

describe("the model a run uses with none picked, by its real name (#907)", () => {
	const listed = {
		source: "harness" as const,
		asOf: "",
		entries: [
			{ id: "default", name: "Default (recommended)", status: null, description: "Opus 5.5" },
			{ id: "claude-sonnet-5-5", name: "Sonnet 5.5", status: null },
			{ id: "claude-opus-5-5", name: "Opus 5.5", status: null },
		],
	};
	const served = (servedModel: string | null) =>
		claude({ models: listed, checked: { ...(claude().checked as NonNullable<HarnessStatus["checked"]>), servedModel } });

	it("takes the env model, then the model the check reports", () => {
		expect(agentCurrentModel(claude({ envModel: { key: "ANTHROPIC_MODEL", model: "claude-sonnet-5-5" } }))).toEqual({
			id: "claude-sonnet-5-5",
			name: "Sonnet 5.5",
		});
		expect(agentCurrentModel(claude())).toEqual({ id: "claude-sonnet-5-5", name: "Sonnet 5.5" });
		expect(agentCurrentModel(claude({ checked: null }))).toBeNull();
	});

	it("resolves a `default` entry through the model its description names", () => {
		expect(agentCurrentModel(served("default"))).toEqual({ id: "claude-opus-5-5", name: "Opus 5.5" });
		const unlisted = claude({
			models: { ...listed, entries: [{ id: "default", name: "Default (recommended)", status: null, description: "Nova 9" }] },
			checked: { ...(claude().checked as NonNullable<HarnessStatus["checked"]>), servedModel: "default" },
		});
		expect(agentCurrentModel(unlisted)).toEqual({ id: null, name: "Nova 9" });
	});

	it("names no model from a list a config edit made stale, by its default row or its first", () => {
		const stale = { ...listed, state: "stale" as const };
		const onStale = (servedModel: string | null) =>
			claude({ models: stale, checked: { ...(claude().checked as NonNullable<HarnessStatus["checked"]>), servedModel } });
		expect(defaultModel(onStale("default"), null)).toBeNull();
		expect(agentModelLabel(onStale(null), "").model).toBe("its default model");
	});

	it("prefers the starred model, then the agent's, then the list's first; never the word Default", () => {
		expect(defaultModel(served("default"), "claude-sonnet-5-5")?.name).toBe("Sonnet 5.5");
		expect(defaultModel(served("default"), "default")?.name).toBe("Opus 5.5");
		const silent = claude({ models: { ...listed, entries: listed.entries.map(({ description: _, ...e }) => e) } });
		expect(defaultModel({ ...silent, checked: { ...(silent.checked as NonNullable<HarnessStatus["checked"]>), servedModel: "default" } }, null)).toEqual({
			id: "claude-sonnet-5-5",
			name: "Sonnet 5.5",
		});
	});
});

describe("modelName (#673)", () => {
	const opencode = (over: Partial<HarnessStatus> = {}): HarnessStatus =>
		claude({
			id: "opencode",
			label: "OpenCode",
			models: {
				source: "harness",
				asOf: "",
				entries: [
					{
						id: "opencode/muse-spark-1.3-free",
						name: "OpenCode Zen/Muse Spark 1.3 Free",
						status: null,
					},
					{
						id: "anthropic/claude-x",
						name: "Anthropic/Claude X",
						status: null,
					},
				],
			},
			...over,
		});

	it("keeps version points apart and names an ambiguous match by its id (#805)", () => {
		const nova = (names: string[]) =>
			opencode({
				models: {
					source: "harness",
					asOf: "",
					entries: names.map((name, i) => ({
						id: `x/m${i}`,
						name,
						status: null,
					})),
				},
			});
		expect(modelName(nova(["Nova 1.3"]), "Nova 13")).toBe("Nova 13");
		expect(modelName(nova(["Nova 1.3"]), "nova-1-3")).toBe("Nova 1.3");
		expect(modelName(nova(["Nova 1.3", "nova-1.3"]), "Nova 1.3 ")).toBe(
			"Nova 1.3 ",
		);
	});

	it("resolves model names stripped of provider prefix, by id and by lenient match", () => {
		const harness = opencode();
		expect(modelName(harness, "opencode/muse-spark-1.3-free")).toBe(
			"Muse Spark 1.3 Free",
		);
		expect(modelName(harness, "Muse Spark 1.3 (free)")).toBe(
			"Muse Spark 1.3 Free",
		);
		expect(modelName(harness, "unknown-model-id")).toBe("unknown-model-id");
		expect(modelName(harness, null)).toBeNull();
		expect(chipModel(harness, "Muse Spark 1.3 (free)")).toBe(
			"Muse Spark 1.3 Free",
		);
		const nonProvider = opencode({
			models: {
				source: "harness",
				asOf: "",
				entries: [
					{
						id: "opencode/foo",
						name: "Zen/Foo",
						status: null,
					},
				],
			},
		});
		expect(modelName(nonProvider, "opencode/foo")).toBe("Zen/Foo");
	});
});

describe("no Default row, real names and only runnable agents (#902 f10, #907)", () => {
	const withDefault = claude({
		models: {
			source: "harness",
			asOf: "",
			entries: [
				{ id: "default", name: "Default (recommended)", status: null },
				{ id: "claude-sonnet-5-5", name: "Sonnet 5.5", status: null },
			],
		},
	});
	const codex = claude({ id: "codex", label: "Codex", runnable: false });
	const render = (model: string) => {
		hooks.harnesses = [withDefault, codex];
		hooks.settings = { harness: "claude-code", models: model ? { "claude-code": model } : {} };
		return renderToStaticMarkup(
			React.createElement(ModelChip, { harness: withDefault, model, onPick: vi.fn() }),
		);
	};

	it("lists the models by name, with no Default row and not the agent's own entry", () => {
		const html = render("");
		expect(html).not.toContain(">Default<");
		expect(html).not.toContain("Default (recommended)");
		expect(html.match(/data-testid="model-option"/g)).toHaveLength(1);
	});

	it("ticks the model the agent runs when none is picked, or the folded id is stored", () => {
		for (const stored of ["", "default"]) {
			const html = render(stored);
			expect(html).toMatch(/data-on="true"[^>]*data-testid="model-option"[\s\S]*?Sonnet 5\.5/);
		}
		expect(chipModel(withDefault, "default")).toBe("Sonnet 5.5");
	});

	it("stars the agent's model: the one a run uses with none picked", () => {
		const html = render("claude-sonnet-5-5");
		expect(html).toContain('aria-label="Unstar Sonnet 5.5"');
		expect(html).toContain('aria-pressed="true"');
	});

	it("puts only agents that can run on the rail, with Starred first and Add agent last", () => {
		const html = render("");
		const tiles = Array.from(html.matchAll(/data-testid="(rail-[^"]+)"/g), (m) => m[1]);
		expect(tiles).toEqual(["rail-starred", "rail-claude-code", "rail-add-agent"]);
	});

	it("opens on the box's own agent, its models under their provider and search across agents", () => {
		const html = render("claude-sonnet-5-5");
		expect(html).toMatch(/data-testid="rail-claude-code"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-testid="rail-claude-code"/);
		expect(html).toContain('placeholder="Search all models"');
		expect(html).toContain(">Anthropic<");
	});

	it("an off agent and its models are not offered, even when it is the current selection (#1171)", () => {
		const offClaude = claude({
			id: "claude-code",
			label: "Claude Code",
			off: true,
			models: {
				source: "harness",
				asOf: "",
				entries: [{ id: "claude-sonnet-5-5", name: "Sonnet 5.5", status: null }],
			},
		});
		const runnableCodex = claude({
			id: "codex",
			label: "Codex",
			off: false,
			runnable: true,
			checked: {
				at: "",
				outcome: "answers-acp",
				detail: "answers ACP",
				version: null,
				companionVersion: null,
				servedModel: "gpt-4o",
				effort: null,
				modes: null,
				efforts: null,
				images: false,
				sandbox: null,
			},
			models: {
				source: "harness",
				asOf: "",
				entries: [{ id: "gpt-4o", name: "GPT-4o", status: null }],
			},
		});
		hooks.harnesses = [offClaude, runnableCodex];
		hooks.settings = { harness: "claude-code" };
		const html = renderToStaticMarkup(
			React.createElement(ModelChip, {
				harness: offClaude,
				model: "claude-sonnet-5-5",
				onPick: vi.fn(),
			}),
		);
		expect(html).not.toContain('data-testid="rail-claude-code"');
		expect(html).toContain('data-testid="rail-codex"');
		const listHtml = html.slice(html.indexOf('data-testid="agent-picker-list"'));
		expect(listHtml).not.toContain("Sonnet 5.5");
		expect(listHtml).toContain('placeholder="Search all models"');
		expect(listHtml).toContain("GPT-4o");
	});
});

describe("shortModel, the phone footer's model name (#1101 bar 5.7)", () => {
	it("drops a parenthesised suffix and the family word past 14 characters", () => {
		expect(shortModel("DeepSeek V4.1 Flash (free)")).toBe("V4.1 Flash");
	});

	it("keeps a name of 14 characters or fewer whole", () => {
		expect(shortModel("Gemini 2.5 Pro")).toBe("Gemini 2.5 Pro");
	});

	it("keeps a long two-word name whole", () => {
		expect(shortModel("Claude-Fable 5.1")).toBe("Claude-Fable 5.1");
	});

	it("keeps a name that is only a suffix", () => {
		expect(shortModel("(free)")).toBe("(free)");
	});
});

describe("the permission chip holds only levels the agent can", () => {
	const withModes = (id: string, label: string, modes: string[]) =>
		claude({
			id,
			label,
			checked: {
				...(claude().checked as NonNullable<HarnessStatus["checked"]>),
				modes: modes.map((m) => ({ id: m, name: m })),
			},
		});

	it("notes each level a mode-less agent holds only by answering its asks", () => {
		const html = renderToStaticMarkup(
			React.createElement(ModeChip, {
				harness: claude({ id: "grok", label: "Grok", checked: null }),
				level: "auto-edits",
				onPick: () => {},
			}),
		);
		expect(html).toContain(
			'data-hint="Reads and file changes are approved and logged; every other ask waits for you. Applies when this agent asks."',
		);
		const notes = new Set(
			Array.from(html.matchAll(/data-hint="([^"]*Applies when this agent asks\.)"/g), (m) => m[1]),
		);
		expect(notes.size).toBe(4);
	});

	it("shows a stored level the agent lacks as the narrower one it runs, and says so", () => {
		const html = renderToStaticMarkup(
			React.createElement(ModeChip, {
				harness: withModes("claude-code", "Claude Code", ["default", "bypassPermissions"]),
				level: "auto-edits",
				onPick: () => {},
			}),
		);
		expect(html).toContain(
			'aria-label="Permission: Ask always · Claude Code doesn&#x27;t offer Auto-accept edits here"',
		);
		expect(html).toMatch(/data-on="true"[^>]*data-testid="access-mode-default"/);
	});

	it("shows Codex's read-only fallback as the level it runs and says it was lowered", () => {
		const html = renderToStaticMarkup(
			React.createElement(ModeChip, {
				harness: withModes("codex", "Codex", ["read-only", "agent", "agent-full-access"]),
				level: "auto-edits",
				onPick: () => {},
			}),
		);
		expect(html).toContain(
			'aria-label="Permission: Ask always · Codex doesn&#x27;t offer Auto-accept edits here"',
		);
	});

	it("says nothing extra when the stored level runs as itself", () => {
		const html = renderToStaticMarkup(
			React.createElement(ModeChip, {
				harness: withModes("antigravity", "Antigravity", ["default", "accept-edits", "auto", "plan"]),
				level: "auto-edits",
				onPick: () => {},
			}),
		);
		expect(html).toContain('aria-label="Permission: Auto-accept edits"');
	});
});
