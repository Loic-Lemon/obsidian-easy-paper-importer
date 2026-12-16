const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac, createHash, webcrypto } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const Module = require("node:module");
const esbuild = require("esbuild");
const { JSDOM } = require("jsdom");
const vm = require("node:vm");

let exportsPromise;
function load() {
	return exportsPromise ??= (async () => {
		const result = await esbuild.build({ stdin: {
			contents: 'export * from "./src/publishers"; export * from "./firefox-extension/src/sites"; export * from "./firefox-extension/src/client"; export * from "./firefox-extension/src/pdf"; export * from "./firefox-extension/src/page"; export * from "./src/page-metadata"; export * from "./src/paper-detection";',
			resolveDir: process.cwd(), loader: "ts",
		}, bundle: true, platform: "node", format: "cjs", write: false });
		const compiled = new Module(path.join(process.cwd(), "tests", "extension-test-bundle.cjs"), module);
		compiled.filename = path.join(process.cwd(), "tests", "extension-test-bundle.cjs");
		compiled.paths = module.paths; compiled._compile(result.outputFiles[0].text, compiled.filename);
		return compiled.exports;
	})();
}

test("publisher permissions and extraction exclude login credentials and unrelated pages", async () => {
	const { extractPaperMetadata, detectPaper, publisherForPage, isArticlePage, approvedPdfUrl, PUBLISHER_ORIGINS } = await load();
	const dom = new JSDOM(`<head>
		<meta name="citation_doi" content="10.1234/example">
		<meta name="citation_pdf_url" content="https://www.nature.com/articles/example.pdf?temporary=pdf-link-only">
		<meta name="csrf-token" content="SECRET_CSRF">
		<meta name="authorization" content="SECRET_AUTH">
		<script>window.account = 'SECRET_ACCOUNT';</script>
	</head><body><input type="password" value="SECRET_PASSWORD"><p>SECRET_ACCOUNT</p></body>`, { url: "https://www.nature.com/articles/example" });
	global.DOMParser = dom.window.DOMParser;
	try {
		const metadata = extractPaperMetadata(dom.window.document);
		assert.doesNotMatch(metadata, /SECRET_|script|password|csrf|authorization|account/i);
		const detected = detectPaper(dom.window.location.href, metadata);
		assert.equal(detected.identifier, "10.1234/example");
		assert.deepEqual(detected.pdfUrls, ["https://www.nature.com/articles/example.pdf?temporary=pdf-link-only"]);
		assert.equal(publisherForPage("https://www.nature.com.evil.example/articles/a"), undefined);
		assert.equal(isArticlePage("https://pmc.ncbi.nlm.nih.gov/articles/PMC9095895/"), true);
		assert.equal(approvedPdfUrl("https://pmc.ncbi.nlm.nih.gov/articles/PMC9095895/pdf/main.pdf", "https://pmc.ncbi.nlm.nih.gov/articles/PMC9095895/"), true);
		assert.equal(publisherForPage("https://user:pass@www.nature.com/articles/a"), undefined);
		assert.equal(approvedPdfUrl("http://127.0.0.1/paper.pdf", dom.window.location.href), false);
		assert.equal(approvedPdfUrl("https://arxiv.org/pdf/2401.00001", dom.window.location.href), false);
		assert.equal(approvedPdfUrl("https://media.nature.com/paper.pdf", dom.window.location.href), true);
		const manifest = JSON.parse(await fs.readFile("firefox-extension/manifest.json", "utf8"));
		assert.deepEqual(manifest.permissions, ["storage", "clipboardWrite", "activeTab", "scripting"]);
		assert.ok(!JSON.stringify(manifest).includes("<all_urls>"));
		for (const origin of PUBLISHER_ORIGINS) assert.ok(manifest.host_permissions.includes(origin), origin);
	} finally { dom.window.close(); }
});

test("IEEE embedded metadata identifies only the current article and exports only its DOI", async () => {
	const { extractPaperMetadata, detectPaper, PAPER_METADATA_SCRIPT } = await load();
	const url = "https://ieeexplore.ieee.org/abstract/document/11644970";
	const dom = new JSDOM("<head></head><body></body>", { url, runScripts: "outside-only" });
	global.DOMParser = dom.window.DOMParser;
	try {
		const script = dom.window.document.createElement("script");
		script.textContent = 'window.before = {}; xplGlobal.document.metadata=' + JSON.stringify({
			articleNumber: "11644970", doi: "10.1109/TEST.2026.1234567",
			title: 'Escaped " title with }; braces', userInfo: { token: "SECRET_ACCOUNT" },
			references: [{ doi: "10.1109/WRONG.123" }],
		}) + '; window.after = {};';
		dom.window.document.body.appendChild(script);
		const metadata = extractPaperMetadata(dom.window.document);
		assert.equal(detectPaper(url, metadata).identifier, "10.1109/TEST.2026.1234567");
		assert.doesNotMatch(metadata, /SECRET_|WRONG|script|userInfo/);
		assert.equal(dom.window.eval(PAPER_METADATA_SCRIPT), metadata);
		script.textContent = 'xplGlobal.document.metadata={"articleNumber":"999","doi":"10.1109/WRONG.123"};';
		assert.equal(detectPaper(url, extractPaperMetadata(dom.window.document)).status, "not-found");
		script.textContent = 'xplGlobal.document.metadata={"doi": executeUntrustedCode()};';
		assert.equal(detectPaper(url, extractPaperMetadata(dom.window.document)).status, "not-found");
	} finally { dom.window.close(); }
});

test("publisher PDF fallback matches the current article, not a cited paper", async () => {
	const { publisherPdfLinks } = await load();
	const dom = new JSDOM('<a href="/articles/related.pdf">Related PDF</a><a href="/articles/current.pdf?download=1">Current PDF</a>');
	try {
		assert.deepEqual(publisherPdfLinks(dom.window.document, "https://www.nature.com/articles/current"), [
			"https://www.nature.com/articles/current.pdf?download=1", "https://www.nature.com/articles/current.pdf",
		]);
		assert.deepEqual(publisherPdfLinks(dom.window.document, "https://ieeexplore.ieee.org/document/12345"), ["https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=12345"]);
	} finally { dom.window.close(); }
});

test("captured controls reject changed URLs or metadata before starting an import", async () => {
	const { currentPaperIdentifier, extractPaperMetadata, detectPaper } = await load();
	const url = "https://www.nature.com/articles/first";
	const dom = new JSDOM('<meta name="citation_doi" content="10.1234/first">', { url });
	global.DOMParser = dom.window.DOMParser;
	try {
		const initial = detectPaper(url, extractPaperMetadata(dom.window.document));
		assert.equal(currentPaperIdentifier(dom.window.document, url, initial, ""), "10.1234/first");
		dom.window.document.querySelector("meta").content = "10.1234/second";
		assert.throws(() => currentPaperIdentifier(dom.window.document, url, initial, ""), /metadata changed/);
		dom.window.document.querySelector("meta").content = "10.1234/first";
		dom.reconfigure({ url: "https://www.nature.com/articles/second" });
		assert.throws(() => currentPaperIdentifier(dom.window.document, url, initial, ""), /page changed/);
	} finally { dom.window.close(); }
});

const config = { version: 1, vault: "Research", vaultKey: "a".repeat(32), port: 27124, secret: "b".repeat(64) };
const mac = (text) => createHmac("sha256", Buffer.from(config.secret, "hex")).update(text).digest("hex");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("client proves receiver identity, signs payloads, and verifies response integrity without sending its secret", async () => {
	const { CompanionClient } = await load();
	const originalFetch = global.fetch; global.crypto ??= webcrypto;
	const sent = [];
	global.fetch = async (url, options) => {
		const parsed = new URL(url);
		assert.equal(parsed.origin, "http://127.0.0.1:27124");
		assert.equal(options.credentials, "omit");
		if (parsed.pathname === "/v1/challenge") {
			const nonce = parsed.searchParams.get("nonce");
			return Response.json({ version: 1, vaultKey: config.vaultKey, proof: mac(`server\n${nonce}\n${config.vaultKey}`) });
		}
		const bytes = Buffer.from(options.body);
		sent.push(bytes.toString());
		const headers = options.headers;
		assert.equal(headers["X-Epi-Proof"], mac(`${headers["X-Epi-Time"]}\n${headers["X-Epi-Nonce"]}\nPOST\n${parsed.pathname}\n${digest(bytes)}`));
		assert.doesNotMatch(JSON.stringify(options), new RegExp(config.secret));
		const result = Buffer.from(JSON.stringify({ jobId: "c".repeat(32), pdfStatus: "needed" }));
		return new Response(result, { headers: { "X-Epi-Proof": mac(`response\n${headers["X-Epi-Nonce"]}\n200\n${digest(result)}`) } });
	};
	try {
		const client = new CompanionClient(config);
		await client.probe();
		assert.equal((await client.post("/v1/import", { requestId: "c".repeat(32), identifier: "10.1234/example" })).pdfStatus, "needed");
		assert.deepEqual(sent.map(JSON.parse), [{ requestId: "c".repeat(32), identifier: "10.1234/example" }]);
	} finally { global.fetch = originalFetch; }
});

test("client rejects an impostor receiver before transferring paper data and rejects unsigned replies", async () => {
	const { CompanionClient, PairingError } = await load();
	const originalFetch = global.fetch;
	const requests = [];
	global.fetch = async (url) => { requests.push(url); return Response.json({ version: 1, vaultKey: config.vaultKey, proof: "0".repeat(64) }); };
	try {
		await assert.rejects(new CompanionClient(config).probe(), PairingError);
		assert.equal(requests.length, 1);
		assert.ok(requests[0].includes("/v1/challenge?nonce="));
		global.fetch = async () => Response.json({ bibtex: "tampered" });
		await assert.rejects(new CompanionClient(config).post("/v1/bibtex", { identifier: "10.1234/example" }), PairingError);
	} finally { global.fetch = originalFetch; }
});

test("client recovers an import after a lost response using a freshly signed read-only request", async () => {
	const { CompanionClient, ImportUncertain } = await load();
	const originalFetch = global.fetch; global.crypto ??= webcrypto;
	const routes = [];
	global.fetch = async (url, options) => {
		const parsed = new URL(url); const headers = options.headers; const bytes = Buffer.from(options.body);
		routes.push(parsed.pathname);
		assert.equal(headers["X-Epi-Proof"], mac(`${headers["X-Epi-Time"]}\n${headers["X-Epi-Nonce"]}\nPOST\n${parsed.pathname}\n${digest(bytes)}`));
		if (parsed.pathname === "/v1/import") throw new TypeError("response lost");
		const body = Buffer.from(JSON.stringify({ jobId: "d".repeat(32), title: "Paper", filePath: "Papers/paper.md", existing: false, pdfStatus: "needed" }));
		return new Response(body, { headers: { "X-Epi-Proof": mac(`response\n${headers["X-Epi-Nonce"]}\n200\n${digest(body)}`) } });
	};
	try {
		const value = await new CompanionClient(config).import("d".repeat(32), "10.1234/example");
		assert.equal(value.jobId, "d".repeat(32));
		assert.deepEqual(routes, ["/v1/import", `/v1/recover/${"d".repeat(32)}`]);
		global.fetch = async (url, options) => {
			const parsed = new URL(url); const headers = options.headers; const body = Buffer.from(JSON.stringify({ jobId: parsed.pathname === "/v1/import" ? "d".repeat(32) : "e".repeat(32) }));
			if (parsed.pathname === "/v1/import") throw new TypeError("response lost");
			return new Response(body, { headers: { "X-Epi-Proof": mac(`response\n${headers["X-Epi-Nonce"]}\n200\n${digest(body)}`) } });
		};
		await assert.rejects(new CompanionClient(config).import("d".repeat(32), "10.1234/example"), ImportUncertain);
		let seen = [];
		global.fetch = async (url, options) => {
			const parsed = new URL(url); const headers = options.headers; seen.push(parsed.pathname);
			const body = Buffer.from(JSON.stringify(parsed.pathname === "/v1/import" ? { jobId: "e".repeat(32) } : { jobId: "d".repeat(32), title: "P", filePath: "P.md", existing: false, pdfStatus: "saved" }));
			return new Response(body, { status: parsed.pathname === "/v1/import" ? 503 : 200, headers: { "X-Epi-Proof": mac(`response\n${headers["X-Epi-Nonce"]}\n${parsed.pathname === "/v1/import" ? 503 : 200}\n${digest(body)}`) } });
		};
		assert.equal((await new CompanionClient(config).import("d".repeat(32), "10.1234/example")).jobId, "d".repeat(32));
		assert.deepEqual(seen, ["/v1/import", `/v1/recover/${"d".repeat(32)}`]);
		seen = [];
		global.fetch = async (url, options) => {
			const parsed = new URL(url); seen.push(parsed.pathname); const headers = options.headers; const body = Buffer.from(JSON.stringify({ error: "Bad request" }));
			return new Response(body, { status: 400, headers: { "X-Epi-Proof": mac(`response\n${headers["X-Epi-Nonce"]}\n400\n${digest(body)}`) } });
		};
		await assert.rejects(new CompanionClient(config).import("d".repeat(32), "10.1234/example"), /Bad request/);
		assert.deepEqual(seen, ["/v1/import"]);
		global.fetch = async () => new Response("{}", { status: 400, headers: { "X-Epi-Proof": "0".repeat(64) } });
		await assert.rejects(new CompanionClient(config).import("d".repeat(32), "10.1234/example"), ImportUncertain);
	} finally { global.fetch = originalFetch; }
});

function pdfResponse(bytes, url, options = {}) {
	const response = new Response(bytes, options);
	Object.defineProperty(response, "url", { value: url });
	return response;
}

test("PDF transfer uses the original browser session and bounded binary chunks", async () => {
	const { transferPdf } = await load();
	const originalFetch = global.fetch; const originalLocation = global.location;
	const page = "https://arxiv.org/abs/2401.00001";
	global.location = { href: page };
	const bytes = new Uint8Array(2 * 1024 * 1024 + 9); bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
	global.fetch = async (url, options) => {
		assert.equal(options.credentials, "include"); assert.equal(options.mode, "same-origin");
		assert.equal(options.headers, undefined);
		return pdfResponse(bytes, url);
	};
	const uploaded = [];
	try {
		await transferPdf(["https://arxiv.org/pdf/2401.00001"], page, async (chunk, offset) => { uploaded.push({ offset, bytes: chunk }); }, new AbortController().signal);
		assert.deepEqual(uploaded.map((chunk) => chunk.offset), [0, 1024 * 1024, 2 * 1024 * 1024]);
		assert.ok(uploaded.every((chunk) => chunk.bytes.length <= 1024 * 1024));
		assert.equal(uploaded.reduce((sum, chunk) => sum + chunk.bytes.length, 0), bytes.length);
	} finally { global.fetch = originalFetch; global.location = originalLocation; }
});

test("login HTML, unapproved hosts, and oversized PDFs never reach the receiver", async () => {
	const { transferPdf } = await load();
	const originalFetch = global.fetch; const originalLocation = global.location;
	const page = "https://www.nature.com/articles/example";
	global.location = { href: page };
	let requests = 0; let uploads = 0;
	global.fetch = async (url) => { requests++; return pdfResponse('<html><input type="password" value="SECRET_LOGIN"></html>', url); };
	try {
		await assert.rejects(transferPdf(["http://127.0.0.1/secret", "https://www.nature.com/articles/example.pdf"], page, async () => { uploads++; }, new AbortController().signal), /PDF unavailable/);
		assert.equal(requests, 1); assert.equal(uploads, 0);
		global.fetch = async (url) => pdfResponse("%PDF-", url, { headers: { "Content-Length": String(51 * 1024 * 1024) } });
		await assert.rejects(transferPdf(["https://www.nature.com/articles/example.pdf"], page, async () => { uploads++; }, new AbortController().signal), /50 MB/);
		assert.equal(uploads, 0);
	} finally { global.fetch = originalFetch; global.location = originalLocation; }
});

test("manual PDF upload validates the file and sends bounded chunks", async () => {
	const { uploadPdfBytes, validPdfBytes } = await load();
	const signal = new AbortController().signal;
	assert.equal(validPdfBytes(new Uint8Array(0)), false);
	assert.equal(validPdfBytes(new TextEncoder().encode("<html>not a pdf</html>")), false);
	const bytes = new Uint8Array(2 * 1024 * 1024 + 9); bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
	assert.equal(validPdfBytes(bytes), true);
	const uploaded = [];
	await uploadPdfBytes(bytes, async (chunk, offset) => { uploaded.push({ offset, bytes: chunk }); }, signal);
	assert.deepEqual(uploaded.map((chunk) => chunk.offset), [0, 1024 * 1024, 2 * 1024 * 1024]);
	assert.ok(uploaded.every((chunk) => chunk.bytes.length <= 1024 * 1024));
	assert.equal(uploaded.reduce((sum, chunk) => sum + chunk.bytes.length, 0), bytes.length);
	const aborted = new AbortController(); aborted.abort();
	await assert.rejects(uploadPdfBytes(bytes, async () => {}, aborted.signal), /cancelled/);
});

test("HTML with a misleading PDF marker never uploads credential sentinels", async () => {
	const { transferPdf } = await load();
	const originalFetch = global.fetch; const originalLocation = global.location;
	const page = "https://www.nature.com/articles/example";
	global.location = { href: page };
	const uploaded = [];
	try {
		for (const type of ["text/html", "application/xhtml+xml", "application/octet-stream"]) {
			global.fetch = async (url) => pdfResponse('<!doctype html><!-- %PDF-1.7 --><input type="password" value="FAKE_CREDENTIAL_SENTINEL">', url, { headers: { "Content-Type": type } });
			await assert.rejects(transferPdf(["https://www.nature.com/articles/example.pdf"], page, async (bytes) => uploaded.push(bytes), new AbortController().signal), /PDF unavailable/);
		}
		// An HTML response remains forbidden even if its first line resembles a PDF header.
		global.fetch = async (url) => pdfResponse('%PDF-1.7\n<input type="password" value="FAKE_CREDENTIAL_SENTINEL">', url, { headers: { "Content-Type": "text/html" } });
		await assert.rejects(transferPdf(["https://www.nature.com/articles/example.pdf"], page, async (bytes) => uploaded.push(bytes), new AbortController().signal), /PDF unavailable/);
		assert.deepEqual(uploaded, []);
	} finally { global.fetch = originalFetch; global.location = originalLocation; }
});

test("floating controls reject synthetic clicks and recover when citation metadata arrives", async () => {
	const result = await esbuild.build({ entryPoints: ["firefox-extension/src/content.ts"], bundle: true, format: "iife", write: false, loader: { ".css": "text" } });
	const dom = new JSDOM("<head></head><body></body>", { url: "https://ieeexplore.ieee.org/abstract/document/11644970", runScripts: "outside-only" });
	const shadows = [];
	const attach = dom.window.Element.prototype.attachShadow;
	dom.window.Element.prototype.attachShadow = function (options) { const shadow = attach.call(this, options); shadows.push(shadow); return shadow; };
	let sends = 0;
	dom.window.browser = { runtime: { sendMessage: async () => { sends++; return {}; } } };
	try {
		dom.window.eval(result.outputFiles[0].text);
		assert.equal(shadows.length, 1);
		assert.equal(shadows[0].querySelector(".panel").classList.contains("imported"), false);
		assert.equal(shadows[0].querySelector("h2").textContent, "Paper detected");
		for (const button of shadows[0].querySelectorAll("button")) button.click();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(sends, 0);
		const meta = dom.window.document.createElement("script");
		meta.textContent = 'xplGlobal.document.metadata={"articleNumber":"11644970","doi":"10.1234/example"};';
		dom.window.document.body.appendChild(meta);
		await new Promise((resolve) => setTimeout(resolve, 350));
		assert.equal(shadows.length, 2);
		assert.equal(shadows[1].querySelector("input").hidden, true);
		dom.window.dispatchEvent(new dom.window.PageTransitionEvent("pagehide"));
		assert.equal(dom.window.document.querySelector("aside"), null);
		dom.window.dispatchEvent(new dom.window.PageTransitionEvent("pageshow"));
		await new Promise((resolve) => setTimeout(resolve, 350));
		assert.ok(dom.window.document.querySelector("aside"));
	} finally { dom.window.close(); }
});

test("background cancels server jobs on navigation and tab closure before allowing another import", async () => {
	const calls = [];
	let serial = 0;
	let loseBeginResponse = false;
	class Client {
		config = config;
		async probe() {}
		async import(id, identifier) { if (loseBeginResponse) throw new globalThis.__uncertain(); return this.post("/v1/import", { requestId: id, identifier }); }
		async post(route) {
			calls.push(route);
			if (route === "/v1/import" && loseBeginResponse) throw new Error("Begin response lost.");
			const jobId = (++serial).toString(16).padStart(32, "0");
			return { jobId, title: "Paper", filePath: "Papers/paper.md", existing: false, pdfStatus: route.startsWith("/v1/cancel/") ? "failed" : "needed" };
		}
	}
	let listener; let updated; let removed;
	const url = "https://arxiv.org/abs/2401.00001";
	const runtimeId = "test-extension";
	const mock = {
		runtime: {
			id: runtimeId, getURL: (value) => `moz-extension://test/${value}`,
			onMessage: { addListener: (value) => { listener = value; } },
			onInstalled: { addListener() {} }, openOptionsPage: async () => {},
		},
		storage: { local: { get: async () => ({ companion: config }) } },
		tabs: { get: async () => ({ id: 7, url }), onUpdated: { addListener: (value) => { updated = value; } }, onRemoved: { addListener: (value) => { removed = value; } } },
		permissions: { contains: async () => true, onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
	};
	const built = await esbuild.build({ entryPoints: ["firefox-extension/src/background.ts"], bundle: true, format: "iife", write: false, plugins: [{
		name: "client-test-boundary", setup(build) {
			build.onResolve({ filter: /^\.\/client$/ }, () => ({ path: "client", namespace: "test" }));
		build.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: "export const CompanionClient = globalThis.__client; export class ConnectionUnavailable extends Error {} export class ImportUncertain extends Error {} export function requestId() { return 'c'.repeat(32); }", loader: "js" }));
		},
	}] });
	vm.runInNewContext(built.outputFiles[0].text, { browser: mock, __client: Client, __uncertain: class extends Error {}, URL, URLSearchParams, setTimeout, clearTimeout, ArrayBuffer, Uint8Array });
	const sender = { id: runtimeId, url, tab: { id: 7, url }, frameId: 0, documentId: "first" };
	let result = await listener({ type: "begin", identifier: "2401.00001" }, sender);
	assert.equal(result.pdfStatus, "needed");
	updated(7, { status: "loading" });
	await new Promise(setImmediate);
	assert.ok(calls.some((route) => route === `/v1/cancel/${result.jobId}`));
	result = await listener({ type: "begin", identifier: "2401.00001" }, { ...sender, documentId: "second" });
	assert.equal(result.pdfStatus, "needed");
	removed(7);
	await new Promise(setImmediate);
	assert.ok(calls.some((route) => route === `/v1/cancel/${result.jobId}`));
	const stale = await listener({ type: "complete", jobId: result.jobId }, { ...sender, documentId: "second" });
	assert.match(stale.error, /Import expired/);
	loseBeginResponse = true;
	const lost = await listener({ type: "begin", identifier: "2401.00001" }, sender);
	assert.ok(lost.error);
	assert.ok(calls.includes(`/v1/cancel/${"c".repeat(32)}`));
});

test("failed PDF status offers manual upload in the panel and saves the selected file", async () => {
	const built = await esbuild.build({ entryPoints: ["firefox-extension/src/content.ts"], bundle: true, format: "iife", write: false, loader: { ".css": "text" } });
	const dom = new JSDOM('<meta name="citation_doi" content="10.1234/example">', { url: "https://www.nature.com/articles/example", runScripts: "outside-only" });
	let shadow;
	const attach = dom.window.Element.prototype.attachShadow;
	dom.window.Element.prototype.attachShadow = function (options) { return shadow = attach.call(this, options); };
	const sent = [];
	const jobId = "a".repeat(32);
	dom.window.browser = { runtime: { sendMessage: async message => {
		sent.push(message);
		if (message.type === "status") return { existing: true, jobId, pdfStatus: "failed" };
		if (message.type === "begin") return { jobId: "b".repeat(32), pdfStatus: "needed" };
		if (message.type === "chunk") return { offset: message.offset + message.bytes.byteLength };
		if (message.type === "complete") return { jobId: "b".repeat(32), pdfStatus: "saved" };
		return {};
	} } };
	try {
		dom.window.eval(built.outputFiles[0].text);
		await new Promise(setImmediate);
		const upload = shadow.querySelector("button.upload");
		assert.equal(upload.hidden, false);
		assert.equal(shadow.querySelector(".panel").classList.contains("upload-available"), true);
		for (const button of shadow.querySelectorAll("button")) button.click();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.deepEqual(sent.map(message => message.type), ["status"]);
		const input = shadow.querySelector('input[type="file"]');
		const file = new dom.window.File([new TextEncoder().encode("%PDF-1.7\ncontent")], "paper.pdf", { type: "application/pdf" });
		Object.defineProperty(input, "files", { configurable: true, value: [file] });
		input.dispatchEvent(new dom.window.Event("change"));
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.deepEqual(sent.map(message => message.type), ["status", "begin", "chunk", "complete"]);
		assert.equal(sent[1].identifier, "10.1234/example");
		assert.equal(shadow.querySelector("button.upload").hidden, true);
		assert.equal(shadow.querySelector(".panel").classList.contains("upload-available"), false);
		assert.equal(shadow.querySelector(".status").textContent, "Note and PDF saved.");
	} finally { dom.window.close(); }
});

test("fresh page restores already imported status without starting an import", async () => {
	const built = await esbuild.build({ entryPoints: ["firefox-extension/src/content.ts"], bundle: true, format: "iife", write: false, loader: { ".css": "text" } });
	for (let refresh = 0; refresh < 2; refresh++) {
		const dom = new JSDOM('<meta name="citation_doi" content="10.1234/example">', { url: "https://www.nature.com/articles/example", runScripts: "outside-only" });
		let shadow;
		const attach = dom.window.Element.prototype.attachShadow;
		dom.window.Element.prototype.attachShadow = function (options) { return shadow = attach.call(this, options); };
		const messages = [];
		dom.window.browser = { runtime: { sendMessage: async message => {
			messages.push(message);
			return { existing: true, jobId: "a".repeat(32), pdfStatus: "saved" };
		} } };
		try {
			dom.window.eval(built.outputFiles[0].text);
			await new Promise(setImmediate);
			assert.equal(shadow.querySelector("button").textContent, "Retry import");
			assert.equal(shadow.querySelector(".panel").classList.contains("imported"), true);
			assert.equal(shadow.querySelector("h2").textContent, "Paper imported");
			assert.equal(shadow.querySelector(".tick").textContent, "✓");
			assert.deepEqual(messages.map(message => message.type), ["status"]);
			assert.equal(shadow.querySelectorAll("button")[2].hidden, false);
		} finally { dom.window.close(); }
	}
});

test("custom site policy requires a saved exact hostname and live permission", async () => {
	const { customHost, authorizedSite, reconcileSites } = await load();
	for (const url of ["http://papers.example.org/a", "https://user:password@papers.example.org/", "https://papers.example.org:8443/", "https://127.0.0.1/", "https://localhost/", "https://host.local/"]) assert.equal(customHost(url), null, url);
	assert.equal(customHost("https://papers.example.org/article"), "papers.example.org");
	const previous = global.browser;
	const registrations = [{ id: "custom-site-stale.example.org" }];
	const grants = new Set(["https://papers.example.org/*"]);
	global.browser = {
		storage: { local: { get: async () => ({ customSites: ["papers.example.org", "bad/host", "www.mdpi.com"] }) } },
		permissions: { contains: async ({ origins }) => grants.has(origins[0]) },
		scripting: {
			getRegisteredContentScripts: async () => [...registrations],
			unregisterContentScripts: async ({ ids }) => { for (const id of ids) registrations.splice(registrations.findIndex(item => item.id === id), 1); },
			registerContentScripts: async scripts => registrations.push(...scripts),
		},
	};
	try {
		assert.equal(await authorizedSite("https://papers.example.org/a"), true);
		assert.equal(await authorizedSite("https://sub.papers.example.org/a"), false);
		await reconcileSites(); await reconcileSites();
		assert.deepEqual(registrations.map(item => item.id), ["custom-site-papers.example.org"]);
		grants.clear();
		assert.equal(await authorizedSite("https://papers.example.org/a"), false);
		await reconcileSites(); assert.deepEqual(registrations, []);
	} finally { global.browser = previous; }
});

test("custom PDFs are restricted to the current origin and reject redirects", async () => {
	const { transferPdf } = await load();
	const originalFetch = global.fetch; const originalLocation = global.location;
	const page = "https://papers.example.org/article";
	global.location = { href: page };
	const calls = [];
	global.fetch = async (url, options) => { calls.push([url, options.redirect]); return pdfResponse("%PDF-1.7\ncontent", url); };
	try {
		await transferPdf(["https://cdn.example.org/paper.pdf", "https://papers.example.org/paper.pdf"], page, async () => {}, new AbortController().signal);
		assert.deepEqual(calls, [["https://papers.example.org/paper.pdf", "error"]]);
	} finally { global.fetch = originalFetch; global.location = originalLocation; }
});

test("custom controls require authorization and manual entry is explicit", async () => {
	const result = await esbuild.build({ entryPoints: ["firefox-extension/src/content.ts"], bundle: true, format: "iife", write: false, loader: { ".css": "text" } });
	const url = "https://papers.example.org/article";
	const dom = new JSDOM("<head></head><body></body>", { url, runScripts: "outside-only" });
	let listener; let enabled = true;
	dom.window.browser = { runtime: {
		id: "extension", getURL: path => `moz-extension://id/${path}`,
		onMessage: { addListener: handler => { listener = handler; } },
		sendMessage: async message => message.type === "site-check" ? (enabled ? { enabled: true } : { error: "Access revoked" }) : {},
	} };
	try {
		dom.window.eval(result.outputFiles[0].text); await new Promise(setImmediate);
		assert.equal(dom.window.document.querySelector("aside"), null);
		await listener({ type: "manual-entry", pageUrl: url }, { id: "extension", url: "moz-extension://id/popup.html" });
		assert.ok(dom.window.document.querySelector("aside"));
		enabled = false;
		await listener({ type: "site-refresh" }, { id: "extension" });
		assert.equal(dom.window.document.querySelector("aside"), null);
	} finally { dom.window.close(); }
});

test("background authorizes site management only from the extension and rejects stale tabs", async () => {
	const built = await esbuild.build({ entryPoints: ["firefox-extension/src/background.ts"], bundle: true, format: "iife", write: false });
	let listener; let removedPermission; let tabUrl = "https://papers.example.org/article";
	let sites = []; let scripts = []; let injected = 0;
	const grants = new Set(["https://papers.example.org/*"]);
	const mock = {
		runtime: { id: "extension", getURL: path => `moz-extension://id/${path}`, onMessage: { addListener: fn => { listener = fn; } }, onInstalled: { addListener() {} } },
		storage: { local: { get: async () => ({ customSites: sites }), set: async data => { sites = data.customSites; } } },
		permissions: {
			contains: async ({ origins }) => grants.has(origins[0]),
			remove: async ({ origins }) => { grants.delete(origins[0]); return true; },
			onAdded: { addListener() {} }, onRemoved: { addListener: fn => { removedPermission = fn; } },
		},
		scripting: {
			getRegisteredContentScripts: async () => scripts,
			registerContentScripts: async values => { scripts = [...scripts, ...values]; },
			unregisterContentScripts: async ({ ids }) => { scripts = scripts.filter(item => !ids.includes(item.id)); },
			executeScript: async () => { injected++; },
		},
		tabs: {
			get: async () => ({ id: 3, url: tabUrl }), query: async () => [], sendMessage: async () => { throw new Error("No content script"); },
			onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
		},
	};
	vm.runInNewContext(built.outputFiles[0].text, { browser: mock, URL, URLSearchParams, setTimeout, clearTimeout, ArrayBuffer, Uint8Array, TextEncoder, TextDecoder });
	const popup = { id: "extension", url: "moz-extension://id/popup.html" };
	const add = { type: "site-add", host: "papers.example.org", tabId: 3, pageUrl: tabUrl };
	const forged = await listener(add, { id: "extension", url: tabUrl, frameId: 0, tab: { id: 3 } });
	assert.ok(forged.error);
	tabUrl = "https://other.example.org/article";
	assert.match((await listener(add, popup)).error, /page changed/i);
	assert.deepEqual(sites, []);
	tabUrl = add.pageUrl;
	assert.equal((await listener(add, popup)).error, undefined);
	assert.deepEqual(Array.from(sites), ["papers.example.org"]);
	assert.equal(injected, 1);
	const sender = { id: "extension", url: tabUrl, frameId: 0, tab: { id: 3 } };
	assert.equal((await listener({ type: "site-check" }, sender)).enabled, true);
	grants.clear(); removedPermission({ origins: ["https://papers.example.org/*"] });
	assert.ok((await listener({ type: "site-check" }, sender)).error);
});
