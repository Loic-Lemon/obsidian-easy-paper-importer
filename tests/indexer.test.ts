import { PaperIndex } from "../src/indexer";
import { TFile } from "obsidian";

const mockFiles: Record<string, any> = {
    "Papers/Attention Is All You Need.md": {
        frontmatter: {
            title: "Attention Is All You Need",
            doi: "10.48550/arXiv.1706.03762"
        }
    },
    "Papers/Numpy.md": {
        frontmatter: {
            title: "Array programming with NumPy",
            doi: "10.1038/s41586-020-2649-2"
        }
    }
};

const mockVault: any = {
    getFiles: () => Object.keys(mockFiles).map(path => new TFile(path))
};

const mockMetadataCache: any = {
    getFileCache: (file: TFile) => mockFiles[file.path] || {}
};

let pluginData: any = {};

const mockPlugin: any = {
    app: {
        vault: mockVault,
        metadataCache: mockMetadataCache
    },
    settings: {
        paperFolder: "Papers"
    },
    loadData: async () => pluginData,
    saveData: async (data: any) => { pluginData = data; }
};

async function testIndexer() {
    console.log("Testing indexer...");
    const indexer = new PaperIndex(mockPlugin);
    
    await indexer.rebuild();
    console.log("Index built:", JSON.stringify(indexer.index, null, 2));
    
    const dup1 = indexer.findDuplicate({ doi: "10.48550/arXiv.1706.03762" });
    console.log("Duplicate check (DOI):", dup1);
    if (dup1 && dup1.path === "Papers/Attention Is All You Need.md") {
        console.log("PASS: DOI duplicate check");
    } else {
        console.error("FAIL: DOI duplicate check");
    }
    
    const dup2 = indexer.findDuplicate({ title: "Array programming with NumPy" });
    console.log("Duplicate check (Title):", dup2);
    if (dup2 && dup2.path === "Papers/Numpy.md") {
        console.log("PASS: Title duplicate check");
    } else {
        console.error("FAIL: Title duplicate check");
    }
    
    const dup3 = indexer.findDuplicate({ title: "Non-existent paper" });
    console.log("Duplicate check (None):", dup3);
    if (dup3 === null) {
        console.log("PASS: Non-existent duplicate check");
    } else {
        console.error("FAIL: Non-existent duplicate check");
    }

    console.log("\nTesting persistence...");
    await indexer.persist();
    if (pluginData.index && pluginData.index.byDOI["10.48550/arxiv.1706.03762"]) {
        console.log("PASS: Persistence");
    } else {
        console.error("FAIL: Persistence");
    }
}

testIndexer();
