import { Notice } from "obsidian";
import { fetchPaperMetadata } from "./doi";
import { parseArxivId } from "./arxiv";
import { createPaperNote } from "./note";
import type EasyPaperImporter from "./main";
import type { EasyPaperSettings } from "./settings";
import type { PaperMetadata } from "./types";
import { ConfirmDuplicateModal } from "./ui/confirm-duplicate-modal";

export async function importPaper(
	plugin: EasyPaperImporter,
	identifier: string,
	options: { settings?: EasyPaperSettings; reuseExisting?: boolean; shouldContinue?: () => boolean } = {},
): Promise<{ filePath: string; paper: PaperMetadata; existing: boolean } | null> {
	new Notice("Fetching paper metadata…");
	const paper = await fetchPaperMetadata(identifier);
	if (options.shouldContinue && !options.shouldContinue()) return null;
	paper.arxivId = parseArxivId(identifier) ?? parseArxivId(paper.doi) ?? parseArxivId(paper.doiUrl) ?? undefined;

	// Duplicate check before creating the note
	const dup = plugin.paperIndex.findDuplicate({ doi: paper.doi, arxivId: paper.arxivId, title: paper.title });
	if (dup && options.reuseExisting && (dup.type === "doi" || dup.type === "arxiv")) {
		new Notice(`Already imported: ${paper.title}`);
		return { filePath: dup.path, paper, existing: true };
	}
	if (dup && plugin.settings.confirmDuplicateImports) {
		const confirmed = await new ConfirmDuplicateModal(plugin.app, dup.path, dup.type).openAndWait();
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
	new Notice(`Imported: ${paper.title}`);
	return { filePath, paper, existing: false };
}
