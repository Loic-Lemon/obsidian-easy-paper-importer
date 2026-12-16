import { createPaperNote } from "../src/note";
import { PaperMetadata } from "../src/types";
import { EasyPaperSettings, DEFAULT_SETTINGS } from "../src/settings";
import { TFile, TFolder } from "obsidian";

const mockPaper: PaperMetadata = {
    title: "Attention Is All You Need",
    authors: ["Ashish Vaswani", "Noam Shazeer"],
    abstract: "The dominant sequence transduction models are based on complex recurrent or convolutional neural networks...",
    journal: "",
    volume: "",
    issue: "",
    pages: "",
    year: 2017,
    month: 6,
    doi: "10.48550/arXiv.1706.03762",
    doiUrl: "https://doi.org/10.48550/arXiv.1706.03762",
    pdfUrl: "https://arxiv.org/pdf/1706.03762.pdf",
    publisher: "arXiv",
    issn: [],
    subjects: ["Computer Science - Computation and Language"]
};

const mockVault: any = {
    files: {} as Record<string, string>,
    folders: {} as Record<string, TFolder>,
    create: async (path: string, content: string) => {
        mockVault.files[path] = content;
        console.log(`Vault: Created file at ${path}`);
    },
    createFolder: async (path: string) => {
        mockVault.folders[path] = new TFolder(path);
        console.log(`Vault: Created folder at ${path}`);
    },
    getAbstractFileByPath: (path: string) => {
        if (mockVault.files[path]) return new TFile(path);
        if (mockVault.folders[path]) return mockVault.folders[path];
        return null;
    }
};

const mockApp: any = {
    vault: mockVault
};

async function testNoteCreation() {
    console.log("Testing note creation with default settings...");
    const settings: EasyPaperSettings = { ...DEFAULT_SETTINGS };
    
    const filePath = await createPaperNote(mockApp, mockPaper, settings);
    console.log("File path:", filePath);
    
    const content = mockVault.files[filePath];
    console.log("Frontmatter excerpt:\n", content.split('---')[1]);
    
    const hasDoi = content.includes('doi: "10.48550/arXiv.1706.03762"');
    const hasTitle = content.includes('title: "Attention Is All You Need"');
    
    if (hasDoi && hasTitle) {
        console.log("PASS: Default properties (title, doi)");
    } else {
        console.error("FAIL: Default properties missing");
    }

    console.log("\nTesting note creation with URL and PDF fields enabled...");
    settings.metadataFields = ['title', 'doi', 'url', 'pdf'];
    const filePath2 = await createPaperNote(mockApp, mockPaper, settings);
    const content2 = mockVault.files[filePath2];
    console.log("Frontmatter excerpt (URL/PDF enabled):\n", content2.split('---')[1]);
    
    const hasUrl = content2.includes('url: "https://doi.org/10.48550/arXiv.1706.03762"');
    const hasPdf = content2.includes(`${settings.pdfFieldName}: "https://arxiv.org/pdf/1706.03762.pdf"`);
    
    if (hasUrl && hasPdf) {
        console.log("PASS: Link and PDF properties");
    } else {
        console.error("FAIL: Link or PDF properties missing");
    }
}

testNoteCreation();
