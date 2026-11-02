import { TFile, TAbstractFile } from "obsidian";
import type EasyPaperImporter from "./main";
import { parseArxivId } from "./arxiv";

type IndexData = {
    byDOI: Record<string, string>;
    byArxiv: Record<string, string>;
    byTitle: Record<string, string>;
    meta?: { version?: number; lastBuilt?: string };
};

export class PaperIndex {
    plugin: EasyPaperImporter;
    index: IndexData = { byDOI: {}, byArxiv: {}, byTitle: {}, meta: { version: 1, lastBuilt: undefined } };

    constructor(plugin: EasyPaperImporter) {
        this.plugin = plugin;
    }

    private normalise(s?: string) {
        return (s || "").toLowerCase().trim();
    }

    private normaliseDoi(s?: string) {
        if (!s) return "";
        let doi = (s || "").toLowerCase().trim();
        doi = doi.replace(/^https?:\/\/(dx\.)?doi\.org\//, "");
        doi = doi.replace(/^doi:\s*/, "");
        return doi;
    }

    private normaliseArxivId(s?: string) {
        return (parseArxivId(s ?? "") ?? "").replace(/v\d+$/i, "").toLowerCase();
    }

    async load() {
        const data = (await this.plugin.loadData()) as Partial<{ index: IndexData }>;
        const needsArxivIndex = Boolean(data?.index && !data.index.byArxiv);
        if (data?.index) this.index = Object.assign(this.index, data.index);
        if (needsArxivIndex) {
            // Preserve the old index if metadata is not ready during startup.
            const folder = (this.plugin.settings?.paperFolder || "Papers").replace(/^\/+/, "");
            for (const file of this.plugin.app.vault.getFiles().filter((f: TFile) => f.path.startsWith(folder))) this.indexFile(file);
            await this.persist();
        }
        // If index empty, build from configured folder
        if (Object.keys(this.index.byDOI).length === 0 && Object.keys(this.index.byArxiv).length === 0 && Object.keys(this.index.byTitle).length === 0) {
            await this.rebuild();
        }
    }

    async rebuild() {
        const previous = this.index;
        this.index = { byDOI: {}, byArxiv: {}, byTitle: {}, meta: { version: 1, lastBuilt: new Date().toISOString() } };
        const folder = (this.plugin.settings?.paperFolder || "Papers").replace(/^\/+/, "");
        const files = this.plugin.app.vault.getFiles().filter((f: TFile) => f.path.startsWith(folder));
        const metadata = new Map(files.map((file) => [file.path, this.plugin.app.metadataCache.getFileCache(file)?.frontmatter]));
        for (const f of files) this.indexFile(f);

        // A note can omit its DOI field, and its metadata cache may not be ready during startup.
        for (const [doi, path] of Object.entries(previous.byDOI)) {
            if (!metadata.has(path)) continue;
            const fm = metadata.get(path);
            if ((!fm || typeof fm.doi !== "string" || !fm.doi.trim()) && !this.index.byDOI[doi]) {
                this.index.byDOI[doi] = path;
            }
        }
        for (const [id, path] of Object.entries(previous.byArxiv)) {
            if (!metadata.has(path)) continue;
            const fm = metadata.get(path);
            if ((!fm || (!("arxiv_id" in fm) && !this.normaliseArxivId(typeof fm.doi === "string" ? fm.doi : undefined)
                && !this.normaliseArxivId(typeof fm.url === "string" ? fm.url : undefined)
                && !this.normaliseArxivId(typeof fm.pdf === "string" ? fm.pdf : undefined))) && !this.index.byArxiv[id]) {
                this.index.byArxiv[id] = path;
            }
        }
        for (const [title, path] of Object.entries(previous.byTitle)) {
            if (metadata.has(path) && !metadata.get(path) && !this.index.byTitle[title]) this.index.byTitle[title] = path;
        }
        await this.persist();
    }

    private getFileTitle(f: TFile) {
        return f.name.replace(/\.[^/.]+$/, "");
    }

    private indexFile(f: TFile) {
        const cache = this.plugin.app.metadataCache.getFileCache(f);
        const fm = cache?.frontmatter ?? {};
        const storedDoi = typeof fm.doi === "string" ? fm.doi : undefined;
        const doi = this.normaliseDoi(storedDoi);
        const arxivId = this.normaliseArxivId(typeof fm.arxiv_id === "string" ? fm.arxiv_id : undefined)
            || this.normaliseArxivId(storedDoi)
            || this.normaliseArxivId(typeof fm.url === "string" ? fm.url : undefined)
            || this.normaliseArxivId(typeof fm.pdf === "string" ? fm.pdf : undefined);
        const title = this.normalise((fm.title as string | undefined) || this.getFileTitle(f));
        if (doi) this.index.byDOI[doi] = f.path;
        if (arxivId) this.index.byArxiv[arxivId] = f.path;
        if (title) this.index.byTitle[title] = f.path;
    }

    async updateIndexForFile(f: TFile) {
        // A create event can arrive before the metadata cache has parsed the new note.
        if (!this.plugin.app.metadataCache.getFileCache(f)?.frontmatter &&
            (Object.values(this.index.byDOI).includes(f.path) || Object.values(this.index.byArxiv).includes(f.path))) {
            return;
        }
        this.removePathFromIndex(f.path);
        this.indexFile(f);
        await this.persist();
    }

    async renameIndexForPath(file: TAbstractFile, oldPath: string) {
        let moved = false;
        for (const entries of [this.index.byDOI, this.index.byArxiv, this.index.byTitle]) {
            for (const key of Object.keys(entries)) {
                const path = entries[key];
                if (path === oldPath || (!(file instanceof TFile) && path?.startsWith(`${oldPath}/`))) {
                    entries[key] = file.path + path.slice(oldPath.length);
                    moved = true;
                }
            }
        }
        if (!moved && file instanceof TFile) this.indexFile(file);
        await this.persist();
    }

    async recordImport(path: string, paper: { doi?: string; arxivId?: string; title?: string }) {
        const doi = this.normaliseDoi(paper.doi);
        const arxivId = this.normaliseArxivId(paper.arxivId || paper.doi);
        const title = this.normalise(paper.title);
        if (doi) this.index.byDOI[doi] = path;
        if (arxivId) this.index.byArxiv[arxivId] = path;
        if (title) this.index.byTitle[title] = path;
        await this.persist();
    }

    async removeFromIndex(f: TFile | { path: string }) {
        this.removePathFromIndex(f.path);
        await this.persist();
    }

    private removePathFromIndex(path: string) {
        for (const k of Object.keys(this.index.byDOI)) {
            if (this.index.byDOI[k] === path) delete this.index.byDOI[k];
        }
        for (const k of Object.keys(this.index.byArxiv)) {
            if (this.index.byArxiv[k] === path) delete this.index.byArxiv[k];
        }
        for (const k of Object.keys(this.index.byTitle)) {
            if (this.index.byTitle[k] === path) delete this.index.byTitle[k];
        }
    }

    findDuplicate({ doi, arxivId, title }: { doi?: string; arxivId?: string; title?: string }) {
        const d = this.normaliseDoi(doi);
        if (d && this.index.byDOI[d]) return { type: "doi", path: this.index.byDOI[d] };
        const arxiv = this.normaliseArxivId(arxivId || doi);
        if (arxiv && this.index.byArxiv[arxiv]) return { type: "arxiv", path: this.index.byArxiv[arxiv] };
        const t = this.normalise(title);
        if (t && this.index.byTitle[t]) return { type: "title", path: this.index.byTitle[t] };
        return null;
    }

    async persist() {
        this.index.meta = this.index.meta || {};
        this.index.meta.lastBuilt = new Date().toISOString();
        // Preserve other keys (e.g. settings) already in data.json
        const existing = (await this.plugin.loadData()) as Record<string, unknown> | null ?? {};
        await this.plugin.saveData({ ...existing, index: this.index });
    }
}
