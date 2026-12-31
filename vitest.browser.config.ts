import path from "path";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [react()],
	resolve: {
		alias: {
			"react-dom/test-utils": "preact/test-utils",
			"react-dom/client": "preact/compat/client",
			"react-dom": "preact/compat",
			"react/jsx-runtime": "preact/jsx-runtime",
			"react/jsx-dev-runtime": "preact/jsx-dev-runtime",
			react: "preact/compat",
			obsidian: path.resolve(import.meta.dirname, "tests/mocks/obsidian.ts"),
		},
	},
	test: {
		globals: true,
		browser: {
			enabled: true,
			provider: playwright(),
			headless: true,
			instances: [{ browser: "chromium" }],
		},
		include: ["tests/browser/**/*.test.{ts,tsx}"],
		setupFiles: ["tests/setup.ts"],
	},
});
