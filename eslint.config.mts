import tseslint from 'typescript-eslint';
import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { globalIgnores } from "eslint/config";

export default tseslint.config(
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: [
						'eslint.config.js',
						'manifest.json'
					]
				},
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: ['.json']
			},
		},
	},
	...obsidianmd.configs.recommended,
	{
		plugins: {
			obsidianmd,
		},
		rules: {
			"obsidianmd/ui/sentence-case": ["error", { acronyms: ["DOI", "PDF", "URL", "ISSN"], brands: ["Firefox", "Obsidian", "BibTeX", "Markdown"] }],
		},
	},
	{
		files: ["firefox-extension/**/*.ts"],
		rules: {
			...Object.fromEntries(Object.keys(obsidianmd.rules).map(name => [`obsidianmd/${name}`, "off"])),
			"no-restricted-globals": "off",
			"no-undef": "off",
		},
	},
	{
		files: ["tests/**/*.cjs", "tests/**/*.mjs"],
		languageOptions: { globals: globals.node },
	},
	globalIgnores([
		"node_modules",
		"dist",
		"**/dist/**",
		"esbuild.config.mjs",
		"eslint.config.js",
		"version-bump.mjs",
		"versions.json",
		"main.js",
		"firefox-extension/build.mjs",
		// Legacy manual TypeScript scripts are outside the automated test runner.
		"tests/*.test.ts",
	]),
);
