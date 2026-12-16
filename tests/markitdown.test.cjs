const test = require("node:test");
const assert = require("node:assert/strict");
const esbuild = require("esbuild");
const Module = require("node:module");
const path = require("node:path");

async function load() {
	const result = await esbuild.build({ entryPoints: ["src/markitdown.ts"], bundle: true, platform: "node", format: "cjs", write: false,
		plugins: [{ name: "mocks", setup(build) {
			build.onResolve({ filter: /^(obsidian|child_process)$/ }, args => ({ path: args.path, namespace: "mock" }));
			build.onLoad({ filter: /.*/, namespace: "mock" }, args => ({ contents: args.path === "obsidian" ? "module.exports = globalThis.__markitdownObsidian" : "module.exports = globalThis.__markitdownProcess", loader: "js" }));
		} }],
	});
	const filename = path.join(process.cwd(), "tests", "markitdown-bundle.cjs");
	const bundled = new Module(filename, module); bundled.filename = filename;
	bundled._compile(result.outputFiles[0].text, filename);
	return bundled.exports;
}

test("conversion writes beside the PDF and preserves existing output on failure", async () => {
	class TFile { constructor(path) { this.path = path; this.stat = { mtime: 1, size: 3 }; } }
	class TFolder {}
	class Adapter { getFullPath(p) { return `/vault/${p}`; } }
	class Modal {
		constructor(app) { this.app = app; this.contentEl = { createEl() {}, empty() {} }; }
		open() { this.onOpen(); }
		close() { this.onClose(); }
	}
	class Button { setButtonText(text) { this.text = text; return this; } setCta() { return this; } onClick(fn) { if (this.text === "Replace") fn(); return this; } }
	const notices = [];
	globalThis.__markitdownObsidian = { TFile, TFolder, FileSystemAdapter: Adapter, Modal, ButtonComponent: Button, Notice: class { constructor(message) { notices.push(message); } }, normalizePath: p => p };
	let result = "# Converted", failure = null, args;
	globalThis.__markitdownProcess = { execFile: (command, input, options, callback) => { args = [command, input]; callback(failure, result); } };
	const { convertActivePdf, copyConvertedPdfPath } = await load();
	const pdf = new TFile("Papers/My paper.pdf"); pdf.extension = "pdf"; pdf.basename = "My paper"; pdf.parent = { path: "Papers" };
	const files = new Map();
	const app = { workspace: { getActiveFile: () => pdf }, vault: { adapter: new Adapter(),
		getAbstractFileByPath: p => files.get(p) ?? null,
		createFolder: async p => files.set(p, new TFolder()),
		create: async (p, content) => { const f = new TFile(p); f.content = content; files.set(p, f); },
		modify: async (f, content) => { f.content = content; },
	} };
	const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	let copied = "";
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async value => { copied = value; } } } });
	try {
		await copyConvertedPdfPath(app);
		assert.equal(copied, "");
		assert.match(notices.at(-1), /has not been created/);
		await convertActivePdf(app);
		assert.deepEqual(args, ["markitdown", ["/vault/Papers/My paper.pdf"]]);
		const output = files.get("Papers/markitdown/My paper.md");
		assert.equal(output.content, "# Converted");
		await copyConvertedPdfPath(app);
		assert.equal(copied, "/vault/Papers/markitdown/My paper.md");
		assert.match(notices.at(-1), /Copied/);
		navigator.clipboard.writeText = async () => { throw new Error("clipboard unavailable"); };
		await copyConvertedPdfPath(app);
		assert.match(notices.at(-1), /Could not copy/);
		failure = new Error("conversion failed");
		await convertActivePdf(app);
		assert.equal(output.content, "# Converted");
		failure = null; result = "   ";
		await convertActivePdf(app);
		assert.equal(output.content, "# Converted");
		assert.match(notices.at(-1), /produced no text/);
	} finally {
		if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
		else delete globalThis.navigator;
	}
});
