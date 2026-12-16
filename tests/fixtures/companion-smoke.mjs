import { build } from "esbuild";
import Module from "node:module";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { watch } from "node:fs";
import path from "node:path";

const output = process.argv[2];
if (!output) throw new Error("Supply a temporary fixture directory.");
await mkdir(path.join(output, "Papers", "Attachments"), { recursive: true });
const bundled = await build({
	stdin: { contents: 'export { startCompanionServer } from "./src/companion/server"; export { CompanionJobs } from "./src/companion/jobs";', resolveDir: process.cwd() },
	bundle: true, platform: "node", format: "cjs", write: false,
});
const loaded = new Module(path.join(process.cwd(), "tests", "fixture-bundle.cjs"));
loaded.filename = path.join(process.cwd(), "tests", "fixture-bundle.cjs");
loaded._compile(bundled.outputFiles[0].text, loaded.filename);
const { startCompanionServer, CompanionJobs } = loaded.exports;
const probe = createServer();
await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const config = { version: 1, vault: "Firefox smoke fixture", vaultKey: randomBytes(16).toString("hex"), port, secret: randomBytes(32).toString("hex") };
const expected = Buffer.from("%PDF-1.7\nFirefox browser-managed authenticated download fixture.\n%%EOF\n");
const notePath = "Papers/firefox-smoke.md";
const pdfPath = "Papers/Attachments/firefox-smoke.pdf";
const state = { prepareCalls: 0, attachCalls: 0, bibtexCalls: 0, identifiers: [], requests: [], pdfBase64: null, launchUri: null };
const persist = () => writeFile(path.join(output, "state.json"), JSON.stringify(state, null, 2));
const jobs = new CompanionJobs({
	prepare: async identifier => {
		state.prepareCalls++;
		state.identifiers.push(identifier);
		let existing = false;
		try { await readFile(path.join(output, notePath)); existing = true; } catch { /* New fixture paper. */ }
		if (!existing) await writeFile(path.join(output, notePath), `---\ntitle: Firefox smoke paper\narxiv_id: ${identifier}\n---\n`);
		await persist();
		return { filePath: notePath, paper: { title: "Firefox smoke paper", pdfUrl: "" }, existing, downloadPdfs: true, ...(state.pdfBase64 ? { pdfPath } : {}) };
	},
	attach: async (_prepared, bytes) => {
		if (!Buffer.from(bytes).equals(expected)) throw new Error("PDF bytes did not match the protected fixture.");
		state.attachCalls++;
		state.pdfBase64 = Buffer.from(bytes).toString("base64");
		await writeFile(path.join(output, pdfPath), bytes);
		await persist();
		return { filePath: notePath, pdfPath };
	},
	bibtex: async identifier => { state.bibtexCalls++; state.identifiers.push(identifier); await persist(); return "@misc{firefoxsmoke,title={Firefox smoke paper}}"; },
});
const handle = async (method, route, bytes) => {
	const pdf = route.startsWith("/v1/pdf/");
	state.requests.push({ method, route, ...(pdf ? { byteLength: bytes.length } : { body: JSON.parse(new TextDecoder().decode(bytes)) }) });
	const result = await jobs.handle(method, route, bytes);
	await persist();
	return result;
};
let server;
let watcher;
let starting = false;
async function start() {
	if (server || starting) return;
	starting = true;
	server = await startCompanionServer({ config, handle });
}
if (process.argv.includes("--wait-for-launch")) {
	watcher = watch(output, (_event, filename) => {
		if (filename !== "launch.json" || starting) return;
		void (async () => {
			const value = JSON.parse(await readFile(path.join(output, "launch.json"), "utf8"));
			const uri = new URL(value.uri);
			if (uri.protocol !== "obsidian:" || uri.hostname !== "open" || uri.searchParams.get("vault") !== config.vault) throw new Error("Unexpected fixture launch URI.");
			state.launchUri = value.uri;
			await persist();
			await start();
		})();
	});
} else {
	await start();
}
await persist();
process.stdout.write(JSON.stringify({ config, expectedPdfBase64: expected.toString("base64") }) + "\n");
let closing = false;
async function close() {
	if (closing) return;
	closing = true;
	jobs.dispose();
	watcher?.close();
	await server?.close();
	await persist();
	process.exit(0);
}
process.on("SIGTERM", () => { void close(); });
process.on("SIGINT", () => { void close(); });
