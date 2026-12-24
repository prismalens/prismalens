// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	effortLevels,
	effortNow,
	effortSlots,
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

describe("the effort places", () => {
	it("are the same six, each with the model's own level or none", () => {
		expect(
			effortSlots(effortLevels(agent, "full")).map((s) => [
				s.short,
				s.level?.id,
			]),
		).toEqual([
			["Low", "low"],
			["Medium", undefined],
			["High", "high"],
			["Extra", undefined],
			["Max", "max"],
			["Ultra", undefined],
		]);
	});
});

describe("the level in force", () => {
	it.each([
		["a level the model has", "max", "max"],
		["the nearest lower place for one it lacks", "xhigh", "high"],
		["the lower place even with a higher one as near", "medium", "low"],
		["its own level with none picked", null, "high"],
	])("is %s", (_case, picked, now) => {
		expect(effortNow(agent, picked, "full")?.id).toBe(now);
	});

	it("is the next one up where nothing lower exists", () => {
		expect(effortNow(agent, "low", "slow")?.id).toBe("high");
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
		).toStrictEqual({ effort: "high", fast: false });
	});

	it("names the stepped level when the standing one is one the model lacks", () => {
		expect(sentChoices(agent, "slow", {}, "max")).toStrictEqual({
			effort: "high",
		});
	});

	it("names a picked speed, and no speed left to the agent", () => {
		expect(sentChoices(agent, "full", { fast: true })).toStrictEqual({
			fast: true,
		});
		expect(sentChoices(agent, "full", { fast: null })).toStrictEqual({});
	});
});
