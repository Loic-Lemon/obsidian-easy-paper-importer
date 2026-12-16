import { App, ButtonComponent, FileSystemAdapter, Modal, Notice, TFile, TFolder, normalizePath } from "obsidian";
import { execFile } from "child_process";

class ReplaceConversionModal extends Modal {
	private resolve!: (replace: boolean) => void;
	readonly result = new Promise<boolean>(resolve => { this.resolve = resolve; });

	constructor(app: App, private path: string) { super(app); }
	onOpen() {
		this.contentEl.createEl("h2", { text: "Replace converted note?" });
		this.contentEl.createEl("p", { text: `Replace ${this.path} with a new conversion?` });
		new ButtonComponent(this.contentEl).setButtonText("Cancel").onClick(() => this.close());
		new ButtonComponent(this.contentEl).setButtonText("Replace").setCta().onClick(() => {
			this.resolve(true);
			this.close();
		});
	}
	onClose() { this.resolve(false); this.contentEl.empty(); }
}

function convertedPath(file: TFile): string {
	const parent = file.parent?.path === "/" ? "" : file.parent?.path ?? "";
	return normalizePath(`${parent ? `${parent}/` : ""}markitdown/${file.basename}.md`);
}

export async function copyConvertedPdfPath(app: App): Promise<void> {
	const file = app.workspace.getActiveFile();
	if (!file || file.extension.toLowerCase() !== "pdf") { new Notice("Open a PDF first."); return; }
	if (!(app.vault.adapter instanceof FileSystemAdapter)) { new Notice("Copying the path requires a local vault."); return; }
	const output = convertedPath(file);
	if (!(app.vault.getAbstractFileByPath(output) instanceof TFile)) {
		new Notice("The Markdown version of this PDF has not been created yet.");
		return;
	}
	try {
		await navigator.clipboard.writeText(app.vault.adapter.getFullPath(output));
		new Notice("Copied the Markdown file path.");
	} catch {
		new Notice("Could not copy the Markdown file path.");
	}
}

export async function convertActivePdf(app: App): Promise<void> {
	const file = app.workspace.getActiveFile();
	if (!file || file.extension.toLowerCase() !== "pdf") { new Notice("Open a PDF first."); return; }
	if (!(app.vault.adapter instanceof FileSystemAdapter)) { new Notice("PDF conversion requires a local vault."); return; }
	const parent = file.parent?.path === "/" ? "" : file.parent?.path ?? "";
	const folder = normalizePath(parent ? `${parent}/markitdown` : "markitdown");
	const output = convertedPath(file);
	const existing = app.vault.getAbstractFileByPath(output);
	if (existing) {
		if (!(existing instanceof TFile)) { new Notice("The conversion path is not a file."); return; }
		const modal = new ReplaceConversionModal(app, output);
		modal.open();
		if (!await modal.result) return;
	}
	const previous = existing instanceof TFile ? { mtime: existing.stat.mtime, size: existing.stat.size } : null;
	const pdfPath = app.vault.adapter.getFullPath(file.path);
	try {
		const markdown = await new Promise<string>((resolve, reject) => {
			execFile("markitdown", [pdfPath], { maxBuffer: 50 * 1024 * 1024, timeout: 120000 },
				(error, stdout) => error ? reject(new Error(error.message)) : resolve(stdout));
		});
		if (!markdown.trim()) { new Notice("Conversion produced no text. The PDF may need text recognition."); return; }
		const current = app.vault.getAbstractFileByPath(output);
		if (current !== existing || (current instanceof TFile && previous &&
			(current.stat.mtime !== previous.mtime || current.stat.size !== previous.size))) {
			throw new Error("The output changed during conversion. Try again.");
		}
		const outputFolder = app.vault.getAbstractFileByPath(folder);
		if (!outputFolder) await app.vault.createFolder(folder);
		else if (!(outputFolder instanceof TFolder)) throw new Error("The markitdown folder path is not a folder.");
		if (existing instanceof TFile) await app.vault.modify(existing, markdown);
		else await app.vault.create(output, markdown);
		new Notice(`Converted PDF to ${output}.`);
	} catch (error) {
		const detail = error instanceof Error && /spawn markitdown ENOENT/.test(error.message)
			? "Install MarkItDown with PDF support and ensure markitdown is on Obsidian's PATH."
			: error instanceof Error ? error.message : "Unknown error";
		new Notice(`Could not convert PDF: ${detail}`);
	}
}
