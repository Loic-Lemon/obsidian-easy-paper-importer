import { App, ButtonComponent, Modal, Setting, Notice } from "obsidian";
import { EasyPaperSettings } from "../settings";
import { importPaper } from "../import-paper";
import type EasyPaperImporter from "../main";

/**
 * Modal that prompts the user for a DOI and imports the paper.
 */
export class DoiInputModal extends Modal {
	private doiInput = "";
	private busy = false;
	private importButton?: ButtonComponent;
	private settings: EasyPaperSettings;
	private plugin: EasyPaperImporter;
	private onSuccess: (filePath: string) => void;

	constructor(app: App, settings: EasyPaperSettings, plugin: EasyPaperImporter, onSuccess: (filePath: string) => void) {
		super(app);

		this.settings = settings;
		this.plugin = plugin;
		this.onSuccess = onSuccess;
	} 

	onOpen(): void {
		const { contentEl } = this;

		contentEl.createEl("h2", { text: "Import paper from DOI or arXiv" });
		contentEl.createEl("p", {
			// DOI and arXiv are proper identifiers.
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			text: "Enter a DOI, arXiv ID, or a link to either.",
			cls: "setting-item-description",
		});

		new Setting(contentEl)
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			.setName("DOI or arXiv ID")
			.addText((text) => {
				text.setPlaceholder("10.1038/s41586-020-2649-2 or 2101.01234");
				text.onChange((value) => {
					this.doiInput = value;
				});
				// Allow Enter to submit
				text.inputEl.addEventListener("keydown", (e: KeyboardEvent) => {
					if (e.key === "Enter") {
						e.preventDefault();
						void this.submit();
					}
				});
				// Focus the input after a small delay so the modal is rendered
				setTimeout(() => text.inputEl.focus(), 50);
			});

		new Setting(contentEl)
			.addButton((btn) => {
				this.importButton = btn;
				btn.setButtonText("Import")
					.setCta()
					.onClick(() => void this.submit());
			});
	}

	private async submit(): Promise<void> {
		if (this.busy) return;
		const doi = this.doiInput.trim();
		if (!doi) {
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			new Notice("Please enter a DOI or arXiv ID.");
			return;
		}

		this.busy = true;
		this.importButton?.setDisabled(true).setButtonText("Importing…");
		try {
			const result = await importPaper(this.plugin, doi, { settings: this.settings, onOpenExisting: () => this.close() });
			if (!result) return;
			this.close();
			this.onSuccess(result.filePath);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			new Notice(`Error importing paper: ${message}`);
			console.error("Easy Paper Importer: Error importing paper", error);
		} finally {
			this.busy = false;
			this.importButton?.setDisabled(false).setButtonText("Import");
		}
	}

	onClose(): void {
		const { contentEl } = this;
		contentEl.empty();
	}
}
