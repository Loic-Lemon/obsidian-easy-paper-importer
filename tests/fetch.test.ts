import { fetchPaperMetadata } from "../src/doi";
import { JSDOM } from "jsdom";

// Mock DOMParser
const jsdom = new JSDOM();
(global as any).DOMParser = jsdom.window.DOMParser;
(global as any).Node = jsdom.window.Node;

// Mock requestUrl
(global as any).requestUrl = async (options: any) => {
    console.log(`Mocking requestUrl for: ${options.url}`);
    try {
        const response = await fetch(options.url, {
            method: options.method,
            headers: options.headers
        });
        const text = await response.text();
        let json = null;
        try {
            json = JSON.parse(text);
        } catch (e) {
            // Not JSON
        }
        return {
            status: response.status,
            text: text,
            json: json
        };
    } catch (err) {
        console.error("Fetch error in mock:", err);
        throw err;
    }
};

async function testFetch() {
    console.log("Testing DOI fetch (CrossRef)...");
    try {
        const paper = await fetchPaperMetadata("10.1038/s41586-020-2649-2");
        console.log("Fetched paper (CrossRef):", paper.title);
        if (paper.title.includes("Array programming with NumPy")) {
            console.log("PASS: DOI fetch (CrossRef)");
        } else {
            console.error("FAIL: DOI fetch (CrossRef) - Title mismatch:", paper.title);
        }
    } catch (e) {
        console.error("FAIL: DOI fetch (CrossRef) - Error:", e);
    }

    console.log("\nTesting user provided DOI (arXiv)...");
    try {
        const paper = await fetchPaperMetadata("https://doi.org/10.48550/arXiv.1706.03762");
        console.log("Fetched paper (arXiv):", paper.title);
        console.log("Authors:", paper.authors.join(", "));
        console.log("DOI:", paper.doi);
        if (paper.title.toLowerCase().includes("attention is all you need")) {
            console.log("PASS: user provided DOI (arXiv)");
        } else {
            console.error("FAIL: user provided DOI (arXiv) - Title mismatch:", paper.title);
        }
    } catch (e) {
        console.error("FAIL: user provided DOI (arXiv) - Error:", e);
    }
}

testFetch();
