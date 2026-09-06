import path from "path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [react()],
	resolve: {
		alias: {
			obsidian: path.resolve(__dirname, "tests/mocks/obsidian.ts"),
		},
	},
	test: {
		globals: true,
		environment: "happy-dom",
		include: ["tests/unit/**/*.test.{ts,tsx}", "tests/component/**/*.test.{ts,tsx}", "tests/integration/**/*.test.{ts,tsx}"],
		setupFiles: ["tests/setup.ts"],
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts", "src/**/*.tsx"],
			// csvView.tsx is view-lifecycle code that needs a live Obsidian
			// leaf and is covered by the Chromium browser suite instead.
			// main.ts and settings.ts are unit-tested, so they stay in the gate.
			exclude: ["src/csvView.tsx"],
			reporter: ["text", "html", "lcov"],
			thresholds: {
				lines: 95,
				functions: 95,
				branches: 90,
				statements: 95,
			},
		},
	},
});
