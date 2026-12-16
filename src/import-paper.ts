import { Notice } from "obsidian";
import { fetchPaperMetadata } from "./doi";
import { parseArxivId } from "./arxiv";
import { createPaperNote } from "./note";
import type EasyPaperImporter from "./main";
import type { EasyPaperSettings } from "./settings";
import type { PaperMetadata } from "./types";
import { ConfirmDuplicateModal } from "./ui/confirm-duplicate-modal";

export class DuplicatePaperError extends Error {
	constructor() { super("A note with this title may already exist. Check duplicates in Obsidian before importing."); }
}

export async function importPaper(
	plugin: EasyPaperImporter,
	input: string | PaperMetadata,
	options: { settings?: EasyPaperSettings; reuseExisting?: boolean; shouldContinue?: () => boolean; allowDuplicatePrompt?: boolean; onOpenExisting?: () => void; silentResult?: boolean } = {},
): Promise<{ filePath: string; paper: PaperMetadata; existing: boolean } | null> {
	let paper: PaperMetadata;
	if (typeof input === "string") {
		new Notice("Fetching paper metadata…");
		paper = await fetchPaperMetadata(input);
		paper.arxivId = parseArxivId(input) ?? parseArxivId(paper.doi) ?? parseArxivId(paper.doiUrl) ?? undefined;
	} else {
		paper = input;
	}
	if (options.shouldContinue && !options.shouldContinue()) return null;

	// Duplicate check before creating the note
	const dup = plugin.paperIndex.findDuplicate(paper);
	if (dup && options.reuseExisting && dup.type !== "title") {
		if (!options.silentResult) new Notice(`Already imported: ${paper.title}`);
		return { filePath: dup.path, paper, existing: true };
	}
	if (dup && plugin.settings.confirmDuplicateImports) {
		if (options.allowDuplicatePrompt === false) throw new DuplicatePaperError();
		const confirmed = await new ConfirmDuplicateModal(plugin.app, dup.path, dup.type).openAndWait();
		if (confirmed === "opened") { options.onOpenExisting?.(); return null; }
		if (!confirmed) {
			new Notice("Import cancelled (duplicate detected).");
			return null;
		}
	}

	if (options.shouldContinue && !options.shouldContinue()) return null;
	const filePath = await createPaperNote(plugin.app, paper, options.settings ?? plugin.settings, options.shouldContinue);
	try {
		await plugin.paperIndex.recordImport(filePath, paper);
	} catch (error) {
		new Notice("Paper imported, but updating the duplicate index failed.");
		console.error("Easy Paper Importer: failed to update duplicate index", error);
	}
	if (!options.silentResult) new Notice(`Imported: ${paper.title}`);
	return { filePath, paper, existing: false };
}
