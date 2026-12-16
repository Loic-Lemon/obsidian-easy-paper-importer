import { Notice, normalizePath, TFile, TFolder } from "obsidian";
import { detectPaper } from "./paper-detection";
import { importPaper } from "./import-paper";
import type EasyPaperImporter from "./main";
import type { PaperMetadata } from "./types";

export interface PaperPage {
	url: string;
	html: string;
	download(url: string): Promise<Uint8Array>;
}

async function updatePdfProperty(plugin: EasyPaperImporter, note: TFile, pdfPath: string, remotePdfUrl: string, shouldContinue: () => boolean): Promise<boolean> {
	if (!plugin.settings.includePdfField || !shouldContinue()) return false;
	const field = plugin.settings.pdfFieldName?.trim() || "file";
	const link = `[[${pdfPath}]]`;
	try {
		let preserved = false;
		await plugin.app.fileManager.processFrontMatter(note, (frontmatter: Record<string, unknown>) => {
			if (!shouldContinue()) return;
			const current = frontmatter[field];
			if (current != null && current !== "" && current !== remotePdfUrl && current !== link) {
				preserved = true;
				return;
			}
			// Place the property directly below `tags`, matching the note's frontmatter order.
			const reordered: Record<string, unknown> = {};
			let inserted = false;
			for (const [key, value] of Object.entries(frontmatter)) {
				if (key === field) continue;
				reordered[key] = value;
				if (key === "tags") {
					reordered[field] = link;
					inserted = true;
				}
			}
			if (!inserted) reordered[field] = link;
			for (const key of Object.keys(frontmatter)) delete frontmatter[key];
			Object.assign(frontmatter, reordered);
		});
		if (preserved && shouldContinue()) new Notice("Existing PDF property kept.");
		return !preserved && shouldContinue();
	} catch {
		if (shouldContinue()) new Notice("Could not update the PDF property.");
		return false;
	}
}

export function validPdf(bytes: Uint8Array): boolean {
	// %PDF-
	// A PDF marker embedded in login HTML is not a PDF header.
	const header = new TextDecoder().decode(bytes.subarray(0, 1040));
	return /^\s{0,1024}%PDF-(?:1\.[0-7]|2\.0)(?:[\r\n \t]|$)/.test(header);
}

function trackedPdfPath(plugin: EasyPaperImporter, note: TFile): string | null {
	const field = plugin.settings.pdfFieldName?.trim() || "file";
	const cache = plugin.app.metadataCache.getFileCache(note);
	// 1. The configured property is the primary record of the attachment.
	const value: unknown = cache?.frontmatter?.[field];
	if (typeof value === "string") {
		const file = resolvePdfLink(plugin, note, value);
		if (file) return file.path;
	}
	// 2. Fall back to a PDF link/embed named after the note (covers a disabled PDF field).
	const expected = note.basename.toLowerCase();
	for (const reference of [...(cache?.links ?? []), ...(cache?.embeds ?? [])]) {
		const file = plugin.app.metadataCache.getFirstLinkpathDest(reference.link, note.path);
		if (file instanceof TFile && file.extension.toLowerCase() === "pdf" && file.basename.toLowerCase().startsWith(expected)) {
			return file.path;
		}
	}
	return null;
}

function resolvePdfLink(plugin: EasyPaperImporter, note: TFile, value: string): TFile | null {
	const trimmed = value.trim();
	if (!trimmed) return null;
	// The property holds a wikilink ([[path]]) or, for manual imports, a remote URL.
	let linkpath: string;
	if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) {
		linkpath = (trimmed.slice(2, -2).split("|")[0] ?? "").trim();
	} else if (/^https?:\/\//i.test(trimmed)) {
		return null; // Remote URL, not a local attachment.
	} else {
		linkpath = trimmed;
	}
	const file = plugin.app.metadataCache.getFirstLinkpathDest(linkpath, note.path);
	return file instanceof TFile && file.extension.toLowerCase() === "pdf" ? file : null;
}

async function ensureFolder(plugin: EasyPaperImporter, folder: string): Promise<void> {
	let current = "";
	for (const part of folder.split("/").filter(Boolean)) {
		if (part === "." || part === "..") throw new Error("Invalid attachment folder.");
		current = current ? `${current}/${part}` : part;
		const existing = plugin.app.vault.getAbstractFileByPath(current);
		if (!existing) await plugin.app.vault.createFolder(current);
		else if (!(existing instanceof TFolder)) throw new Error(`Attachment folder is a file: ${current}`);
	}
}

export function safeHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return false;
		const host = url.hostname.toLowerCase().replace(/\.$/, "");
		if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.startsWith("[")) return false;
		const parts = host.split(".").map(Number);
		if (parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)) {
			const [a, b] = parts;
			if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
				(a === 172 && b !== undefined && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
				(a === 100 && b !== undefined && b >= 64 && b <= 127)) return false;
		}
		return true;
	} catch {
		return false;
	}
}

export interface PreparedBrowserImport {
	filePath: string;
	paper: PaperMetadata;
	existing: boolean;
	pdfPath?: string;
	downloadPdfs: boolean;
	attachmentError?: boolean;
}

/** Prepare the shared note import without moving any browser session information. */
/** Look up a saved paper without fetching metadata or creating a note. */
export function browserImportStatus(plugin: EasyPaperImporter, identifier: string) {
	const duplicate = plugin.paperIndex.findDuplicate({ doi: identifier, arxivId: identifier });
	const note = duplicate && plugin.app.vault.getAbstractFileByPath(duplicate.path);
	if (!(note instanceof TFile)) return null;
	return {
		filePath: note.path, title: note.basename, existing: true,
		pdfStatus: trackedPdfPath(plugin, note) ? "saved" as const : plugin.settings.downloadPdfs === false ? "disabled" as const : "failed" as const,
	};
}

export async function prepareBrowserImport(plugin: EasyPaperImporter, input: string | PaperMetadata, shouldContinue = () => true, allowDuplicatePrompt = true): Promise<PreparedBrowserImport | null> {
	const imported = await importPaper(plugin, input, { reuseExisting: true, shouldContinue, allowDuplicatePrompt, silentResult: true });
	if (!imported) return null;
	const prepared: PreparedBrowserImport = { ...imported, downloadPdfs: plugin.settings.downloadPdfs !== false };
	if (!shouldContinue() || !prepared.downloadPdfs) return prepared;
	const note = plugin.app.vault.getAbstractFileByPath(prepared.filePath);
	if (!(note instanceof TFile)) throw new Error("Imported note could not be found.");
	try {
		const pdfPath = trackedPdfPath(plugin, note);
		if (pdfPath) {
			prepared.pdfPath = pdfPath;
			await updatePdfProperty(plugin, note, pdfPath, prepared.paper.pdfUrl, shouldContinue);
		}
	} catch {
		prepared.attachmentError = true;
		if (shouldContinue()) new Notice("Could not check the PDF attachment. Note saved; retry the import.", 10000);
	}
	return prepared;
}

/** Attach already downloaded bytes through the same path used by Web viewer imports. */
export async function attachBrowserPdf(plugin: EasyPaperImporter, prepared: PreparedBrowserImport, bytes: Uint8Array, shouldContinue = () => true): Promise<{ filePath: string; pdfPath?: string }> {
	const { filePath, paper } = prepared;
	if (!shouldContinue() || !prepared.downloadPdfs || plugin.settings.downloadPdfs === false || prepared.attachmentError) return { filePath, pdfPath: prepared.pdfPath };
	if (bytes.length > 50 * 1024 * 1024 || !validPdf(bytes)) throw new Error("The download is not a valid PDF under 50 MB.");
	const note = plugin.app.vault.getAbstractFileByPath(filePath);
	if (!(note instanceof TFile)) throw new Error("Imported note could not be found.");
	try {
		const existingPdf = trackedPdfPath(plugin, note);
		if (existingPdf) {
			await updatePdfProperty(plugin, note, existingPdf, paper.pdfUrl, shouldContinue);
			return { filePath, pdfPath: existingPdf };
		}
	} catch {
		if (shouldContinue()) new Notice("Could not check the PDF attachment. Note saved; retry the import.", 10000);
		return { filePath };
	}

	let attachment: TFile | null = null;
	try {
		const rawFolder = plugin.settings.pdfFolder?.trim() || `${plugin.settings.paperFolder}/Attachments`;
		if (rawFolder.split(/[\\/]/).some((part) => part === "..")) throw new Error("Invalid attachment folder.");
		const folder = normalizePath(rawFolder);
		await ensureFolder(plugin, folder);
		if (!shouldContinue()) return { filePath };
		const basename = note.name.replace(/\.md$/i, "");
		let pdfPath = normalizePath(`${folder}/${basename}.pdf`);
		let counter = 1;
		while (plugin.app.vault.getAbstractFileByPath(pdfPath)) {
			pdfPath = normalizePath(`${folder}/${basename} (${counter++}).pdf`);
		}
		attachment = await plugin.app.vault.createBinary(pdfPath, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
		if (!shouldContinue()) throw new Error("Import cancelled.");
		const propertyUpdated = await updatePdfProperty(plugin, note, attachment.path, paper.pdfUrl, shouldContinue);
		if (!shouldContinue()) throw new Error("Import cancelled.");
		if (plugin.settings.embedPdf || !propertyUpdated) {
			const link = plugin.app.fileManager.generateMarkdownLink(attachment, note.path);
			await plugin.app.vault.process(note, (current) => {
				if (!shouldContinue()) throw new Error("Import cancelled.");
				return `${current}\n\n${plugin.settings.embedPdf ? "!" : ""}${link}\n`;
			});
		}
		new Notice(`PDF saved: ${attachment.path}`);
		return { filePath, pdfPath: attachment.path };
	} catch {
		if (attachment) {
			try {
				await plugin.app.fileManager.trashFile(attachment);
			} catch {
				if (shouldContinue()) new Notice(`Could not remove incomplete PDF: ${attachment.path}`);
			}
		}
		if (shouldContinue()) new Notice("Could not attach the PDF. Note saved; check the attachment folder and retry.", 10000);
		return { filePath };
	}
}

/** Import one selected Web viewer page, preserving its browser download session. */
export async function importBrowserPaper(plugin: EasyPaperImporter, page: PaperPage, shouldContinue = () => true): Promise<{ filePath: string; pdfPath?: string; pdfStatus: "saved" | "disabled" | "failed" } | null> {
	const detection = detectPaper(page.url, page.html);
	if (detection.status !== "found") {
		new Notice(detection.status === "ambiguous" ? "Multiple paper identifiers found. Enter a DOI manually." : "No DOI or arXiv ID found. Enter it manually.");
		return null;
	}
	const prepared = await prepareBrowserImport(plugin, detection.identifier, shouldContinue);
	if (!prepared) return null;
	const { filePath, paper } = prepared;
	if (!shouldContinue() || !prepared.downloadPdfs || prepared.attachmentError || prepared.pdfPath) return { filePath, pdfPath: prepared.pdfPath, pdfStatus: prepared.pdfPath ? "saved" : !prepared.downloadPdfs ? "disabled" : "failed" };
	const candidates = [...detection.pdfUrls];
	if (paper.pdfUrl && paper.pdfUrl !== paper.doiUrl) candidates.push(paper.pdfUrl);
	const validCandidates = [...new Set(candidates)].filter(safeHttpUrl);
	for (const candidate of validCandidates) {
		try {
			const bytes = await page.download(candidate);
			if (!shouldContinue()) return { filePath, pdfStatus: "failed" };
			if (bytes.length <= 50 * 1024 * 1024 && validPdf(bytes)) {
				const attached = await attachBrowserPdf(plugin, prepared, bytes, shouldContinue);
				return { ...attached, pdfStatus: attached.pdfPath ? "saved" : "failed" };
			}
		} catch {
			// Try another explicit PDF link, if available.
		}
	}
	if (!shouldContinue()) return { filePath, pdfStatus: "failed" };
	const pageOrigin = new URL(page.url).origin;
	const otherWebsite = validCandidates.length > 0 && validCandidates.every((candidate) => new URL(candidate).origin !== pageOrigin);
	new Notice(otherWebsite
		? "Could not extract the PDF: it is on another website. Note saved; attach it manually."
		: "Could not extract the PDF. Note saved; check access and retry, or attach it manually.", 10000);
	return { filePath, pdfStatus: "failed" };
}
