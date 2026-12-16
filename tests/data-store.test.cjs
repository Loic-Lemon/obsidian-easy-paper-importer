const test = require("node:test");
const assert = require("node:assert/strict");
const esbuild = require("esbuild");
const Module = require("node:module");
const path = require("node:path");

async function loadStore() {
	const result = await esbuild.build({ entryPoints: ["src/data-store.ts"], bundle: true, platform: "node", format: "cjs", write: false });
	const bundled = new Module(path.join(process.cwd(), "tests", "data-store-bundle.cjs"), module);
	bundled.filename = path.join(process.cwd(), "tests", "data-store-bundle.cjs");
	bundled._compile(result.outputFiles[0].text, bundled.filename);
	return bundled.exports;
}

test("reminder becomes due after seven days", async () => {
	const result = await esbuild.build({ entryPoints: ["src/index-reminder.ts"], bundle: true, platform: "node", format: "cjs", write: false });
	const file = path.join(process.cwd(), "tests", "reminder-bundle.cjs");
	const bundled = new Module(file, module); bundled.filename = file;
	bundled._compile(result.outputFiles[0].text, file);
	const { indexReminderDue, INDEX_REMINDER_INTERVAL } = bundled.exports;
	const start = Date.parse("2026-01-01T00:00:00Z");
	assert.equal(indexReminderDue(new Date(start).toISOString(), start + INDEX_REMINDER_INTERVAL - 1), false);
	assert.equal(indexReminderDue(new Date(start).toISOString(), start + INDEX_REMINDER_INTERVAL), true);
	assert.equal(indexReminderDue("invalid", start), true);
});

test("concurrent updates preserve settings, index and reminder, including after a failed write", async () => {
	const { updatePluginData } = await loadStore();
	let data = { setting: "old" };
	let fail = true;
	const plugin = {
		loadData: async () => ({ ...data }),
		saveData: async value => { await new Promise(resolve => setTimeout(resolve, 2)); if (fail) { fail = false; throw Error("disk error"); } data = value; },
	};
	const results = await Promise.allSettled([
		updatePluginData(plugin, current => ({ ...current, discarded: true })),
		updatePluginData(plugin, current => ({ ...current, index: { paper: 1 } })),
		updatePluginData(plugin, current => ({ ...current, indexReminderAt: "today" })),
		updatePluginData(plugin, current => ({ ...current, setting: "new" })),
	]);
	assert.equal(results[0].status, "rejected");
	assert.deepEqual(data, { setting: "new", index: { paper: 1 }, indexReminderAt: "today" });
});

test("only a successful requested rebuild resets the reminder clock", async () => {
	const result = await esbuild.build({ entryPoints: ["src/indexer.ts"], bundle: true, platform: "node", format: "cjs", write: false,
		plugins: [{ name: "obsidian-mock", setup(build) {
			build.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "mock" }));
			build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: "exports.TFile = class TFile {};", loader: "js" }));
		} }],
	});
	const bundled = new Module(path.join(process.cwd(), "tests", "indexer-bundle.cjs"), module);
	bundled.filename = path.join(process.cwd(), "tests", "indexer-bundle.cjs");
	bundled._compile(result.outputFiles[0].text, bundled.filename);
	let data = { indexReminderAt: "2020-01-01T00:00:00.000Z" };
	let fail = false;
	const plugin = { settings: { paperFolder: "Papers" }, app: { vault: { getFiles: () => [] }, metadataCache: {} },
		loadData: async () => structuredClone(data),
		saveData: async value => { if (fail) throw Error("disk error"); data = structuredClone(value); },
	};
	const index = new bundled.exports.PaperIndex(plugin);
	await index.rebuild();
	assert.equal(data.indexReminderAt, "2020-01-01T00:00:00.000Z");
	fail = true;
	await assert.rejects(index.rebuild(true));
	assert.equal(data.indexReminderAt, "2020-01-01T00:00:00.000Z");
	fail = false;
	await index.rebuild(true);
	assert.ok(Date.parse(data.indexReminderAt) > Date.parse("2020-01-01"));
});
