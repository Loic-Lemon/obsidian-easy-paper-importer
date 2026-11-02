import { parseDoi } from "../src/doi";
import { parseArxivId } from "../src/arxiv";

function assert(condition: boolean, message: string) {
    if (!condition) {
        throw new Error(`Assertion failed: ${message}`);
    }
    console.log(`PASS: ${message}`);
}

console.log("Testing DOI parsing...");
assert(parseDoi("10.1038/s41586-020-2649-2") === "10.1038/s41586-020-2649-2", "Raw DOI");
assert(parseDoi("https://doi.org/10.1038/s41586-020-2649-2") === "10.1038/s41586-020-2649-2", "DOI URL");
assert(parseDoi("http://dx.doi.org/10.1038/s41586-020-2649-2") === "10.1038/s41586-020-2649-2", "dx.doi.org URL");
assert(parseDoi("  10.1038/s41586-020-2649-2  ") === "10.1038/s41586-020-2649-2", "Trimmed DOI");

console.log("\nTesting arXiv ID parsing...");
assert(parseArxivId("2101.01234") === "2101.01234", "Modern ID");
assert(parseArxivId("2101.01234v2") === "2101.01234v2", "Modern ID with version");
assert(parseArxivId("cs/0101010") === "cs/0101010", "Legacy ID");
assert(parseArxivId("arXiv:2101.01234") === "2101.01234", "Prefixed ID");
assert(parseArxivId("https://arxiv.org/abs/2101.01234") === "2101.01234", "Abstract URL");
assert(parseArxivId("https://arxiv.org/pdf/2101.01234.pdf") === "2101.01234", "PDF URL");
assert(parseArxivId("10.48550/arXiv.1706.03762") === "1706.03762", "arXiv DOI (provided by user)");
assert(parseArxivId("https://doi.org/10.48550/arXiv.1706.03762") === "1706.03762", "arXiv DOI URL");

console.log("\nAll parsing tests passed!");
