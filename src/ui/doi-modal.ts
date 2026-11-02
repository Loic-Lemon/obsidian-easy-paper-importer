import { App, Modal, Setting, Notice } from "obsidian";
import { EasyPaperSettings } from "../settings";
import { importPaper } from "../import-paper";
import type EasyPaperImporter from "../main";

/**
 * Modal that prompts the user for a DOI and imports the paper.
 */
export class DoiInputModal extends Modal {
	private doiInput = "";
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

		contentEl.createEl("h2", { text: "Import paper from DOI" });
		contentEl.createEl("p", {
			text: "Enter a DOI (e.g. 10.1038/s41586-020-2649-2) or a full DOI URL.",
			cls: "setting-item-description",
		});

		new Setting(contentEl)
			.setName("DOI")
			.addText((text) => {
				text.setPlaceholder("10.1038/s41586-020-2649-2");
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
				btn.setButtonText("Import")
					.setCta()
					.onClick(() => void this.submit());
			});
	}

	private async submit(): Promise<void> {
		const doi = this.doiInput.trim();
		if (!doi) {
			new Notice("Please enter a DOI.");
			return;
		}

		try {
			const result = await importPaper(this.plugin, doi, { settings: this.settings });
			if (!result) return;
			this.close();
			this.onSuccess(result.filePath);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			new Notice(`Error importing paper: ${message}`);
			console.error("Easy Paper Importer: Error importing paper", error);
		}
	}

	onClose(): void {
		const { contentEl } = this;
		contentEl.empty();
	}
}
