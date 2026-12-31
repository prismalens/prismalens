// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const transient =
	/didn't answer|Couldn't check the downloads|GitHub couldn't be reached to check for one now/;

export async function checkUpgrade(runCheck, pause) {
	for (let attempt = 1; ; attempt++) {
		try {
			const output = await runCheck();
			if (!transient.test(output)) return output;
			throw new Error(output);
		} catch (error) {
			if (attempt === 3 || !transient.test(error.message)) throw error;
			await pause();
		}
	}
}
