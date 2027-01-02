// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Preview } from "@storybook/react-vite";
import "../src/app.css";

const preview: Preview = {
	globalTypes: {
		theme: {
			description: "The app's theme",
			toolbar: {
				icon: "contrast",
				items: [
					{ value: "light", title: "Light" },
					{ value: "dark", title: "Dark" },
				],
				dynamicTitle: true,
			},
		},
	},
	initialGlobals: { theme: "light" },
	decorators: [
		(Story, { globals }) => {
			// The app marks dark on <html> (app.css `dark` variant); the tokens follow it.
			document.documentElement.classList.toggle(
				"dark",
				globals.theme === "dark",
			);
			return <Story />;
		},
	],
	parameters: { layout: "centered" },
};

export default preview;
