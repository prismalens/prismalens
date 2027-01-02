// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import {
	effortLevels,
	effortNow,
	sentChoices,
	speedLine,
	speedNow,
	speedOption,
} from "./run-choices";

const level = (id: string, name: string, isDefault = false) => ({
	id,
	name,
	default: isDefault,
});
const SPEED = (value: string) => ({
	name: "Speed",
	value,
	choices: [
		{ id: "off", name: "Standard" },
		{ id: "fast", name: "Fast" },
		{ id: "ultrafast", name: "Ultrafast" },
	],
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
			speed: SPEED("off"),
		},
		slow: { efforts: [level("high", "High", true)], speed: null },
		quick: { efforts: [level("high", "High", true)], speed: SPEED("ultrafast") },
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
			modelFacts: { full: { efforts, speed: null } },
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
		expect(sentChoices(h, "unread", {}, { effort: "max", speed: "fast" })).toStrictEqual({});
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

	it("keeps a picked speed while the agent's own status is not in", () => {
		expect(sentChoices(undefined, "unread", { speed: "fast" })).toStrictEqual({
			speed: "fast",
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

describe("the speed", () => {
	it("is the model's option, null without one, and undefined until the model is read", () => {
		expect(speedOption(agent, "full")).toEqual(SPEED("off"));
		expect(speedOption(agent, "slow")).toBeNull();
		expect(speedOption(agent, "unread")).toBeUndefined();
	});

	it("in force is the pick by the agent's name, else the agent's own, and none on a model without it", () => {
		expect([
			speedNow(agent, "fast", "full")?.name,
			speedNow(agent, null, "quick")?.name,
			speedNow(agent, "gone", "quick")?.name,
			speedNow(agent, "fast", "slow"),
		]).toEqual(["Fast", "Ultrafast", "Ultrafast", undefined]);
	});

	it("is named while it isn't the agent's first, and on a model no check has read", () => {
		expect([
			speedLine(agent, "fast", "full"),
			speedLine(agent, null, "full"),
			speedLine(agent, "fast", "slow"),
			speedLine(agent, "fast", "unread"),
			speedLine(agent, "off", "unread"),
			speedLine(agent, null, "unread"),
			speedLine(undefined, "fast", "unread"),
		]).toEqual([
			"Speed: Fast",
			undefined,
			undefined,
			"Speed: Fast",
			undefined,
			undefined,
			"Speed: fast",
		]);
	});
});

describe("what a send names", () => {
	it("is nothing when nothing was picked", () => {
		expect(sentChoices(agent, "full", {})).toStrictEqual({});
		expect(sentChoices(agent, "full", {}, { effort: "high", speed: "fast" })).toStrictEqual({});
	});

	it("is never a level or a speed the model lacks", () => {
		expect(
			sentChoices(agent, "slow", { effort: "max", speed: "fast" }),
		).toStrictEqual({ effort: null, speed: null });
	});

	it("names the model's own default when a standing value is one the model lacks", () => {
		expect(sentChoices(agent, "slow", {}, { effort: "max", speed: "fast" })).toStrictEqual({
			effort: null,
			speed: null,
		});
	});

	it("names a picked speed, and no speed left to the agent", () => {
		expect(sentChoices(agent, "full", { speed: "fast" })).toStrictEqual({
			speed: "fast",
		});
		expect(sentChoices(agent, "full", { speed: null })).toStrictEqual({
			speed: null,
		});
	});
});
