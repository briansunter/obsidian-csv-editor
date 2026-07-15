import { builtinModules } from "node:module";
import type { Linter } from "eslint";
import tseslint from "typescript-eslint";
import obsidianmd from "eslint-plugin-obsidianmd";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import { globalIgnores } from "eslint/config";

// Node built-ins that must not be imported from src/. Per ADR 0005 the plugin
// runs in a sandboxed browser context on Obsidian mobile; a node:* / electron
// import breaks the build only at bundle time. This surfaces it at lint time.
// Internal "_"-prefixed modules are skipped (they are not user-importable).
const nodeBuiltinImportPaths = builtinModules
	.filter((m) => !m.startsWith("_"))
	.flatMap((m) => [
		{
			name: m,
			message:
				"Node built-ins are not available on Obsidian mobile (ADR 0005).",
		},
		{
			name: `node:${m}`,
			message:
				"Node built-ins are not available on Obsidian mobile (ADR 0005).",
		},
	]);
nodeBuiltinImportPaths.push({
	name: "electron",
	message:
		"Electron is desktop-only; this plugin must run on mobile (ADR 0005).",
});

// eslint-plugin-obsidianmd ships `configs.recommended` as an iterable of flat
// config objects, but its type also admits a single-config / undefined form.
// Normalise to a (Config | Config[])[] so the spread below is type-safe while
// staying runtime-identical (the recommended config is always iterable today).
const obsidianRecommended = (obsidianmd.configs?.recommended ?? []) as (
	| Linter.Config
	| Linter.Config[]
)[];

export default tseslint.config(
	// Ignore generated/vendored directories and files globally
	globalIgnores([
		"node_modules/",
		"dist/",
		"coverage/",
		".vitest-attachments/",
		"tests/browser/__screenshots__/",
		"main.js",
		"esbuild.config.mjs",
		"version-bump.mjs",
		"versions.json",
		"eslint.config.js",
	]),
	// Base language options for all linted files
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
			parserOptions: {
				projectService: {
					// src/ tsconfig is the default; tests/ has its own tsconfig.json
					allowDefaultProject: [
						"vitest.config.ts",
						"vitest.browser.config.ts",
					],
					defaultProject: "tsconfig.json",
				},
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
	// Obsidianmd recommended config covers .ts and .tsx with type-aware rules
	...obsidianRecommended,
	// Add react-hooks plugin so eslint-disable-next-line comments referencing it work.
	// no-restricted-imports actively enforces the mobile-compatibility constraint
	// (ADR 0005): no Node built-ins or electron may be imported from src/.
	{
		files: ["src/**/*.ts", "src/**/*.tsx"],
		plugins: {
			"react-hooks": reactHooks,
		},
		rules: {
			...reactHooks.configs.recommended.rules,
			"no-restricted-imports": [
				"error",
				{ paths: nodeBuiltinImportPaths },
			],
		},
	},
	// Override: narrow type-aware rules to src/ only by disabling them for test files.
	// Tests are owned by other agents; we just need them to be parseable without errors.
	{
		files: [
			"tests/**/*.ts",
			"tests/**/*.tsx",
			"vitest.config.ts",
			"vitest.browser.config.ts",
		],
		languageOptions: {
			globals: {
				...globals.node,
			},
		},
		rules: {
			// Disable type-aware typescript-eslint rules (require project service)
			"@typescript-eslint/await-thenable": "off",
			"@typescript-eslint/no-floating-promises": "off",
			"@typescript-eslint/no-misused-promises": "off",
			"@typescript-eslint/no-unsafe-assignment": "off",
			"@typescript-eslint/no-unsafe-call": "off",
			"@typescript-eslint/no-unsafe-member-access": "off",
			"@typescript-eslint/no-unsafe-return": "off",
			"@typescript-eslint/no-unsafe-argument": "off",
			"@typescript-eslint/require-await": "off",
			"@typescript-eslint/no-unnecessary-type-assertion": "off",
			"@typescript-eslint/no-explicit-any": "off",
			"@typescript-eslint/no-deprecated": "off",
			"@typescript-eslint/no-unused-vars": "off",
			// Disable obsidianmd rules that don't apply to test files
			"obsidianmd/no-plugin-as-component": "off",
			"obsidianmd/no-sample-code": "off",
			"obsidianmd/validate-manifest": "off",
			"obsidianmd/validate-license": "off",
			"obsidianmd/platform": "off",
			"obsidianmd/no-forbidden-elements": "off",
			"obsidianmd/hardcoded-config-path": "off",
			"obsidianmd/detach-leaves": "off",
			"obsidianmd/no-view-references-in-plugin": "off",
			"obsidianmd/no-static-styles-assignment": "off",
			"obsidianmd/object-assign": "off",
			"obsidianmd/prefer-abstract-input-suggest": "off",
			"obsidianmd/prefer-file-manager-trash-file": "off",
			"obsidianmd/regex-lookbehind": "off",
			"obsidianmd/sample-names": "off",
			"obsidianmd/no-tfile-tfolder-cast": "off",
			"obsidianmd/vault/iterate": "off",
			"obsidianmd/ui/sentence-case": "off",
			"import/no-extraneous-dependencies": "off",
			"import/no-nodejs-modules": "off",
			// No undef: vitest config files use __dirname (CommonJS-style compat)
			"no-undef": "off",
		},
	},
);
