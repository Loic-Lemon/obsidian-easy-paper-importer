const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const process = require("node:process");
const { setImmediate } = require("node:timers");
const Module = require("node:module");
const esbuild = require("esbuild");
const { JSDOM } = require("jsdom");
const YAML = require("yaml");

class TFile {
	constructor(filePath) {
		this.path = filePath;
		this.name = path.posix.basename(filePath);
		this.basename = this.name.replace(/\.[^.]+$/, "");
		this.extension = this.name.split(".").pop();
	}
}
class TFolder {
	constructor(filePath) { this.path = filePath; }
}
class Modal { open() {} }
class View {}

global.DOMParser = new JSDOM("").window.DOMParser;
global.window = {};
global.__obsidianMock = {
	TFile, TFolder, Modal, View,
	setIcon(element, name) {
		const svg = element.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("data-icon", name);
		element.replaceChildren(svg);
	},
	Notice: class { constructor(message) { global.__notices.push(message); } },
	normalizePath: (value) => path.posix.normalize(value).replace(/^\.\/$/, ""),
	requestUrl: async (options) => global.__requestUrl(options),
};

async function loadAction() {
	const result = await esbuild.build({
		stdin: {
			contents: 'export { WebViewerImporter } from "./src/web-viewer"; export { FloatingPaperButton } from "./src/floating-import"; export { NoteBibtexButtons } from "./src/note-bibtex-buttons"; export { PaperIndex } from "./src/indexer"; export { prepareBrowserImport, attachBrowserPdf, browserImportStatus } from "./src/browser-import"; export { extractPaperMetadata, PAPER_METADATA_SCRIPT } from "./src/page-metadata"; export { normalizePaperIdentifier } from "./src/paper-detection"; export { externalBrowserUrl } from "./src/web-viewer";',
			resolveDir: process.cwd(),
			loader: "ts",
		},
		bundle: true,
		platform: "node",
		format: "cjs",
		write: false,
		plugins: [{
			name: "obsidian-test-boundary",
			setup(build) {
				build.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "test" }));
				build.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "test-electron" }));
				build.onLoad({ filter: /.*/, namespace: "test-electron" }, () => ({
					contents: "module.exports = { shell: { openExternal: async (url) => globalThis.__externalOpen(url) } };", loader: "js",
				}));
				build.onLoad({ filter: /.*/, namespace: "test" }, () => ({
					contents: "module.exports = globalThis.__obsidianMock;",
					loader: "js",
				}));
			},
		}],
	});
	const bundled = new Module(path.join(process.cwd(), "tests", "browser-import-bundle.cjs"), module);
	bundled.filename = path.join(process.cwd(), "tests", "browser-import-bundle.cjs");
	bundled.paths = module.paths;
	bundled._compile(result.outputFiles[0].text, bundled.filename);
	return bundled.exports;
}

test("offers a floating import action only on detected paper pages", async () => {
	global.__notices = [];
	global.__requestUrl = async (options) => options.url.includes("/transform/") ? { status: 200, text: "@article{example, title={Example paper}}" } : ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, FloatingPaperButton, PaperIndex, PAPER_METADATA_SCRIPT } = await loadAction();
	const { plugin, files } = makePlugin(PaperIndex, WebViewerImporter);
	const dom = new JSDOM('<div id="viewer"></div>', { url: "https://publisher.example/paper", runScripts: "outside-only" });
	let url = "https://publisher.example/paper";
	let html = '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>';
	dom.window.fetch = async () => new Response(new TextEncoder().encode("%PDF-1.7\nexample"));
	const container = dom.window.document.getElementById("viewer");
	const webview = dom.window.document.createElement("webview");
	webview.getURL = () => url;
	webview.executeJavaScript = async (script) => script === PAPER_METADATA_SCRIPT ? new JSDOM(html, { runScripts: "outside-only" }).window.eval(script) : dom.window.eval(script);
	container.appendChild(webview);
	const view = { containerEl: container, webview, getViewType: () => "webviewer" };
	const leaf = { view };
	plugin.app.workspace.getLeavesOfType = () => [leaf];
	plugin.app.workspace.on = () => ({});
	plugin.app.workspace.onLayoutReady = (callback) => callback();
	let opened;
	const noteOpened = new Promise((resolve) => { opened = resolve; });
	const openedPaths = [];
	plugin.app.workspace.openLinkText = async (filePath) => { openedPaths.push(filePath); opened(filePath); };
	plugin.registerEvent = () => {};
	plugin.register = () => {};
	const floating = new FloatingPaperButton(plugin, new WebViewerImporter(plugin));
	await new Promise(setImmediate);
	const button = container.querySelector(".easy-paper-import-button");
	assert.ok(button && !button.hidden);
	assert.match(button.textContent, /Import paper/);
	const card = container.querySelector(".easy-paper-floating-actions");
	const header = container.querySelector(".easy-paper-card-header");
	const title = container.querySelector(".easy-paper-card-title");
	const emblem = container.querySelector(".easy-paper-card-emblem");
	const openNote = container.querySelector(".easy-paper-open-note-button");
	assert.equal(card.hidden, false);
	assert.equal(header.hidden, false);
	assert.equal(title.textContent, "Paper detected");
	assert.equal(emblem.firstChild.getAttribute("data-icon"), "file-text");
	assert.equal(openNote.hidden, true);
	const bibtex = container.querySelector(".easy-paper-bibtex-button");
	assert.ok(bibtex && !bibtex.hidden);
	const external = container.querySelector(".easy-paper-external-button");
	assert.equal(external.hidden, false, "a detected paper enables the browser action on any website");
	let copied;
	const clipboard = new Promise((resolve) => { copied = resolve; });
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (value) => copied(value) } } });
	bibtex.click();
	assert.match(await clipboard, /@article\{example/);
	button.click();
	assert.match(button.textContent, /Importing/);
	const filePath = await noteOpened;
	assert.ok(files.has(filePath));
	await new Promise(setImmediate);
	assert.match(button.textContent, /Retry import/);
	assert.equal(card.classList.contains("easy-paper-card-imported"), true);
	assert.equal(title.textContent, "Paper imported");
	assert.equal(emblem.firstChild.getAttribute("data-icon"), "check");
	assert.equal(openNote.hidden, false);
	openNote.click();
	await new Promise(setImmediate);
	assert.deepEqual(openedPaths, [filePath, filePath]);
	url = "https://publisher.example/search";
	html = "<html><head></head><body>Search</body></html>";
	webview.dispatchEvent(new dom.window.Event("did-start-loading"));
	webview.dispatchEvent(new dom.window.Event("did-navigate"));
	await new Promise(setImmediate);
	assert.equal(button.hidden, true);
	assert.equal(card.hidden, true);
	assert.equal(header.hidden, true);
	assert.equal(openNote.hidden, true);
	openNote.click();
	await new Promise(setImmediate);
	assert.equal(openedPaths.length, 2, "stale note controls do not open the previous article");
	assert.equal(bibtex.hidden, true);
	assert.equal(external.hidden, true, "unrecognized websites without a paper have no browser action");
	let externalUrl;
	global.__externalOpen = async (value) => { externalUrl = value; };
	external.click();
	await new Promise(setImmediate);
	assert.equal(externalUrl, undefined);
	plugin.settings.additionalPaperDomains = ["publisher.example"];
	floating.refresh();
	await new Promise(setImmediate);
	assert.equal(external.hidden, false, "saving an extra domain immediately enables its browser action");
	assert.equal(card.hidden, false);
	assert.equal(header.hidden, true);
	assert.equal(card.classList.contains("easy-paper-card-imported"), false);
	external.click();
	await new Promise(setImmediate);
	assert.equal(externalUrl, "https://publisher.example/search");
	url = "https://www.youtube.com/watch?v=example";
	external.click();
	await new Promise(setImmediate);
	assert.equal(externalUrl, "https://publisher.example/search", "stale controls cannot open an unrelated website");
	floating.refresh();
	await new Promise(setImmediate);
	assert.equal(external.hidden, true);
	url = "https://link.springer.com/login";
	floating.refresh();
	await new Promise(setImmediate);
	assert.equal(external.hidden, false, "known paper sites keep the action before a paper is detected");
	url = "https://publisher.example/search";
	plugin.settings.additionalPaperDomains = [];
	floating.refresh();
	await new Promise(setImmediate);
	assert.equal(external.hidden, true, "removing an extra domain immediately hides its browser action");
	floating.dispose();
	assert.equal(container.querySelector(".easy-paper-import-button"), null);
	assert.equal(container.querySelector(".easy-paper-external-button"), null);
});

test("extracts citation metadata without reading or transferring login information", async () => {
	const { extractPaperMetadata, PAPER_METADATA_SCRIPT } = await loadAction();
	const browser = new JSDOM(`<head>
		<meta name="citation_doi" content="10.1234/example">
		<meta name="citation_pdf_url" content="/paper.pdf">
		<meta name="csrf-token" content="credential-sentinel">
		<script>const auth = "script-sentinel";</script>
		<link type="application/pdf" href="/alternative.pdf">
		<link rel="stylesheet" href="/account-sentinel.css">
		</head><body><input type="password" value="password-sentinel"></body>`, { runScripts: "outside-only" });
	Object.defineProperty(browser.window.document, "cookie", { get() { throw new Error("Cookies must never be read"); } });
	const html = browser.window.eval(PAPER_METADATA_SCRIPT);
	assert.equal(html, extractPaperMetadata(browser.window.document));
	assert.match(html, /10\.1234\/example/);
	assert.match(html, /alternative\.pdf/);
	assert.doesNotMatch(html, /sentinel|password|csrf|script|stylesheet/);
});

test("validates external browser URLs and explicit paper identifiers", async () => {
	const { externalBrowserUrl, normalizePaperIdentifier } = await loadAction();
	assert.equal(externalBrowserUrl("javascript:alert(1)"), null);
	assert.equal(externalBrowserUrl("https://user:password@example.com/"), null);
	assert.equal(externalBrowserUrl("https://publisher.example/login"), "https://publisher.example/login");
	assert.equal(normalizePaperIdentifier("https://doi.org/10.1234/example"), "10.1234/example");
	assert.equal(normalizePaperIdentifier("https://arxiv.org/abs/2401.12345v2"), "2401.12345v2");
	assert.equal(normalizePaperIdentifier("10.1234/example\nsecret"), null);
});

test("offers a BibTeX copy button on a paper note", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, text: "@article{example, title={Example paper}}" });
	const { WebViewerImporter, NoteBibtexButtons, PaperIndex } = await loadAction();
	const { plugin, files } = makePlugin(PaperIndex, WebViewerImporter);
	files.set("Papers/example.md", '---\ndoi: "10.1234/example"\n---\n');
	const dom = new JSDOM("<div id='header'></div>");
	const header = dom.window.document.getElementById("header");
	const view = {
		file: new TFile("Papers/example.md"),
		addAction(_icon, title, callback) {
			const button = dom.window.document.createElement("button");
			button.title = title;
			button.addEventListener("click", callback);
			header.appendChild(button);
			return button;
		},
	};
	plugin.app.workspace.getLeavesOfType = () => [{ view }];
	plugin.app.workspace.on = () => ({});
	plugin.app.workspace.onLayoutReady = (callback) => callback();
	plugin.app.metadataCache.on = () => ({});
	plugin.registerEvent = () => {};
	plugin.register = () => {};
	let copied;
	const clipboard = new Promise((resolve) => { copied = resolve; });
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (value) => copied(value) } } });
	const controls = new NoteBibtexButtons(plugin);
	const button = header.querySelector("button");
	assert.ok(button && !button.hidden);
	button.click();
	assert.match(await clipboard, /@article\{example/);
	controls.dispose();
	assert.equal(header.querySelector("button"), null);
});

test("ignores deferred markdown views without an action API", async () => {
	global.__notices = [];
	const { WebViewerImporter, NoteBibtexButtons, PaperIndex } = await loadAction();
	const { plugin, files } = makePlugin(PaperIndex, WebViewerImporter);
	files.set("Papers/example.md", '---\ndoi: "10.1234/example"\n---\n');
	const dom = new JSDOM("<div id='header'></div>");
	const header = dom.window.document.getElementById("header");
	// A background tab restored from the saved layout: no file and no addAction.
	const deferred = { containerEl: dom.window.document.createElement("div"), getViewType: () => "markdown" };
	const view = {
		file: new TFile("Papers/example.md"),
		addAction(_icon, title, callback) {
			const button = dom.window.document.createElement("button");
			button.title = title;
			button.addEventListener("click", callback);
			header.appendChild(button);
			return button;
		},
	};
	plugin.app.workspace.getLeavesOfType = () => [{ view: deferred }, { view }];
	plugin.app.workspace.on = () => ({});
	plugin.app.workspace.onLayoutReady = (callback) => callback();
	plugin.app.metadataCache.on = () => ({});
	plugin.registerEvent = () => {};
	plugin.register = () => {};
	const errors = [];
	const originalError = console.error;
	console.error = (...args) => errors.push(args);
	try {
		const controls = new NoteBibtexButtons(plugin);
		assert.equal(header.querySelectorAll("button").length, 1);
		assert.deepEqual(errors, []);
		controls.dispose();
		assert.equal(header.querySelectorAll("button").length, 0);
	} finally {
		console.error = originalError;
	}
});

test("copies BibTeX for an arXiv note without a DOI", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, text: `<?xml version="1.0"?>
		<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Research &amp; results</title>
		<author><name>Ada Lovelace</name></author><published>2024-01-01T00:00:00Z</published></entry></feed>` });
	const { WebViewerImporter, NoteBibtexButtons, PaperIndex } = await loadAction();
	const { plugin, files } = makePlugin(PaperIndex, WebViewerImporter);
	files.set("Papers/preprint.md", '---\narxiv_id: "2401.12345"\n---\n');
	const dom = new JSDOM("<div id='header'></div>");
	const header = dom.window.document.getElementById("header");
	const view = { file: new TFile("Papers/preprint.md"), addAction(_icon, title, callback) {
		const button = dom.window.document.createElement("button"); button.title = title;
		button.addEventListener("click", callback); header.appendChild(button); return button;
	} };
	plugin.app.workspace.getLeavesOfType = () => [{ view }];
	plugin.app.workspace.on = () => ({});
	plugin.app.workspace.onLayoutReady = (callback) => callback();
	plugin.app.metadataCache.on = () => ({});
	plugin.registerEvent = () => {};
	plugin.register = () => {};
	let copied;
	const clipboard = new Promise((resolve) => { copied = resolve; });
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (value) => copied(value) } } });
	const controls = new NoteBibtexButtons(plugin);
	header.querySelector("button").click();
	const bibtex = await clipboard;
	assert.match(bibtex, /@misc\{arxiv240112345/);
	assert.match(bibtex, /Research \\& results/);
	assert.match(bibtex, /eprint = \{2401\.12345\}/);
	controls.dispose();
});

function makePlugin(PaperIndex, WebViewerImporter) {
	const files = new Map();
	const folders = new Map([["", new TFolder("")]]);
	const vault = {
		getAbstractFileByPath(filePath) { return folders.get(filePath) ?? (files.has(filePath) ? new TFile(filePath) : null); },
		getFiles() { return [...files.keys()].filter((p) => p.endsWith(".md")).map((p) => new TFile(p)); },
		async createFolder(folderPath) { folders.set(folderPath, new TFolder(folderPath)); },
		async create(filePath, content) { if (files.has(filePath)) throw new Error("File exists"); files.set(filePath, content); return new TFile(filePath); },
		async createBinary(filePath, content) { if (files.has(filePath)) throw new Error("File exists"); files.set(filePath, new Uint8Array(content)); return new TFile(filePath); },
		async read(file) { return files.get(file.path); },
		async process(file, transform) { files.set(file.path, transform(files.get(file.path))); },
	};
	let saved = {};
	const plugin = {
		settings: {
			paperFolder: "Papers", noteTitleFormat: "{{first_authors}}_{{year}}",
			metadataFields: ["title", "authors", "year", "doi"], includeImportDate: false,
			includePdfField: true, pdfFieldName: "file", confirmDuplicateImports: true, customProperties: [],
			bibtexDoiField: "doi", downloadPdfs: true, pdfFolder: "Papers/Attachments", embedPdf: false,
			additionalPaperDomains: [],
		},
		app: {
			vault,
			metadataCache: {
				getFileCache(file) {
					const text = files.get(file.path);
					if (typeof text !== "string") return null;
					const links = [...text.matchAll(/\[\[([^\]]+)\]\]/g)].map((match) => ({
						link: match[1], position: { end: { offset: match.index + match[0].length } },
					}));
					return { frontmatter: YAML.parse(text.split("---")[1]), links };
				},
				getFirstLinkpathDest(link) { return files.has(link) ? new TFile(link) : null; },
			},
			workspace: { async openLinkText() {} },
			fileManager: {
				async trashFile(file) { files.delete(file.path); },
				generateMarkdownLink(file) { return `[[${file.path}]]`; },
				async processFrontMatter(file, callback) {
					const content = files.get(file.path);
					const parts = content.split("---");
					const frontmatter = YAML.parse(parts[1]) || {};
					callback(frontmatter);
					files.set(file.path, `---\n${YAML.stringify(frontmatter)}---${parts.slice(2).join("---")}`);
				},
			},
		},
		async loadData() { return saved; },
		async saveData(data) { saved = data; },
	};
	plugin.paperIndex = new PaperIndex(plugin);
	const importBrowserPaper = async (currentPlugin, page) => {
		const browser = new JSDOM(page.html, { url: page.url, runScripts: "outside-only" });
		browser.window.fetch = async (url, options) => page.fetch ? page.fetch(url, options) : new Response(await page.download(url), { status: 200 });
		const webview = {
			getURL: () => page.url,
			executeJavaScript: async (script) => browser.window.eval(script),
		};
		currentPlugin.app.workspace.getActiveViewOfType = () => ({ getViewType: () => "webviewer", webview });
		const importer = new WebViewerImporter(currentPlugin);
		const operation = importer.importCurrent();
		if (page.afterStart) await page.afterStart(importer);
		await operation;
		const filePath = [...files.keys()].find((entry) => entry.endsWith(".md"));
		if (!filePath) return null;
		const content = files.get(filePath);
		const frontmatter = YAML.parse(content.split("---")[1]);
		const field = frontmatter?.[currentPlugin.settings.pdfFieldName || "file"];
		let pdfPath;
		if (typeof field === "string" && field.startsWith("[[") && field.endsWith("]]")) {
			pdfPath = field.slice(2, -2).split("|")[0];
		} else {
			const link = content.match(/\[\[([^\]]+\.pdf)(?:\|[^\]]*)?\]\]/);
			pdfPath = link ? link[1] : undefined;
		}
		return { filePath, pdfPath };
	};
	return { plugin, files, importBrowserPaper };
}

test("shared import preparation and PDF attachment preserve the configured PDF field and retry safely", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex, prepareBrowserImport, attachBrowserPdf, browserImportStatus } = await loadAction();
	const { plugin, files } = makePlugin(PaperIndex, WebViewerImporter);
	plugin.settings.pdfFieldName = "attachment";
	plugin.settings.customProperties = ["tags", "comment"];
	const prepared = await prepareBrowserImport(plugin, "10.1234/example");
	assert.equal(prepared.existing, false);
	assert.equal(prepared.downloadPdfs, true);
	assert.equal(prepared.pdfPath, undefined);
	assert.equal(browserImportStatus(plugin, "10.1234/example").pdfStatus, "failed");
	const bytes = new TextEncoder().encode("%PDF-1.7\nshared import");
	const saved = await attachBrowserPdf(plugin, prepared, bytes);
	assert.ok(saved.pdfPath);
	assert.equal(browserImportStatus(plugin, "10.1234/example").pdfStatus, "saved");
	assert.equal(browserImportStatus(plugin, "10.1234/missing"), null);
	assert.deepEqual(files.get(saved.pdfPath), bytes);
	const frontmatter = YAML.parse(files.get(saved.filePath).split("---")[1]);
	assert.equal(frontmatter.attachment, `[[${saved.pdfPath}]]`);
	assert.equal(frontmatter.file, undefined);
	assert.equal(files.get(saved.filePath).split("---").slice(2).join("---").trim(), "");
	const keys = Object.keys(frontmatter);
	assert.equal(keys.indexOf("attachment"), keys.indexOf("tags") + 1);
	const retry = await prepareBrowserImport(plugin, "10.1234/example");
	assert.equal(retry.existing, true);
	assert.equal(retry.pdfPath, saved.pdfPath);
	assert.deepEqual(await attachBrowserPdf(plugin, prepared, bytes), saved);
	assert.equal([...files.keys()].filter((name) => name.endsWith(".pdf")).length, 1);
});

test("adds a body reference for explicit embeds or when the PDF property is unavailable", async (t) => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: { title: ["Example paper"], author: [] } } });
	const { WebViewerImporter, PaperIndex, prepareBrowserImport, attachBrowserPdf } = await loadAction();
	for (const scenario of ["embed", "disabled property", "preserved property", "failed property"]) {
		await t.test(scenario, async () => {
			const { plugin, files } = makePlugin(PaperIndex, WebViewerImporter);
			plugin.settings.embedPdf = scenario === "embed";
			plugin.settings.includePdfField = scenario !== "disabled property";
			const prepared = await prepareBrowserImport(plugin, "10.1234/example");
			files.set(prepared.filePath, `${files.get(prepared.filePath)}My notes\n`);
			if (scenario === "preserved property") {
				await plugin.app.fileManager.processFrontMatter(new TFile(prepared.filePath), (fm) => { fm.file = "[[my-existing.pdf]]"; });
			}
			if (scenario === "failed property") {
				plugin.app.fileManager.processFrontMatter = async () => { throw new Error("Cannot update frontmatter"); };
			}
			const saved = await attachBrowserPdf(plugin, prepared, new TextEncoder().encode("%PDF-1.7\nexample"));
			assert.ok(files.has(saved.pdfPath));
			const content = files.get(saved.filePath);
			const body = content.split("---").slice(2).join("---");
			assert.equal(body.trim(), `My notes\n\n\n${scenario === "embed" ? "!" : ""}[[${saved.pdfPath}]]`);
			const frontmatter = YAML.parse(content.split("---")[1]);
			assert.equal(frontmatter.file, scenario === "embed" ? `[[${saved.pdfPath}]]` : scenario === "preserved property" ? "[[my-existing.pdf]]" : undefined);
			const retry = await prepareBrowserImport(plugin, "10.1234/example");
			assert.equal(retry.pdfPath, saved.pdfPath);
			assert.equal(files.get(saved.filePath), content);
		});
	}
});

test("shared attachment rejects a login response without deleting its saved note", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: { title: ["Example paper"], author: [] } } });
	const { WebViewerImporter, PaperIndex, prepareBrowserImport, attachBrowserPdf } = await loadAction();
	const { plugin, files } = makePlugin(PaperIndex, WebViewerImporter);
	const prepared = await prepareBrowserImport(plugin, "10.1234/example");
	const loginPage = '<!doctype html><!-- %PDF-1.7 --><input type="password" value="FAKE_CREDENTIAL_SENTINEL">';
	await assert.rejects(attachBrowserPdf(plugin, prepared, new TextEncoder().encode(loginPage)), /not a valid PDF/);
	assert.ok(files.has(prepared.filePath));
	assert.equal([...files.keys()].filter((name) => name.endsWith(".pdf")).length, 0);
});

test("PDF retry uses the original paper and refuses navigation", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: { title: ["Example paper"], author: [] } } });
	const oldNotice = global.__obsidianMock.Notice;
	global.__obsidianMock.Notice = class { constructor(message) { global.__notices.push(message); } hide() {} };
	try {
		const { WebViewerImporter, PaperIndex, PAPER_METADATA_SCRIPT } = await loadAction();
		const { plugin, files } = makePlugin(PaperIndex, WebViewerImporter);
		const dom = new JSDOM('<head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head>', { url: "https://publisher.example/paper", runScripts: "outside-only" });
		let url = dom.window.location.href;
		let canDownload = false;
		dom.window.fetch = async () => new Response(canDownload ? "%PDF-1.7\nexample" : "login", { headers: { "Content-Type": canDownload ? "application/pdf" : "text/html" } });
		const webview = dom.window.document.createElement("webview");
		webview.getURL = () => url;
		webview.executeJavaScript = async script => dom.window.eval(script === PAPER_METADATA_SCRIPT ? PAPER_METADATA_SCRIPT : script);
		const view = { getViewType: () => "webviewer", webview };
		plugin.app.workspace.getActiveViewOfType = () => view;
		plugin.app.workspace.getLeavesOfType = () => [{ view }];
		const importer = new WebViewerImporter(plugin);
		await importer.importCurrent();
		const fragment = global.__notices.find(value => value && typeof value === "object" && value.querySelector?.("button"));
		assert.ok(fragment);
		url = "https://publisher.example/other";
		fragment.querySelector("button").click();
		await new Promise(resolve => setImmediate(resolve));
		assert.match(global.__notices.filter(value => typeof value === "string").join(" "), /page changed/);
		assert.equal([...files.keys()].filter(file => file.endsWith(".pdf")).length, 0);
		url = "https://publisher.example/paper";
		canDownload = true;
		await importer.importCurrent(view, { url, identifier: "10.1234/example" });
		assert.equal([...files.keys()].filter(file => file.endsWith(".md")).length, 1);
		assert.equal([...files.keys()].filter(file => file.endsWith(".pdf")).length, 1);
		assert.ok(global.__notices.includes("Note and PDF saved."));
	} finally { global.__obsidianMock.Notice = oldNotice; }
});

test("Web viewer rejects declared login HTML before returning bytes to Obsidian", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: { title: ["Example paper"], author: [] } } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	const result = await importBrowserPaper(plugin, {
		url: "https://publisher.example/paper",
		html: '<head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head>',
		fetch: async () => new Response('%PDF-1.7\n<input type="password" value="FAKE_CREDENTIAL_SENTINEL">', { headers: { "Content-Type": "text/html" } }),
	});
	assert.ok(files.has(result.filePath));
	assert.equal(result.pdfPath, undefined);
	assert.equal([...files.keys()].filter(name => name.endsWith(".pdf")).length, 0);
});

test("Firefox import reports an ambiguous title duplicate without opening a background modal", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: { title: ["Example paper"], author: [] } } });
	const { WebViewerImporter, PaperIndex, prepareBrowserImport } = await loadAction();
	const { plugin, files } = makePlugin(PaperIndex, WebViewerImporter);
	plugin.settings.confirmDuplicateImports = true;
	plugin.paperIndex.findDuplicate = () => ({ path: "Papers/existing.md", type: "title" });
	await assert.rejects(prepareBrowserImport(plugin, "10.1234/example", () => true, false), /Check duplicates in Obsidian/);
	assert.equal(files.size, 0);
});

test("imports the current paper and its PDF into the vault", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	const pdf = new TextEncoder().encode("%PDF-1.7\nexample\n%%EOF");
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		download: async () => pdf,
	};
	const result = await importBrowserPaper(plugin, page);
	assert.equal(result.filePath, "Papers/Lovelace_2024.md");
	assert.equal(result.pdfPath, "Papers/Attachments/Lovelace_2024.pdf");
	assert.match(files.get(result.filePath), /Example paper/);
	assert.match(files.get(result.filePath), /\[\[Papers\/Attachments\/Lovelace_2024\.pdf\]\]/);
	assert.equal(YAML.parse(files.get(result.filePath).split("---")[1]).file, "[[Papers/Attachments/Lovelace_2024.pdf]]");
	assert.deepEqual(files.get(result.pdfPath), pdf);
});

test("places the PDF property directly below tags", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	plugin.settings.customProperties = ["tags", "comment"];
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		download: async () => new TextEncoder().encode("%PDF-1.7\nexample\n%%EOF"),
	};
	const result = await importBrowserPaper(plugin, page);
	const keys = Object.keys(YAML.parse(files.get(result.filePath).split("---")[1]));
	assert.equal(keys.indexOf("file"), keys.indexOf("tags") + 1, "file property sits directly below tags");
});

test("keeps the note after a login response and retries the PDF without duplicating it", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	let signedIn = false;
	let downloads = 0;
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		download: async () => {
			downloads++;
			return new TextEncoder().encode(signedIn ? "%PDF-1.7\nexample\n%%EOF" : "<html>Sign in</html>");
		},
	};
	const first = await importBrowserPaper(plugin, page);
	assert.equal(first.pdfPath, undefined);
	assert.ok(files.has(first.filePath));
	assert.match(global.__notices.join(" "), /Could not extract the PDF/);
	const original = `${files.get(first.filePath)}\n[[Papers/Attachments/other.pdf]]  \n\n`;
	files.set(first.filePath, original);
	files.set("Papers/Attachments/other.pdf", new TextEncoder().encode("%PDF-other"));
	signedIn = true;
	const second = await importBrowserPaper(plugin, page);
	assert.equal(second.filePath, first.filePath);
	assert.equal(second.pdfPath, "Papers/Attachments/Lovelace_2024.pdf");
	assert.ok(files.get(first.filePath).includes("[[Papers/Attachments/other.pdf]]  \n\n"));
	assert.equal([...files.keys()].filter((p) => p.endsWith(".md")).length, 1);
	await importBrowserPaper(plugin, page);
	assert.equal(downloads, 2);
});

test("the PDF property can be disabled without disabling the attachment", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	plugin.settings.includePdfField = false;
	plugin.settings.metadataFields.push("pdf");
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		download: async () => new TextEncoder().encode("%PDF-1.7\nexample"),
	};
	const result = await importBrowserPaper(plugin, page);
	assert.ok(files.has(result.pdfPath));
	assert.equal(YAML.parse(files.get(result.filePath).split("---")[1]).file, undefined);
	plugin.settings.includePdfField = true;
	await importBrowserPaper(plugin, page);
	assert.equal(YAML.parse(files.get(result.filePath).split("---")[1]).file, `[[${result.pdfPath}]]`);
});

test("preserves an existing user-defined PDF property on retry", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		download: async () => new TextEncoder().encode("%PDF-1.7\nexample"),
	};
	const result = await importBrowserPaper(plugin, page);
	await plugin.app.fileManager.processFrontMatter(new TFile(result.filePath), (frontmatter) => { frontmatter.file = "[[my-existing.pdf]]"; });
	await importBrowserPaper(plugin, page);
	assert.equal(YAML.parse(files.get(result.filePath).split("---")[1]).file, "[[my-existing.pdf]]");
	assert.match(global.__notices.join(" "), /Existing PDF property kept/);
});

test("does not create a note after the plugin is unloaded during metadata lookup", async () => {
	global.__notices = [];
	let resolveMetadata;
	let lookupStarted;
	const started = new Promise((resolve) => { lookupStarted = resolve; });
	global.__requestUrl = () => {
		lookupStarted();
		return new Promise((resolve) => { resolveMetadata = resolve; });
	};
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"></head></html>',
		download: async () => { throw new Error("Unexpected download"); },
		afterStart: async (importer) => {
			await started;
			importer.dispose();
			resolveMetadata({ status: 200, json: { message: { title: ["Example paper"] } } });
		},
	};
	assert.equal(await importBrowserPaper(plugin, page), null);
	assert.equal(files.size, 0);
});

test("does not create a note after unload while its folder is being prepared", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: { title: ["Example paper"] } } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	const createFolder = plugin.app.vault.createFolder;
	let folderStarted;
	let finishFolder;
	const started = new Promise((resolve) => { folderStarted = resolve; });
	plugin.app.vault.createFolder = async (folder) => {
		folderStarted();
		await new Promise((resolve) => { finishFolder = resolve; });
		await createFolder(folder);
	};
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"></head></html>',
		download: async () => { throw new Error("Unexpected download"); },
		afterStart: async (importer) => { await started; importer.dispose(); finishFolder(); },
	};
	assert.equal(await importBrowserPaper(plugin, page), null);
	assert.equal(files.size, 0);
});

test("retains DOI duplicate detection through index rebuild when the DOI field is disabled", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	plugin.settings.metadataFields = ["title"];
	plugin.settings.downloadPdfs = false;
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"></head></html>',
		download: async () => { throw new Error("Unexpected download"); },
	};
	const first = await importBrowserPaper(plugin, page);
	await plugin.paperIndex.rebuild();
	const second = await importBrowserPaper(plugin, page);
	assert.equal(second.filePath, first.filePath);
	assert.equal([...files.keys()].filter((entry) => entry.endsWith(".md")).length, 1);
	assert.doesNotMatch(files.get(first.filePath), /paper_doi|^doi:/m);
});

test("keeps existing DOI identities during startup before metadata is ready", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	plugin.settings.downloadPdfs = false;
	files.set("Papers/existing.md", '---\ntitle: "Example paper"\n---\n');
	await plugin.saveData({ index: { byDOI: { "10.1234/example": "Papers/existing.md" }, byTitle: {} } });
	const getFileCache = plugin.app.metadataCache.getFileCache;
	plugin.app.metadataCache.getFileCache = () => null;
	await plugin.paperIndex.load();
	plugin.app.metadataCache.getFileCache = getFileCache;
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"></head></html>',
		download: async () => { throw new Error("Unexpected download"); },
	};
	const result = await importBrowserPaper(plugin, page);
	assert.equal(result.filePath, "Papers/existing.md");
	assert.equal([...files.keys()].filter((entry) => entry.endsWith(".md")).length, 1);
});

test("reuses an attachment after Obsidian updates its link on rename", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	let downloads = 0;
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		download: async () => { downloads++; return new TextEncoder().encode("%PDF-1.7\nexample"); },
	};
	const first = await importBrowserPaper(plugin, page);
	const renamed = "Papers/Attachments/renamed.pdf";
	files.set(renamed, files.get(first.pdfPath));
	files.delete(first.pdfPath);
	files.set(first.filePath, files.get(first.filePath).replaceAll(`[[${first.pdfPath}]]`, `[[${renamed}]]`));
	await importBrowserPaper(plugin, page);
	assert.equal(downloads, 1);
	assert.ok(files.has(renamed));
});

test("recognizes arXiv versions as the same paper even without a DOI", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, text: `<?xml version="1.0"?>
		<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Example preprint</title>
		<author><name>Ada Lovelace</name></author><summary>Abstract</summary>
		<published>2024-01-01T00:00:00Z</published></entry></feed>` });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	const page = {
		url: "https://arxiv.org/abs/2401.12345v1", html: "<html><head></head></html>",
		download: async () => new TextEncoder().encode("%PDF-1.7\nexample"),
	};
	const first = await importBrowserPaper(plugin, page);
	page.url = "https://arxiv.org/abs/2401.12345v2";
	const second = await importBrowserPaper(plugin, page);
	assert.equal(second.filePath, first.filePath);
	assert.equal(YAML.parse(files.get(first.filePath).split("---")[1]).arxiv_id, "2401.12345v1");
	assert.equal([...files.keys()].filter((p) => p.endsWith(".md")).length, 1);
});

test("never imports a DOI found only in references or conflicting primary identifiers", async () => {
	global.__notices = [];
	global.__requestUrl = async () => { throw new Error("Unexpected metadata request"); };
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	const page = { url: "https://publisher.example/paper", html: '<html><head></head><body>References: 10.1234/other</body></html>', download: async () => { throw new Error("Unexpected download"); } };
	assert.equal(await importBrowserPaper(plugin, page), null);
	page.html = '<html><head><meta name="citation_doi" content="10.1234/a"><meta name="citation_doi" content="10.1234/b"></head></html>';
	assert.equal(await importBrowserPaper(plugin, page), null);
	assert.equal(files.size, 0);
	assert.match(global.__notices.join(" "), /Multiple paper identifiers/);
});

test("does not overwrite an existing attachment", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	const existing = new TextEncoder().encode("%PDF-existing");
	files.set("Papers/Attachments/Lovelace_2024.pdf", existing);
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		download: async () => new TextEncoder().encode("%PDF-1.7\nnew"),
	};
	const result = await importBrowserPaper(plugin, page);
	assert.equal(result.pdfPath, "Papers/Attachments/Lovelace_2024 (1).pdf");
	assert.deepEqual(files.get("Papers/Attachments/Lovelace_2024.pdf"), existing);
});

test("opens the saved note when the attachment folder is invalid", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	plugin.settings.pdfFolder = "../outside";
	let opened = "";
	plugin.app.workspace.openLinkText = async (filePath) => { opened = filePath; };
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		download: async () => new TextEncoder().encode("%PDF-1.7\nnew"),
	};
	const result = await importBrowserPaper(plugin, page);
	assert.ok(files.has(result.filePath));
	assert.equal(opened, result.filePath);
	assert.equal(result.pdfPath, undefined);
	assert.match(global.__notices.join(" "), /Could not attach the PDF/);
});

test("rejects private-network PDF links and keeps the paper note", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="http://127.0.0.1/paper.pdf"></head></html>',
		download: async () => { throw new Error("Private network must not be requested"); },
	};
	const result = await importBrowserPaper(plugin, page);
	assert.equal(result.pdfPath, undefined);
	assert.ok(files.has(result.filePath));
	assert.match(global.__notices.join(" "), /Could not extract the PDF/);
});

test("uses the signed-in browser session for a same-origin publisher PDF", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		fetch: async (url, options) => {
			if (options.credentials !== "include" || options.mode !== "same-origin") return new Response("Not signed in", { status: 403 });
			if (url === "https://publisher.example/paper.pdf") return new Response(new TextEncoder().encode("%PDF-1.7\nprotected"));
			throw new Error("Unexpected URL");
		},
	};
	const result = await importBrowserPaper(plugin, page);
	assert.equal(result.pdfPath, "Papers/Attachments/Lovelace_2024.pdf");
	assert.ok(files.has(result.pdfPath));
});

test("does not request a cross-origin PDF and keeps the note", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	let crossOriginRequested = false;
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="https://cdn.example/paper.pdf"></head></html>',
		fetch: async (url) => {
			if (url.startsWith("https://cdn.example/")) crossOriginRequested = true;
			return new Response(new TextEncoder().encode("%PDF-1.7\nprotected"));
		},
	};
	const result = await importBrowserPaper(plugin, page);
	assert.equal(result.pdfPath, undefined);
	assert.ok(files.has(result.filePath));
	assert.equal(crossOriginRequested, false);
	assert.match(global.__notices.join(" "), /Could not extract the PDF: it is on another website/);
});

test("stops an oversized PDF stream and preserves the note", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	let cancelled = false;
	let chunks = 0;
	const megabyte = new Uint8Array(1024 * 1024);
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		fetch: async () => ({ ok: true, headers: new Headers({ "Content-Type": "application/pdf" }), body: { getReader: () => ({
			read: async () => { chunks++; return { done: false, value: megabyte }; },
			cancel: async () => { cancelled = true; },
		}) } }),
	};
	const result = await importBrowserPaper(plugin, page);
	assert.ok(files.has(result.filePath));
	assert.equal(result.pdfPath, undefined);
	assert.equal(chunks, 51);
	assert.equal(cancelled, true);
});

test("aborts an in-flight PDF download when the plugin unloads", async () => {
	global.__notices = [];
	global.__requestUrl = async () => ({ status: 200, json: { message: {
		title: ["Example paper"], author: [{ given: "Ada", family: "Lovelace" }],
		"published-online": { "date-parts": [[2024]] },
	} } });
	const { WebViewerImporter, PaperIndex } = await loadAction();
	const { plugin, files, importBrowserPaper } = makePlugin(PaperIndex, WebViewerImporter);
	let downloadStarted;
	let aborted = false;
	const started = new Promise((resolve) => { downloadStarted = resolve; });
	const page = {
		url: "https://publisher.example/paper",
		html: '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>',
		fetch: async (_url, options) => new Promise((_resolve, reject) => {
			options.signal.addEventListener("abort", () => { aborted = true; reject(new Error("Aborted")); });
			downloadStarted();
		}),
		afterStart: async (importer) => { await started; importer.dispose(); },
	};
	const result = await importBrowserPaper(plugin, page);
	assert.ok(files.has(result.filePath));
	assert.equal(result.pdfPath, undefined);
	assert.equal(aborted, true);
});
