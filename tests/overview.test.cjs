const test = require("node:test");
const assert = require("node:assert/strict");
const esbuild = require("esbuild");
const Module = require("node:module");
const path = require("node:path");

async function loadOverview() {
	const result = await esbuild.build({ entryPoints: ["src/overview.ts"], bundle: true, platform: "node", format: "cjs", write: false });
	const file = path.join(process.cwd(), "tests", "overview-bundle.cjs");
	const bundled = new Module(file, module);
	bundled.filename = file;
	bundled._compile(result.outputFiles[0].text, file);
	return bundled.exports;
}

function makeFile(filePath, ctime) {
	return { path: filePath, basename: filePath.split("/").pop().replace(/\.md$/, ""), stat: { ctime } };
}

const DEC_10 = Date.parse("2026-12-10T12:00:00Z");
const DEC_01 = Date.parse("2026-12-01T12:00:00Z");
const NOV_20 = Date.parse("2026-11-20T12:00:00Z");

function makeApp(files, cache) {
	return {
		vault: { getMarkdownFiles: () => files },
		metadataCache: { getFileCache: (file) => cache[file.path] ?? { frontmatter: {} } },
	};
}

test("collects paper notes newest first and ignores other folders", async () => {
	const { collectPaperEntries } = await loadOverview();
	const papers = makeFile("Papers/newer.md", DEC_10);
	const older = makeFile("Papers/older.md", DEC_01);
	const outside = makeFile("Papers2/outside.md", DEC_10);
	const elsewhere = makeFile("Notes/elsewhere.md", DEC_10);
	const app = makeApp([papers, older, outside, elsewhere], {
		"Papers/newer.md": { frontmatter: { title: "  Newer paper  ", authors: ["Ada Lovelace", "Alan Turing"], journal: "Nature", year: 2026 } },
		"Papers/older.md": { frontmatter: { title: "Older paper", authors: "Grace Hopper" } },
	});

	const entries = collectPaperEntries(app, "Papers/");
	assert.deepEqual(entries.map((entry) => entry.title), ["Newer paper", "Older paper"]);
	assert.deepEqual(entries[0].authors, ["Ada Lovelace", "Alan Turing"]);
	assert.equal(entries[0].journal, "Nature");
	assert.equal(entries[0].year, 2026);
	assert.equal(entries[1].authors.length, 1);
	assert.equal(entries[1].importedAt, DEC_01);
});

test("date_imported wins over creation time and falls back when missing", async () => {
	const { collectPaperEntries } = await loadOverview();
	const moved = makeFile("Papers/moved.md", DEC_10);
	const fallback = makeFile("Papers/fallback.md", NOV_20);
	const app = makeApp([moved, fallback], {
		"Papers/moved.md": { frontmatter: { title: "Moved paper", date_imported: "2026-11-01" } },
		"Papers/fallback.md": { frontmatter: { title: "Fallback paper" } },
	});

	const entries = collectPaperEntries(app, "Papers");
	assert.deepEqual(entries.map((entry) => entry.title), ["Fallback paper", "Moved paper"]);
	assert.equal(entries[0].importedAt, NOV_20);
	assert.equal(entries[1].importedAt, Date.parse("2026-11-01"));
});

test("groups entries into month sections in sorted order", async () => {
	const { collectPaperEntries, groupPapersByMonth } = await loadOverview();
	const app = makeApp(
		[makeFile("Papers/a.md", DEC_10), makeFile("Papers/b.md", DEC_01), makeFile("Papers/c.md", NOV_20)],
		{},
	);

	const months = groupPapersByMonth(collectPaperEntries(app, ""));
	assert.deepEqual(months.map((month) => month.key), ["2026-12", "2026-11"]);
	assert.deepEqual(months[0].entries.map((entry) => entry.file.path), ["Papers/a.md", "Papers/b.md"]);
	assert.deepEqual(months[1].entries.map((entry) => entry.file.path), ["Papers/c.md"]);
	assert.ok(months[0].label.length > 0);
});

test("includes paper notes outside the folder and skips notes without paper metadata", async () => {
	const { collectPaperEntries } = await loadOverview();
	const folderFile = makeFile("Papers/a.md", DEC_10);
	const outsidePaper = makeFile("research/papers/b.md", DEC_01);
	const converted = makeFile("research/papers/files/c.md", DEC_01);
	const plainNote = makeFile("notes/d.md", DEC_01);
	const app = makeApp([folderFile, outsidePaper, converted, plainNote], {
		"Papers/a.md": { frontmatter: { title: "Folder paper" } },
		"research/papers/b.md": { frontmatter: { title: "Outside paper", doi: "10.1/x" } },
		"research/papers/files/c.md": {},
		"notes/d.md": { frontmatter: { title: "Daily note" } },
	});

	const entries = collectPaperEntries(app, "Papers");
	assert.deepEqual(entries.map((entry) => entry.file.path), ["Papers/a.md", "research/papers/b.md"]);
});

test("excludes notes in the attachments folder", async () => {
	const { collectPaperEntries } = await loadOverview();
	const paper = makeFile("research/papers/a.md", DEC_10);
	const converted = makeFile("research/papers/files/markitdown/b.md", DEC_01);
	const app = makeApp([paper, converted], {
		"research/papers/a.md": { frontmatter: { title: "Paper" } },
		"research/papers/files/markitdown/b.md": { frontmatter: { title: "Converted", doi: "10.1/x" } },
	});

	const entries = collectPaperEntries(app, "research/papers", "research/papers/files");
	assert.deepEqual(entries.map((entry) => entry.file.path), ["research/papers/a.md"]);
});

test("groups entries by day with today and yesterday labels", async () => {
	const { groupPapersByDay } = await loadOverview();
	const now = new Date(2026, 11, 10, 15).getTime();
	const makeEntry = (name, importedAt) => ({
		file: makeFile(`Papers/${name}.md`, importedAt),
		title: name,
		authors: [],
		journal: "",
		importedAt,
	});
	const entries = [
		makeEntry("a", new Date(2026, 11, 10, 9).getTime()),
		makeEntry("b", new Date(2026, 11, 10, 8).getTime()),
		makeEntry("c", new Date(2026, 11, 9, 20).getTime()),
		makeEntry("d", new Date(2026, 11, 1, 9).getTime()),
	];

	const days = groupPapersByDay(entries, now);
	assert.equal(days.length, 3);
	assert.equal(days[0].label, "Today");
	assert.equal(days[0].isToday, true);
	assert.equal(days[1].label, "Yesterday");
	assert.equal(days[1].isToday, false);
	assert.deepEqual(days[0].entries.map((entry) => entry.file.path), ["Papers/a.md", "Papers/b.md"]);
	assert.deepEqual(days[2].entries.map((entry) => entry.file.path), ["Papers/d.md"]);
	assert.equal(days[2].label, new Date(2026, 11, 1, 9).toLocaleDateString(undefined, { weekday: "short", day: "numeric" }));
});

test("marks the first day of each week", async () => {
	const { groupPapersByDay } = await loadOverview();
	const now = new Date(2026, 11, 10, 15).getTime();
	const makeEntry = (name, date) => ({
		file: makeFile(`Papers/${name}.md`, date.getTime()),
		title: name,
		authors: [],
		journal: "",
		importedAt: date.getTime(),
	});
	// December 2026: the 7th is a Monday, so it starts a new week.
	const entries = [
		makeEntry("a", new Date(2026, 11, 10, 9)),
		makeEntry("b", new Date(2026, 11, 9, 9)),
		makeEntry("c", new Date(2026, 11, 7, 9)),
		makeEntry("d", new Date(2026, 11, 4, 9)),
		makeEntry("e", new Date(2026, 11, 1, 9)),
	];

	const days = groupPapersByDay(entries, now);
	assert.deepEqual(days.map((day) => day.startsWeek), [true, false, false, true, false]);
});

test("formats author lists for the timeline", async () => {
	const { formatAuthors } = await loadOverview();
	assert.equal(formatAuthors([]), "");
	assert.equal(formatAuthors(["Ada Lovelace"]), "Ada Lovelace");
	assert.equal(formatAuthors(["A", "B", "C"]), "A, B, C");
	assert.equal(formatAuthors(["A", "B", "C", "D"]), "A et al.");
});
