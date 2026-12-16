const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const http = require("node:http");
const esbuild = require("esbuild");

async function connectionFixture() {
	const result = await esbuild.build({ entryPoints: ["src/companion/connection.ts"], bundle: true, platform: "node", format: "cjs", write: false,
		plugins: [{ name: "unused-vault-actions", setup(build) {
			build.onResolve({ filter: /^\.\.\/(browser-import|bibtex|import-paper)$/ }, args => ({ path: args.path, namespace: "fixture" }));
			build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "exports.DuplicatePaperError=class extends Error {}; exports.prepareBrowserImport=exports.attachBrowserPdf=exports.fetchPaperBibtex=async()=>{throw Error('Unexpected vault operation')};" }));
		} }],
	});
	const filename = path.join(process.cwd(), "tests", "connection-bundle.cjs");
	const bundled = new Module(filename, module);
	bundled.filename = filename;
	bundled._compile(result.outputFiles[0].text, filename);
	let state;
	let copied;
	const callbacks = [];
	const timers = [];
	global.window = { setInterval };
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async text => { copied = text; } } } });
	const plugin = {
		app: { vault: { getName: () => "Test vault" }, loadLocalStorage: () => state,
			saveLocalStorage: (_key, value) => { state = structuredClone(value); } },
		register: callback => callbacks.push(callback),
		registerInterval: timer => timers.push(timer),
		saveData: () => { throw new Error("Pairing must never enter synced plugin data"); },
	};
	const connection = new bundled.exports.CompanionConnection(plugin);
	await connection.initialize();
	return { connection, state: () => state, copied: () => copied, close: async () => {
		await connection.setEnabled(false);
		callbacks.forEach(callback => callback());
		timers.forEach(clearInterval);
	} };
}

async function reservePort() {
	const server = http.createServer();
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	return { server, port: server.address().port };
}

test("pairing is opt-in, stored device-locally, and revocable", async t => {
	const fixture = await connectionFixture();
	t.after(fixture.close);
	assert.equal(fixture.connection.enabled, false);
	assert.throws(() => fixture.connection.getSetup(), /Enable/);
	await assert.rejects(fixture.connection.copySetup(), /Enable/);
	const { server, port } = await reservePort();
	await new Promise(resolve => server.close(resolve));
	await fixture.connection.setPort(port);
	await fixture.connection.setEnabled(true);
	assert.equal(fixture.connection.status, "Ready for Firefox");
	await fixture.connection.copySetup();
	assert.equal(fixture.connection.getSetup(), fixture.copied());
	const before = JSON.parse(fixture.copied());
	assert.equal(before.vault, "Test vault");
	assert.equal(before.port, port);
	assert.match(before.secret, /^[a-f0-9]{64}$/);
	assert.equal(fixture.state().config.secret, before.secret);
	const response = await fetch(`http://127.0.0.1:${port}/v1/challenge?nonce=${"a".repeat(32)}`);
	assert.equal(response.status, 200);
	await fixture.connection.revoke();
	assert.equal(fixture.connection.enabled, false);
	assert.notEqual(fixture.state().config.secret, before.secret);
	assert.notEqual(fixture.state().config.vaultKey, before.vaultKey);
	assert.throws(() => fixture.connection.getSetup(), /Enable/);
	await assert.rejects(fixture.connection.copySetup(), /Enable/);
});

test("port conflicts fail closed and leave the unrelated service untouched", async t => {
	const fixture = await connectionFixture();
	t.after(fixture.close);
	const { server, port } = await reservePort();
	t.after(() => new Promise(resolve => server.close(resolve)));
	await fixture.connection.setPort(port);
	await fixture.connection.setEnabled(true);
	assert.equal(fixture.connection.enabled, false);
	assert.match(fixture.connection.status, /another port/);
	assert.equal(server.listening, true);
	await assert.rejects(fixture.connection.setPort(80), /1024/);
});
