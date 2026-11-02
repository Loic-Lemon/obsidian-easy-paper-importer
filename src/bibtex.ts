import { Notice, requestUrl, TFile } from "obsidian";
import { parseDoi } from "./doi";
import { fetchArxivMetadata, parseArxivId } from "./arxiv";
import type EasyPaperImporter from "./main";

const USER_AGENT = "ObsidianEasyPaperImporter/0.0.1 (https://github.com)";
const TRANSFORM_API = "https://api.crossref.org/works/";

export async function doiToBibtex(doi: string): Promise<string> {
    const cleanDoi = parseDoi(doi);
    const url = `${TRANSFORM_API}${encodeURIComponent(cleanDoi)}/transform/application/x-bibtex`;

    const response = await requestUrl({
        url,
        method: "GET",
        headers: {
            Accept: "application/x-bibtex",
            "User-Agent": USER_AGENT,
        },
    });

    if (response.status !== 200) {
        throw new Error(`CrossRef returned HTTP ${response.status}`);
    }

    return response.text.trim();
}

export function notePaperIdentifier(plugin: EasyPaperImporter, file: TFile | null): string | null {
    if (!file) return null;
    const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    const doi = frontmatter?.[plugin.settings.bibtexDoiField || "doi"];
    const arxivId = frontmatter?.arxiv_id;
    if (typeof doi === "string" && doi.trim()) return doi.trim();
    if (typeof arxivId === "string" && arxivId.trim()) return `arXiv:${arxivId.trim()}`;
    return null;
}

export async function copyPaperBibtex(identifier: string): Promise<void> {
    try {
        const arxivId = parseArxivId(identifier);
        let bibtex: string;
        if (arxivId) {
            const paper = await fetchArxivMetadata(arxivId);
            const escape = (value: string) => value.replace(/[\\{}%#$&_]/g, (character) => character === "\\" ? "\\textbackslash{}" : `\\${character}`).replace(/\s+/g, " ").trim();
            const fields = [
                `  title = {${escape(paper.title)}}`,
                `  author = {${paper.authors.map(escape).join(" and ")}}`,
                ...(paper.year ? [`  year = {${paper.year}}`] : []),
                `  eprint = {${escape(arxivId)}}`,
                "  archivePrefix = {arXiv}",
                `  url = {https://arxiv.org/abs/${escape(arxivId)}}`,
            ];
            bibtex = `@misc{arxiv${arxivId.replace(/[^a-z0-9]/gi, "")},\n${fields.join(",\n")}\n}`;
        } else {
            bibtex = await doiToBibtex(identifier);
        }
        await navigator.clipboard.writeText(bibtex);
        new Notice("BibTeX copied.");
    } catch (error) {
        new Notice(`Could not copy BibTeX: ${error instanceof Error ? error.message : String(error)}`);
    }
}
