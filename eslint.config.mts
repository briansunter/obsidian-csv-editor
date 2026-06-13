import tseslint from 'typescript-eslint';
import obsidianmd from "eslint-plugin-obsidianmd";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import { globalIgnores } from "eslint/config";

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
	...obsidianmd.configs.recommended,
	// Add react-hooks plugin so eslint-disable-next-line comments referencing it work
	{
		files: ["src/**/*.ts", "src/**/*.tsx"],
		plugins: {
			"react-hooks": reactHooks,
		},
		rules: {
			...reactHooks.configs.recommended.rules,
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
