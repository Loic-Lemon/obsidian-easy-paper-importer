const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const esbuild = require("esbuild");

async function load() {
	const result = await esbuild.build({ entryPoints: ["src/browser-domains.ts"], bundle: true, platform: "node", format: "cjs", write: false });
	const filename = path.join(process.cwd(), "tests", "browser-domains-bundle.cjs");
	const bundled = new Module(filename, module);
	bundled.filename = filename;
	bundled._compile(result.outputFiles[0].text, filename);
	return bundled.exports;
}

test("browser action is limited to paper sites, detected papers, and explicitly added domains", async () => {
	const { showExternalBrowserButton: show } = await load();
	for (const host of ["link.springer.com", "www.sciencedirect.com", "ieeexplore.ieee.org", "dl.acm.org", "arxiv.org", "www.mdpi.com", "www.nature.com", "doi.org", "scholar.google.com"]) {
		assert.equal(show(`https://${host}/login`), true, host);
	}
	assert.equal(show("https://www.youtube.com/"), false);
	assert.equal(show("https://example.com/paper", [], true), true);
	assert.equal(show("https://library.example.edu/login", ["example.edu"]), true);
	assert.equal(show("https://example.edu/login", ["example.edu"]), true);
	assert.equal(show("https://notexample.edu/", ["example.edu"]), false);
	assert.equal(show("https://example.edu.evil.com/", ["example.edu"]), false);
	assert.equal(show("https://link.springer.com.evil.com/"), false);
	assert.equal(show("javascript:alert(1)", ["example.edu"], true), false);
	assert.equal(show("https://user:password@example.edu/", ["example.edu"], true), false);
});

test("extra domains normalize, deduplicate, and reject URLs or wildcard rules", async () => {
	const { parsePaperDomains: parse } = await load();
	assert.deepEqual(parse("Library.Example.edu.\nlibrary.example.edu, papers.example.org; papers.example.org"), ["library.example.edu", "papers.example.org"]);
	assert.deepEqual(parse(""), []);
	assert.deepEqual(parse("münchen.example"), ["xn--mnchen-3ya.example"]);
	for (const value of ["https://example.edu", "example.edu/path", "example.edu\\path", "example.edu:443", "*.example.edu", "bad..example.edu", "-bad.example.edu", "127.0.0.1", "example.edu?token=private", "example.edu#fragment", "user@example.edu", "localhost"]) {
		assert.equal(parse(value), null, value);
	}
});
