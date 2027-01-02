// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import {
	effortLevels,
	effortNow,
	fastNow,
	offersFast,
	sentChoices,
} from "./run-choices";

const level = (id: string, name: string, isDefault = false) => ({
	id,
	name,
	default: isDefault,
});
const agent = {
	id: "claude-code",
	label: "Claude Code",
	checked: { servedModel: "full", efforts: [] },
	modelFacts: {
		full: {
			efforts: [
				level("low", "Low"),
				level("high", "High", true),
				level("max", "Max"),
			],
			fast: false,
		},
		slow: { efforts: [level("high", "High", true)], fast: null },
		quick: { efforts: [level("high", "High", true)], fast: true },
	},
} as unknown as HarnessStatus;

describe("the effort levels", () => {
	it("are the agent's own, in its order and by its names", () => {
		const efforts = [
			level("default", "Recommended", true),
			level("minimal", "Minimal"),
			level("xhigh", "Xhigh"),
			level("ultra", "Ultra"),
		];
		const h = {
			...agent,
			modelFacts: { full: { efforts, fast: null } },
		} as unknown as HarnessStatus;
		expect(effortLevels(h, "full")).toEqual(efforts);
	});
});

describe("a model no check has read", () => {
	const h = {
		...agent,
		checked: {
			servedModel: "full",
			efforts: [level("low", "Low"), level("high", "High")],
		},
	} as unknown as HarnessStatus;

	it("keeps the thread's effort, and a send names none for it", () => {
		expect(effortNow(h, "max", "unread")).toEqual(level("max", "max"));
		expect(sentChoices(h, "unread", {}, "max")).toStrictEqual({});
		expect(sentChoices(h, "unread", { effort: "max" })).toStrictEqual({
			effort: "max",
		});
	});

	it("keeps an effort while the agent's last check failed, and drops one a check that answered doesn't list", () => {
		const after = (outcome: string, efforts: unknown) =>
			sentChoices(
				{ ...agent, checked: { outcome, servedModel: null, efforts } } as never,
				null,
				{ effort: "high" },
			);
		expect(after("failed-to-start", null)).toStrictEqual({ effort: "high" });
		expect(after("answers-acp", [level("low", "Low", true)])).toStrictEqual({
			effort: null,
		});
	});

	it("keeps a picked Fast while the agent's own status is not in", () => {
		expect(sentChoices(undefined, "unread", { fast: true })).toStrictEqual({
			fast: true,
		});
	});
});

describe("the level in force", () => {
	it.each([
		["a level the model has", "max", "max"],
		["its own default for one it lacks", "medium", "high"],
		["its own level with none picked", null, "high"],
	])("is %s", (_case, picked, now) => {
		expect(effortNow(agent, picked, "full")?.id).toBe(now);
	});
});

describe("Fast", () => {
	it("is offered, not offered, or unknown until the model is read", () => {
		expect([
			offersFast(agent, "full"),
			offersFast(agent, "slow"),
			offersFast(agent, "unread"),
		]).toEqual([true, false, null]);
	});

	it("follows the pick, else the agent, and never runs on a model without it", () => {
		expect([
			fastNow(agent, true, "full"),
			fastNow(agent, null, "quick"),
			fastNow(agent, false, "quick"),
			fastNow(agent, true, "slow"),
		]).toEqual([true, true, false, false]);
	});
});

describe("what a send names", () => {
	it("is nothing when nothing was picked", () => {
		expect(sentChoices(agent, "full", {})).toStrictEqual({});
		expect(sentChoices(agent, "full", {}, "high")).toStrictEqual({});
	});

	it("is never a level or a Fast the model lacks", () => {
		expect(
			sentChoices(agent, "slow", { effort: "max", fast: true }),
		).toStrictEqual({ effort: null, fast: false });
	});

	it("names the model's own default when the standing level is one the model lacks", () => {
		expect(sentChoices(agent, "slow", {}, "max")).toStrictEqual({
			effort: null,
		});
	});

	it("names a picked speed, and no speed left to the agent", () => {
		expect(sentChoices(agent, "full", { fast: true })).toStrictEqual({
			fast: true,
		});
		expect(sentChoices(agent, "full", { fast: null })).toStrictEqual({});
	});
});
