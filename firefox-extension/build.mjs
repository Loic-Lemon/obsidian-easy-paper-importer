import { build } from "esbuild";
import { mkdir, copyFile, rm, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const output = path.join(root, "dist");
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await build({
	absWorkingDir: root,
	entryPoints: ["src/background.ts", "src/content.ts", "src/options.ts", "src/popup.ts"],
	outdir: output, bundle: true, format: "iife", target: "firefox142",
	loader: { ".css": "text" }, logLevel: "info",
});
for (const name of ["manifest.json", "options.html", "popup.html", "options.css", "popup.css", "icon.svg"]) await copyFile(path.join(root, name), path.join(output, name));

if (process.argv.includes("--package")) {
	const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
	const archive = path.join(root, `easy-paper-importer-${manifest.version}.unsigned.xpi`);
	await rm(archive, { force: true });
	const result = spawnSync("zip", ["-q", "-r", archive, "."], { cwd: output, stdio: "inherit" });
	if (result.error || result.status !== 0) throw new Error("Could not package extension. Install zip or package the dist folder with Firefox web-ext.");
	process.stdout.write(`Unsigned extension package: ${archive}\n`);
}
