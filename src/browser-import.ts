import { Notice, normalizePath, TFile, TFolder } from "obsidian";
import { detectPaper } from "./paper-detection";
import { importPaper } from "./import-paper";
import type EasyPaperImporter from "./main";

export interface PaperPage {
	url: string;
	html: string;
	download(url: string): Promise<Uint8Array>;
}

async function updatePdfProperty(plugin: EasyPaperImporter, note: TFile, pdfPath: string, remotePdfUrl: string, shouldContinue: () => boolean): Promise<void> {
	if (!plugin.settings.includePdfField || !shouldContinue()) return;
	const link = `[[${pdfPath}]]`;
	try {
		let preserved = false;
		await plugin.app.fileManager.processFrontMatter(note, (frontmatter: Record<string, unknown>) => {
			if (!shouldContinue()) return;
			const current = frontmatter.pdf;
			if (current != null && current !== "" && current !== remotePdfUrl && current !== link) {
				preserved = true;
				return;
			}
			frontmatter.pdf = link;
		});
		if (preserved && shouldContinue()) new Notice("Existing PDF property kept.");
	} catch {
		if (shouldContinue()) new Notice("Could not update the PDF property.");
	}
}

function validPdf(bytes: Uint8Array): boolean {
	const marker = [37, 80, 68, 70, 45]; // %PDF-
	for (let offset = 0; offset <= Math.min(1024, bytes.length - marker.length); offset++) {
		if (marker.every((value, i) => bytes[offset + i] === value)) return true;
	}
	return false;
}

function trackedPdfPath(plugin: EasyPaperImporter, note: TFile, content: string): string | null {
	const markers = content.matchAll(/<!-- easy-paper-importer-pdf: ([^\r\n]+?) -->/g);
	for (const marker of markers) {
		try {
			const path = decodeURIComponent(marker[1] || "");
			const file = plugin.app.vault.getAbstractFileByPath(path);
			if (file instanceof TFile && file.extension.toLowerCase() === "pdf") return file.path;
			// Obsidian updates the link, but not this marker, when an attachment moves.
			const cache = plugin.app.metadataCache.getFileCache(note);
			const references = [...(cache?.links ?? []), ...(cache?.embeds ?? [])];
			for (const reference of references) {
				const end = reference.position.end.offset;
				if (end > (marker.index ?? 0) || content.slice(end, marker.index).trim()) continue;
				const moved = plugin.app.metadataCache.getFirstLinkpathDest(reference.link, note.path);
				if (moved instanceof TFile && moved.extension.toLowerCase() === "pdf") return moved.path;
			}
		} catch {
			// Ignore malformed or stale markers and allow a new PDF to be attached.
		}
	}
	return null;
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

/** Import one selected Web viewer page, preserving its browser download session. */
export async function importBrowserPaper(plugin: EasyPaperImporter, page: PaperPage, shouldContinue = () => true): Promise<{ filePath: string; pdfPath?: string } | null> {
	const detection = detectPaper(page.url, page.html);
	if (detection.status !== "found") {
		new Notice(detection.status === "ambiguous" ? "Multiple paper identifiers found. Enter a DOI manually." : "No DOI or arXiv ID found. Enter it manually.");
		return null;
	}

	const imported = await importPaper(plugin, detection.identifier, { reuseExisting: true, shouldContinue });
	if (!imported) return null;
	const { filePath, paper } = imported;
	if (!shouldContinue()) return { filePath };
	if (plugin.settings.downloadPdfs === false) return { filePath };

	const note = plugin.app.vault.getAbstractFileByPath(filePath);
	if (!(note instanceof TFile)) throw new Error("Imported note could not be found.");
	let content: string;
	try {
		content = await plugin.app.vault.read(note);
	} catch {
		if (shouldContinue()) new Notice("Could not check the PDF attachment. Note saved; retry the import.", 10000);
		return { filePath };
	}
	const existingPdf = trackedPdfPath(plugin, note, content);
	if (existingPdf) {
		await updatePdfProperty(plugin, note, existingPdf, paper.pdfUrl, shouldContinue);
		return { filePath, pdfPath: existingPdf };
	}

	const candidates = [...detection.pdfUrls];
	if (paper.pdfUrl && paper.pdfUrl !== paper.doiUrl) candidates.push(paper.pdfUrl);
	const validCandidates = [...new Set(candidates)].filter(safeHttpUrl);
	let bytes: Uint8Array | null = null;
	for (const candidate of validCandidates) {
		try {
			const downloaded = await page.download(candidate);
			if (!shouldContinue()) return { filePath };
			if (downloaded.length <= 50 * 1024 * 1024 && validPdf(downloaded)) {
				bytes = downloaded;
				break;
			}
		} catch {
			// Try another explicit PDF link, if available.
		}
	}
	if (!bytes) {
		if (!shouldContinue()) return { filePath };
		const pageOrigin = new URL(page.url).origin;
		const otherWebsite = validCandidates.length > 0 && validCandidates.every((candidate) => new URL(candidate).origin !== pageOrigin);
		new Notice(otherWebsite
			? "Could not extract the PDF: it is on another website. Note saved; attach it manually."
			: "Could not extract the PDF. Note saved; check access and retry, or attach it manually.", 10000);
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
		const link = plugin.app.fileManager.generateMarkdownLink(attachment, note.path);
		const marker = `<!-- easy-paper-importer-pdf: ${encodeURIComponent(attachment.path)} -->`;
		await plugin.app.vault.process(note, (current) => {
			if (!shouldContinue()) throw new Error("Import cancelled.");
			return `${current}\n\n${plugin.settings.embedPdf ? "!" : ""}${link}\n${marker}\n`;
		});
		await updatePdfProperty(plugin, note, attachment.path, paper.pdfUrl, shouldContinue);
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
