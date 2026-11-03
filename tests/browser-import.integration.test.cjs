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
	setIcon(element) { element.appendChild(element.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg")); },
	Notice: class { constructor(message) { global.__notices.push(message); } },
	normalizePath: (value) => path.posix.normalize(value).replace(/^\.\/$/, ""),
	requestUrl: async (options) => global.__requestUrl(options),
};

async function loadAction() {
	const result = await esbuild.build({
		stdin: {
			contents: 'export { WebViewerImporter } from "./src/web-viewer"; export { FloatingPaperButton } from "./src/floating-import"; export { NoteBibtexButtons } from "./src/note-bibtex-buttons"; export { PaperIndex } from "./src/indexer";',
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
	const { WebViewerImporter, FloatingPaperButton, PaperIndex } = await loadAction();
	const { plugin, files } = makePlugin(PaperIndex, WebViewerImporter);
	const dom = new JSDOM('<div id="viewer"></div>', { url: "https://publisher.example/paper", runScripts: "outside-only" });
	let url = "https://publisher.example/paper";
	let html = '<html><head><meta name="citation_doi" content="10.1234/example"><meta name="citation_pdf_url" content="/paper.pdf"></head></html>';
	dom.window.fetch = async () => new Response(new TextEncoder().encode("%PDF-1.7\nexample"));
	const container = dom.window.document.getElementById("viewer");
	const webview = dom.window.document.createElement("webview");
	webview.getURL = () => url;
	webview.executeJavaScript = async (script) => script.startsWith("document.head") ? html : dom.window.eval(script);
	container.appendChild(webview);
	const view = { containerEl: container, webview, getViewType: () => "webviewer" };
	const leaf = { view };
	plugin.app.workspace.getLeavesOfType = () => [leaf];
	plugin.app.workspace.on = () => ({});
	plugin.app.workspace.onLayoutReady = (callback) => callback();
	let opened;
	const noteOpened = new Promise((resolve) => { opened = resolve; });
	plugin.app.workspace.openLinkText = async (filePath) => opened(filePath);
	plugin.registerEvent = () => {};
	plugin.register = () => {};
	const floating = new FloatingPaperButton(plugin, new WebViewerImporter(plugin));
	await new Promise(setImmediate);
	const button = container.querySelector(".easy-paper-import-button");
	assert.ok(button && !button.hidden);
	assert.match(button.textContent, /Import paper/);
	const bibtex = container.querySelector(".easy-paper-bibtex-button");
	assert.ok(bibtex && !bibtex.hidden);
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
	assert.match(button.textContent, /Already imported/);
	url = "https://publisher.example/search";
	html = "<html><head></head><body>Search</body></html>";
	webview.dispatchEvent(new dom.window.Event("did-start-loading"));
	webview.dispatchEvent(new dom.window.Event("did-navigate"));
	await new Promise(setImmediate);
	assert.equal(button.hidden, true);
	assert.equal(bibtex.hidden, true);
	floating.dispose();
	assert.equal(container.querySelector(".easy-paper-import-button"), null);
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
			includePdfField: true, confirmDuplicateImports: true, customProperties: [],
			bibtexDoiField: "doi", downloadPdfs: true, pdfFolder: "Papers/Attachments", embedPdf: false,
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
			executeJavaScript: async (script) => script.startsWith("document.head") ? page.html : browser.window.eval(script),
		};
		currentPlugin.app.workspace.getActiveViewOfType = () => ({ getViewType: () => "webviewer", webview });
		const importer = new WebViewerImporter(currentPlugin);
		const operation = importer.importCurrent();
		if (page.afterStart) await page.afterStart(importer);
		await operation;
		const filePath = [...files.keys()].find((entry) => entry.endsWith(".md"));
		if (!filePath) return null;
		const marker = files.get(filePath).match(/<!-- easy-paper-importer-pdf: ([^\r\n]+?) -->/);
		const pdfPath = marker ? decodeURIComponent(marker[1]) : undefined;
		return { filePath, pdfPath };
	};
	return { plugin, files, importBrowserPaper };
}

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
	assert.equal(YAML.parse(files.get(result.filePath).split("---")[1]).pdf, "[[Papers/Attachments/Lovelace_2024.pdf]]");
	assert.deepEqual(files.get(result.pdfPath), pdf);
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
	assert.equal(YAML.parse(files.get(result.filePath).split("---")[1]).pdf, undefined);
	plugin.settings.includePdfField = true;
	await importBrowserPaper(plugin, page);
	assert.equal(YAML.parse(files.get(result.filePath).split("---")[1]).pdf, `[[${result.pdfPath}]]`);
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
	await plugin.app.fileManager.processFrontMatter(new TFile(result.filePath), (frontmatter) => { frontmatter.pdf = "[[my-existing.pdf]]"; });
	await importBrowserPaper(plugin, page);
	assert.equal(YAML.parse(files.get(result.filePath).split("---")[1]).pdf, "[[my-existing.pdf]]");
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
		download: async () => new TextEncoder().encode("%PDF-new"),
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
		download: async () => new TextEncoder().encode("%PDF-new"),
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
		fetch: async () => ({ ok: true, body: { getReader: () => ({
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
