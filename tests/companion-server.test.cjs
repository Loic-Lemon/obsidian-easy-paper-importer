const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash, createHmac, randomBytes } = require("node:crypto");
const { createServer, request } = require("node:http");
const Module = require("node:module");
const path = require("node:path");
const esbuild = require("esbuild");

let receiver;
async function loadReceiver() {
	if (receiver) return receiver;
	const result = await esbuild.build({ entryPoints: ["src/companion/server.ts"], bundle: true,
		platform: "node", format: "cjs", write: false });
	const module = new Module(path.join(process.cwd(), "tests", "companion-receiver.cjs"));
	module.filename = module.id;
	module.paths = require.resolve.paths("esbuild");
	module._compile(result.outputFiles[0].text, module.filename);
	receiver = module.exports;
	return receiver;
}

async function freePort() {
	const server = createServer();
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const port = server.address().port;
	await new Promise(resolve => server.close(resolve));
	return port;
}

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const proof = (config, text) => createHmac("sha256", Buffer.from(config.secret, "hex")).update(text).digest("hex");
const ORIGIN = "moz-extension://12345678-1234-1234-1234-123456789abc";
const JOB = "b".repeat(32);

async function fixture(t, handle = async () => ({ ok: true })) {
	const config = { version: 1, vault: "Private vault name", vaultKey: "a".repeat(32), port: await freePort(), secret: randomBytes(32).toString("hex") };
	const { startCompanionServer, CompanionHttpError } = await loadReceiver();
	const server = await startCompanionServer({ config, handle });
	t.after(() => server.close());
	const base = `http://127.0.0.1:${config.port}`;
	function headers(route, body, time = String(Date.now()), nonce = randomBytes(16).toString("hex")) {
		return { "Content-Type": route.startsWith("/v1/pdf/") ? "application/octet-stream" : "application/json",
			"X-Epi-Time": time, "X-Epi-Nonce": nonce,
			"X-Epi-Proof": proof(config, `${time}\n${nonce}\nPOST\n${route}\n${hash(body)}`) };
	}
	return { config, server, base, headers, CompanionHttpError };
}

function send(base, route, { method = "POST", headers = {}, body = "", chunked = false } = {}) {
	return new Promise((resolve, reject) => {
		const req = request(`${base}${route}`, { method, headers }, response => {
			const chunks = [];
			response.on("data", chunk => chunks.push(chunk));
			response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
		});
		req.on("error", reject);
		req.on("socket", socket => socket.on("error", reject));
		if (chunked) req.flushHeaders();
		req.end(body);
	});
}

test("challenge proves the paired receiver without disclosing its secret or vault name", async t => {
	const { config, base } = await fixture(t);
	const nonce = randomBytes(16).toString("hex");
	const response = await send(base, `/v1/challenge?nonce=${nonce}`, { method: "GET" });
	assert.equal(response.status, 200);
	assert.deepEqual(JSON.parse(response.body), { version: 1, vaultKey: config.vaultKey,
		proof: proof(config, `server\n${nonce}\n${config.vaultKey}`),
		citationImportProof: proof(config, `server\n${nonce}\n${config.vaultKey}\ncitation-import`) });
	assert.ok(!response.body.includes(config.secret));
	assert.ok(!response.body.includes(config.vault));
	assert.equal(response.headers["cache-control"], "no-store");
	assert.equal((await send(base, "/v1/challenge?nonce=invalid", { method: "GET" })).status, 400);
	assert.equal((await send(base, `/v1/challenge?nonce=${nonce}&extra=1`, { method: "GET" })).status, 400);
});

test("authenticated binary requests preserve bytes and return a verifiable signed response", async t => {
	let received;
	const { config, base, headers } = await fixture(t, async (method, route, body) => {
		received = { method, route, body: Buffer.from(body) };
		return { nextOffset: body.length };
	});
	const route = `/v1/pdf/${JOB}/0`;
	const bytes = Buffer.from([37, 80, 68, 70, 45, 0, 128, 255]);
	const auth = headers(route, bytes);
	const response = await send(base, route, { headers: { ...auth, Origin: ORIGIN }, body: bytes });
	assert.equal(response.status, 200);
	assert.deepEqual(received, { method: "POST", route, body: bytes });
	assert.equal(response.headers["x-epi-proof"], proof(config, `response\n${auth["X-Epi-Nonce"]}\n200\n${hash(response.body)}`));
	assert.equal(response.headers["access-control-allow-origin"], ORIGIN);
	assert.equal(response.headers["access-control-expose-headers"], "X-Epi-Proof");
	assert.equal(response.headers["access-control-allow-credentials"], undefined);
});

test("recovery is a signed POST route with no query-string or path escape", async t => {
	let calls = 0;
	const { base, headers } = await fixture(t, async (_method, route, body) => {
		calls++;
		assert.equal(route, `/v1/recover/${JOB}`);
		assert.equal(body.length, 2);
		return null;
	});
	const route = `/v1/recover/${JOB}`;
	assert.equal((await send(base, route, { body: "{}", headers: headers(route, "{}") })).status, 200);
	assert.equal(JSON.parse((await send(base, route, { body: "{}", headers: headers(route, "{}") })).body), null);
	assert.equal((await send(base, `${route}?x=1`, { body: "{}", headers: headers(`${route}?x=1`, "{}") })).status, 400);
	assert.equal((await send(base, `/v1/recover/${"z".repeat(32)}`, { body: "{}" })).status, 404);
	assert.equal(calls, 2);
});

test("rejects missing proofs, altered bodies, wrong secrets, stale requests, and replay", async t => {
	let calls = 0;
	const { config, base, headers } = await fixture(t, async () => { calls++; return { ok: true }; });
	const route = "/v1/import";
	const body = JSON.stringify({ requestId: JOB, identifier: "10.1234/example" });
	assert.equal((await send(base, route, { body })).status, 401);
	assert.equal((await send(base, route, { body: body + " ", headers: headers(route, body) })).status, 401);
	const wrong = headers(route, body);
	wrong["X-Epi-Proof"] = proof({ ...config, secret: "f".repeat(64) }, "untrusted");
	assert.equal((await send(base, route, { body, headers: wrong })).status, 401);
	assert.equal((await send(base, route, { body, headers: headers(route, body, String(Date.now() - 61_000)) })).status, 401);
	assert.equal((await send(base, route, { body, headers: headers(route, body, String(Date.now() + 61_000)) })).status, 401);
	const auth = headers(route, body);
	assert.equal((await send(base, route, { body, headers: auth })).status, 200);
	assert.equal((await send(base, route, { body, headers: auth })).status, 409);
	assert.equal(calls, 1);
});

test("blocks hostile web origins, null origins, and DNS-rebinding Host values", async t => {
	let calls = 0;
	const { base, headers } = await fixture(t, async () => { calls++; return {}; });
	const body = "{}";
	for (const Origin of ["https://publisher.example", "null", "moz-extension://not-an-extension", `${ORIGIN}/path`]) {
		assert.equal((await send(base, "/v1/import", { body, headers: { ...headers("/v1/import", body), Origin } })).status, 403);
	}
	assert.equal((await send(base, "/v1/import", { body, headers: { ...headers("/v1/import", body), Host: "attacker.example" } })).status, 403);
	assert.equal(calls, 0);
});

test("preflight allows only extension origins, known routes, and required request headers", async t => {
	const { base } = await fixture(t);
	const headers = { Origin: ORIGIN, "Access-Control-Request-Method": "POST",
		"Access-Control-Request-Headers": "content-type,x-epi-time,x-epi-nonce,x-epi-proof" };
	const response = await send(base, "/v1/import", { method: "OPTIONS", headers });
	assert.equal(response.status, 204);
	assert.equal(response.headers["access-control-allow-origin"], ORIGIN);
	assert.equal(response.headers["access-control-allow-methods"], "POST");
	assert.equal((await send(base, "/v1/import", { method: "OPTIONS", headers: { ...headers, Origin: "https://publisher.example" } })).status, 403);
	assert.equal((await send(base, "/v1/import", { method: "OPTIONS", headers: { ...headers, "Access-Control-Request-Headers": "authorization" } })).status, 403);
	assert.equal((await send(base, "/v1/delete-file", { method: "OPTIONS", headers })).status, 404);
});

test("restricts operation paths, query strings, methods, and content types", async t => {
	let calls = 0;
	const { base, headers } = await fixture(t, async () => { calls++; return {}; });
	for (const route of ["/v1/delete-file", "/v1/import?path=secret", `/v1/pdf/${JOB}/../0`, `/v1/pdf/${JOB}/-1`, `/v1/pdf/${JOB}/01`]) {
		const response = await send(base, route, { body: "{}", headers: headers(route, "{}") });
		assert.ok([400, 404].includes(response.status), `${route} should be rejected`);
	}
	assert.equal((await send(base, "/v1/import", { method: "GET" })).status, 405);
	assert.equal((await send(base, "/v1/import", { body: "{}", headers: { ...headers("/v1/import", "{}"), "Content-Type": "text/plain" } })).status, 415);
	assert.equal(calls, 0);
});

test("bounds JSON and binary body sizes before calling vault operations", async t => {
	let calls = 0;
	const { base, headers } = await fixture(t, async () => { calls++; return {}; });
	for (const [route, bytes] of [["/v1/import", Buffer.alloc(16 * 1024 + 1)], [`/v1/pdf/${JOB}/0`, Buffer.alloc(1024 * 1024 + 1)]]) {
		const response = await send(base, route, { headers: { ...headers(route, bytes), "Content-Length": bytes.length }, body: bytes });
		assert.equal(response.status, 413);
	}
	assert.equal(calls, 0);
});

test("enforces limits for streamed bodies without trusting Content-Length", async t => {
	let calls = 0;
	const { base, headers } = await fixture(t, async () => { calls++; return {}; });
	const route = `/v1/pdf/${JOB}/0`;
	const allowed = Buffer.alloc(1024 * 1024);
	assert.equal((await send(base, route, { body: allowed, headers: headers(route, allowed), chunked: true })).status, 200);
	const excessive = Buffer.alloc(1024 * 1024 + 1);
	const rejected = await send(base, route, { body: excessive, headers: headers(route, excessive), chunked: true }).catch(error => error);
	assert.ok(rejected instanceof Error || rejected.status === 413);
	assert.equal(calls, 1);
});

test("a concurrent replay cannot run the same authenticated operation twice", async t => {
	let started;
	let finish;
	let calls = 0;
	const invoked = new Promise(resolve => { started = resolve; });
	const operation = new Promise(resolve => { finish = resolve; });
	const { base, headers } = await fixture(t, async () => { calls++; started(); await operation; return {}; });
	const auth = headers("/v1/import", "{}");
	const pending = send(base, "/v1/import", { body: "{}", headers: auth });
	await invoked;
	assert.equal((await send(base, "/v1/import", { body: "{}", headers: auth })).status, 409);
	finish();
	assert.equal((await pending).status, 200);
	assert.equal(calls, 1);
});

test("does not disclose callback exceptions and signs safe operation errors", async t => {
	const { base, headers, config, CompanionHttpError } = await fixture(t, async (_method, route) => {
		if (route === "/v1/bibtex") throw new CompanionHttpError(409, "No paper note exists for this request.");
		throw new Error("SECRET_SESSION_SENTINEL");
	});
	const auth = headers("/v1/import", "{}");
	const failure = await send(base, "/v1/import", { body: "{}", headers: auth });
	assert.equal(failure.status, 500);
	assert.ok(!failure.body.includes("SECRET_SESSION_SENTINEL"));
	assert.equal(failure.headers["x-epi-proof"], proof(config, `response\n${auth["X-Epi-Nonce"]}\n500\n${hash(failure.body)}`));
	const safe = await send(base, "/v1/bibtex", { body: "{}", headers: headers("/v1/bibtex", "{}") });
	assert.equal(safe.status, 409);
	assert.match(safe.body, /No paper note exists/);
});

test("closing cancels active sockets and releases the receiver port", async t => {
	let started;
	let finish;
	const invoked = new Promise(resolve => { started = resolve; });
	const operation = new Promise(resolve => { finish = resolve; });
	const { base, config, server, headers } = await fixture(t, async () => { started(); await operation; return {}; });
	const pending = send(base, "/v1/import", { body: "{}", headers: headers("/v1/import", "{}") }).catch(error => error);
	await invoked;
	await server.close();
	assert.ok(await pending instanceof Error);
	finish();
	const replacement = await (await loadReceiver()).startCompanionServer({ config, handle: async () => ({}) });
	await replacement.close();
	await server.close();
});
