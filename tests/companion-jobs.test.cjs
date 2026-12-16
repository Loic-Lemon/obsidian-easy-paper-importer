const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const esbuild = require("esbuild");

async function load() {
	const result = await esbuild.build({ entryPoints: ["src/companion/jobs.ts"], bundle: true, platform: "node", format: "cjs", write: false });
	const filename = path.join(process.cwd(), "tests", "jobs-bundle.cjs");
	const bundled = new Module(filename, module);
	bundled.filename = filename;
	bundled._compile(result.outputFiles[0].text, bundled.filename);
	return bundled.exports.CompanionJobs;
}

const id = "a".repeat(32);
const otherId = "b".repeat(32);
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const pdf = new TextEncoder().encode("%PDF-1.7\nexample");

async function fixture(overrides = {}) {
	const CompanionJobs = await load();
	const calls = { prepare: 0, attach: 0, bytes: undefined };
	const operations = {
		prepare: async identifier => {
			calls.prepare++;
			return { filePath: "Papers/example.md", paper: { title: identifier }, existing: false, downloadPdfs: true };
		},
		attach: async (_prepared, bytes) => {
			calls.attach++;
			calls.bytes = bytes;
			return { filePath: "Papers/example.md", pdfPath: "Papers/Attachments/example.pdf" };
		},
		bibtex: async () => "@article{example}",
		...overrides,
	};
	const jobs = new CompanionJobs(operations);
	const post = (route, value) => jobs.handle("POST", route, encode(value));
	const begin = requestId => post("/v1/import", { requestId, identifier: "10.1234/example" });
	return { jobs, calls, post, begin };
}

test("imports, uploads binary chunks, and completes idempotently", async () => {
	const { jobs, calls, post, begin } = await fixture();
	assert.equal((await begin(id)).pdfStatus, "needed");
	await begin(id);
	assert.equal(calls.prepare, 1);
	assert.deepEqual(await jobs.handle("POST", `/v1/pdf/${id}/0`, pdf), { offset: pdf.length });
	assert.deepEqual(await jobs.handle("POST", `/v1/pdf/${id}/0`, pdf), { offset: pdf.length });
	assert.equal((await post(`/v1/complete/${id}`, {})).pdfStatus, "saved");
	assert.equal((await post(`/v1/complete/${id}`, {})).pdfStatus, "saved");
	assert.equal(calls.attach, 1);
	assert.deepEqual(calls.bytes, pdf);
	jobs.dispose();
});

test("rejects credential-bearing fields and invalid identifiers before metadata lookup", async () => {
	const { calls, post, begin } = await fixture();
	await assert.rejects(post("/v1/import", { requestId: id, identifier: "10.1234/example", cookie: "fake-login-sentinel" }), /Invalid import request/);
	await assert.rejects(post("/v1/bibtex", { identifier: "https://private.example/?token=fake-login-sentinel" }), /valid DOI/);
	assert.equal(calls.prepare, 0);
	await begin(id);
	await assert.rejects(post("/v1/import", { requestId: id, identifier: "10.1234/different" }), /another paper/);
});

test("rejects out-of-order and oversized chunks and bounds concurrent PDF memory", async () => {
	const { jobs, begin } = await fixture();
	await begin(id);
	await begin(otherId);
	await assert.rejects(jobs.handle("POST", `/v1/pdf/${id}/1`, pdf), /offset changed/);
	await assert.rejects(jobs.handle("POST", `/v1/pdf/${id}/0`, new Uint8Array(1024 * 1024 + 1)), /50 MB/);
	await jobs.handle("POST", `/v1/pdf/${id}/0`, pdf);
	await assert.rejects(jobs.handle("POST", `/v1/pdf/${otherId}/0`, pdf), /Another PDF/);
	await assert.rejects(jobs.handle("POST", `/v1/pdf/${id}/52428800`, pdf), /50 MB/);
});

test("PDF failure preserves the note and releases upload state", async () => {
	const { jobs, post, begin } = await fixture({ attach: async () => { throw new Error("write failed"); } });
	await begin(id);
	await jobs.handle("POST", `/v1/pdf/${id}/0`, pdf);
	assert.equal((await post(`/v1/complete/${id}`, {})).pdfStatus, "failed");
	await begin(otherId);
	await jobs.handle("POST", `/v1/pdf/${otherId}/0`, pdf);
	const cancelled = await post(`/v1/cancel/${otherId}`, {});
	assert.equal(cancelled.filePath, "Papers/example.md");
	assert.equal(cancelled.pdfStatus, "failed");
});

test("existing attachments and disabled downloads need no upload", async () => {
	for (const prepared of [{ pdfPath: "existing.pdf", downloadPdfs: true }, { downloadPdfs: false }, { attachmentError: true, downloadPdfs: true }]) {
		const { jobs, begin, calls } = await fixture({ prepare: async () => ({ filePath: "Papers/example.md", paper: { title: "Paper" }, existing: true, ...prepared }) });
		const reply = await begin(id);
		assert.equal(reply.pdfStatus, prepared.pdfPath ? "saved" : prepared.attachmentError ? "failed" : "disabled");
		await assert.rejects(jobs.handle("POST", `/v1/pdf/${id}/0`, pdf), /does not need/);
		assert.equal(calls.attach, 0);
	}
});

test("unload during metadata lookup cancels the job", async () => {
	let resolve;
	const prepared = new Promise(done => { resolve = done; });
	const { jobs, begin } = await fixture({ prepare: () => prepared });
	const pending = begin(id);
	await new Promise(setImmediate);
	jobs.dispose();
	resolve({ filePath: "Papers/example.md", paper: { title: "Paper" }, downloadPdfs: true });
	await assert.rejects(pending, /cancelled/);
	await assert.rejects(begin(otherId), /closed/);
});

test("status checks are read-only and reflect missing or saved notes", async () => {
	let saved = null;
	const { calls, post } = await fixture({ status: identifier => {
		assert.equal(identifier, "10.1234/example");
		return saved;
	} });
	assert.equal(await post("/v1/status", { identifier: "10.1234/example" }), null);
	saved = { filePath: "Papers/example.md", title: "Example", existing: true, pdfStatus: "saved" };
	assert.deepEqual(await post("/v1/status", { identifier: "10.1234/example" }), saved);
	assert.equal(calls.prepare, 0);
	assert.equal(calls.attach, 0);
	await assert.rejects(post("/v1/status", { identifier: "invalid" }), /valid DOI/);
});

test("recovery returns only an existing job and never prepares an import", async () => {
	const { jobs, calls, begin } = await fixture();
	assert.equal(await jobs.handle("POST", `/v1/recover/${id}`, encode({})), null);
	assert.equal(calls.prepare, 0);
	const created = await begin(id);
	assert.deepEqual(await jobs.handle("POST", `/v1/recover/${id}`, encode({})), created);
	assert.equal(calls.prepare, 1);
	await assert.rejects(jobs.handle("POST", `/v1/recover/${"z".repeat(32)}`, encode({})), /Unknown request/);
	assert.equal(calls.prepare, 1);
});

test("recovery waits for preparation and never retries a failed write", async () => {
	let finish;
	let writes = 0;
	const gate = new Promise(resolve => { finish = resolve; });
	const { jobs, begin } = await fixture({ prepare: async () => {
		writes++;
		await gate;
		throw new Error("failure after note write");
	} });
	const original = begin(id);
	const recovery = jobs.handle("POST", `/v1/recover/${id}`, encode({}));
	finish();
	await assert.rejects(original, /failure after note write/);
	assert.equal(await recovery, null);
	assert.equal(writes, 1);
});
