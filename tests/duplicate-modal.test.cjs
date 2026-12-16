const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const esbuild = require("esbuild");

async function loadModal() {
	const result = await esbuild.build({ entryPoints: ["src/ui/confirm-duplicate-modal.ts"], bundle: true, platform: "node", format: "cjs", write: false,
		plugins: [{ name: "mock", setup(build) {
			build.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "mock" }));
			build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: "module.exports = globalThis.__duplicateMock", loader: "js" }));
		} }],
	});
	const file = path.join(process.cwd(), "tests", "duplicate-modal-bundle.cjs");
	const bundled = new Module(file, module);
	bundled.filename = file;
	bundled._compile(result.outputFiles[0].text, file);
	return bundled.exports.ConfirmDuplicateModal;
}

test("duplicate actions open the existing note, cancel, or allow import", async () => {
	const buttons = new Map();
	const notices = [];
	class TFile {}
	class Modal {
		constructor(app) { this.app = app; this.contentEl = { empty() {}, createEl() {}, createDiv() { return {}; } }; }
		open() { this.onOpen(); }
		close() { this.onClose(); }
	}
	class ButtonComponent {
		setButtonText(text) { this.text = text; return this; }
		setCta() { return this; }
		onClick(callback) { buttons.set(this.text, callback); return this; }
	}
	global.__duplicateMock = { Modal, ButtonComponent, TFile, Notice: class { constructor(message) { notices.push(message); } } };
	const ConfirmDuplicateModal = await loadModal();
	const file = new TFile();
	let existing = file;
	let opened = 0;
	const app = { vault: { getAbstractFileByPath: () => existing }, workspace: { getLeaf: () => ({ openFile: async () => { opened++; } }) } };
	let modal = new ConfirmDuplicateModal(app, "Papers/example.md", "title");
	let result = modal.openAndWait();
	existing = null;
	await buttons.get("Open existing note")();
	assert.equal(opened, 0);
	assert.match(notices[0], /no longer available/);
	existing = file;
	await buttons.get("Open existing note")();
	assert.equal(await result, "opened");
	assert.equal(opened, 1);
	modal = new ConfirmDuplicateModal(app, "Papers/example.md", "title");
	result = modal.openAndWait(); buttons.get("Import anyway")(); assert.equal(await result, true);
	modal = new ConfirmDuplicateModal(app, "Papers/example.md", "title");
	result = modal.openAndWait(); modal.close(); assert.equal(await result, false);
});
