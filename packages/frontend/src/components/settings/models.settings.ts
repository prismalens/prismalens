// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const modelsNewThread = define.setting({
	id: "models.newThread",
	page: "models",
	group: "Defaults",
	order: 1,
	anchor: "harness-run-row",
	label: "Threads you start",
	sentence: "The agent and model a thread you start takes.",
	also: "model default agent next run",
	description:
		"The agent a thread you start runs on. Auto picks the first agent that can run.",
	default: { value: "auto" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "harness" },
	sensitivity: "read",
	env: "PRISMALENS_HARNESS",
	control: { kind: "own" },
	overriddenBy: "thread",
});

export const modelsDelegate = define.setting({
	id: "models.delegate",
	page: "models",
	group: "Defaults",
	order: 2,
	anchor: "models-use-delegate",
	label: "Threads agents start",
	sentence: "Threads an agent starts; an agent may still name its own.",
	also: "model child sub thread",
	description:
		"The agent and model for threads an agent starts. Unset, they use the agent and model of the thread that started them; the agent may still name its own.",
	default: { follows: "same as the thread that started it" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "useDefaults.delegate" },
	sensitivity: "read",
	control: { kind: "own" },
	hostOnly: true,
	overriddenBy: "thread",
});

export const modelsEffort = define.setting({
	id: "models.effort",
	page: "models",
	group: "Defaults",
	order: 4,
	anchor: "harness-effort",
	label: "Effort",
	sentence: "How hard the agent thinks, and its context window.",
	also: "reasoning thinking",
	description:
		"How hard each agent thinks, from the values the agent offers; higher effort costs more tokens and time. Kept per agent; unset uses the agent's own.",
	default: { follows: "agent's own" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "efforts" },
	sensitivity: "read",
	control: { kind: "own" },
	overriddenBy: "thread",
});

export const modelsModel = define.setting({
	id: "models.model",
	page: "models",
	group: "Defaults",
	order: 3,
	label: "Model for each agent",
	sentence: "The model each agent uses for a thread you start.",
	also: "model default",
	description:
		"Kept per agent, in that agent's own id format. Unset uses the agent's own default model.",
	default: { follows: "agent's own" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "models" },
	sensitivity: "read",
	control: { kind: "agents" },
	overriddenBy: "thread",
});

export const modelsFavourites = define.setting({
	id: "models.favourites",
	page: "models",
	group: "Model picker",
	order: 1,
	label: "Favourite models",
	sentence: "Models pinned to the top of the picker.",
	also: "favourite pin star",
	description: "Models pinned to the top of the model picker, across agents.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "favourites" },
	sensitivity: "read",
	control: { kind: "gesture", where: "Star a model in the picker" },
});

export const modelsCustomModels = define.setting({
	id: "models.customModels",
	page: "models",
	group: "Model picker",
	order: 2,
	label: "Models you added",
	sentence: "Model ids you added beside the agent's own list.",
	also: "custom model add",
	description:
		"Model ids you added per agent, shown in the picker beside the agent's own list.",
	default: { follows: "none" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "customModels" },
	sensitivity: "read",
	control: { kind: "agents" },
});

export const modelsHiddenModels = define.setting({
	id: "models.hiddenModels",
	page: "models",
	group: "Model picker",
	order: 3,
	label: "Hidden models",
	sentence: "Models left out of the picker.",
	also: "hide model",
	description:
		"Models left out of the picker per agent; a model the agent adds later still shows.",
	default: { follows: "none" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "hiddenModels" },
	sensitivity: "read",
	control: { kind: "agents" },
});

export const modelsModelOrder = define.setting({
	id: "models.modelOrder",
	page: "models",
	group: "Model picker",
	order: 4,
	label: "Model order",
	sentence: "Your order of an agent's models in the picker.",
	also: "order sort model",
	description:
		"Your order of each agent's models; models you have not placed follow in the agent's order.",
	default: { follows: "agent's own" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "modelOrder" },
	sensitivity: "read",
	control: { kind: "agents" },
});

export const modelsTitlesEnabled = define.setting({
	id: "models.titlesEnabled",
	page: "threads",
	group: "Titles",
	order: 1,
	label: "Name new threads",
	sentence: "A small model names each new thread.",
	also: "title name",
	description:
		"A small model on the thread's own agent writes each new thread's title, at that agent's token cost. Off keeps the first words of your message.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "threadTitles.enabled" },
	sensitivity: "read",
	hostOnly: true,
});

export const modelsTitlesModel = define.setting({
	id: "models.titlesModel",
	page: "threads",
	group: "Titles",
	order: 2,
	label: "Title writer",
	sentence: "The model that names threads on each agent.",
	also: "title model",
	description:
		"The model that writes titles, per agent. Unset is the agent's smallest listed model; an agent with none writes no title.",
	default: { follows: "agent's smallest" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "threadTitles.models" },
	sensitivity: "read",
	control: { kind: "own" },
	hostOnly: true,
	needs: "models.titlesEnabled",
});

export const modelsTitlesMaxLength = define.setting({
	id: "models.titlesMaxLength",
	page: "threads",
	group: "Titles",
	order: 4,
	label: "Title length",
	sentence: "The longest title, in characters.",
	also: "title length",
	description: "The longest generated title in characters, 20 to 80.",
	default: { value: 50 },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "threadTitles.maxLength" },
	sensitivity: "read",
	control: { kind: "number", min: 20, max: 80, unit: "characters" },
	hostOnly: true,
	needs: "models.titlesEnabled",
});

export const modelsTitlesStyle = define.setting({
	id: "models.titlesStyle",
	page: "threads",
	group: "Titles",
	order: 3,
	label: "Title style",
	sentence: "How titles read.",
	also: "title style",
	description:
		"Sentence reads like a sentence; Verb first starts with the action.",
	default: { value: "sentence" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "threadTitles.style" },
	sensitivity: "read",
	options: [
		{ value: "sentence", label: "Names the problem" },
		{ value: "verb-first", label: "Starts with a verb" },
	],
	hostOnly: true,
	needs: "models.titlesEnabled",
});
