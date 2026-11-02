import { Plugin, Notice, TFile } from "obsidian";
import { DEFAULT_SETTINGS, EasyPaperSettings, EasyPaperSettingTab } from "./settings";
import { DoiInputModal } from "./ui/doi-modal";
import { PaperIndex } from "./indexer";
import { copyPaperBibtex, notePaperIdentifier } from "./bibtex";
import { openScholar, WebViewerImporter } from "./web-viewer";
import { FloatingPaperButton } from "./floating-import";
import { NoteBibtexButtons } from "./note-bibtex-buttons";

export default class EasyPaperImporter extends Plugin {
	settings: EasyPaperSettings;
	paperIndex: PaperIndex;

	async onload() {
		await this.loadSettings();

		// Initialize paper index
		this.paperIndex = new PaperIndex(this);
		await this.paperIndex.load();

		// Keep index in sync with vault changes
		this.registerEvent(this.app.vault.on("create", (f) => {
			if (f instanceof TFile) void this.paperIndex.updateIndexForFile(f);
		}));
		this.registerEvent(this.app.vault.on("delete", (f) => {
			void this.paperIndex.removeFromIndex(f);
		}));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
			void this.paperIndex.renameIndexForPath(file, oldPath);
		}));

		// Ribbon icon to quickly import a paper
		this.addRibbonIcon("quote-glyph", "Import paper from DOI", () => {
			this.openDoiModal();
		});

		// Command palette entry
		this.addCommand({
			id: "import-paper-from-doi",
			name: "Import paper from DOI",
			callback: () => this.openDoiModal(),
		});

		const webViewerImporter = new WebViewerImporter(this);
		this.register(() => webViewerImporter.dispose());
		new FloatingPaperButton(this, webViewerImporter);
		new NoteBibtexButtons(this);
		this.addRibbonIcon("download", "Import current paper", () => {
			void webViewerImporter.importCurrent();
		});
		this.addCommand({
			id: "open-google-scholar",
			// Google Scholar is a proper name.
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			name: "Open Google Scholar",
			callback: () => {
				void openScholar(this.app).catch((error: unknown) => {
					new Notice(`Could not open Google Scholar: ${error instanceof Error ? error.message : String(error)}`);
				});
			},
		});
		this.addCommand({
			id: "import-current-paper",
			name: "Import current paper",
			callback: () => void webViewerImporter.importCurrent(),
		});

		// Rebuild paper index command
		this.addCommand({
			id: "rebuild-paper-index",
			name: "Rebuild paper index",
			callback: async () => {
				await this.paperIndex.rebuild();
				new Notice("Paper index rebuilt.");
			},
		});

		// Copy BibTeX from DOI command
		this.addCommand({
			id: "copy-bibtex-from-doi",
			name: "Copy BibTeX from DOI",
			callback: () => {
				const identifier = notePaperIdentifier(this, this.app.workspace.getActiveFile());
				if (!identifier) {
					// DOI is an acronym, not sentence-case text.
					// eslint-disable-next-line obsidianmd/ui/sentence-case
					new Notice("No DOI or arXiv ID found in this note.");
					return;
				}
				void copyPaperBibtex(identifier);
			},
		});

		// Settings tab
		this.addSettingTab(new EasyPaperSettingTab(this.app, this));
	}

	onunload() {}

	/**
	 * Open the DOI input modal and handle the result.
	 */
	private openDoiModal(): void {
		new DoiInputModal(this.app, this.settings, this, (filePath) => {
			// Open the newly created note
			const file = this.app.vault.getAbstractFileByPath(filePath);
			if (file) {
				void this.app.workspace.openLinkText(filePath, "", true);
			}
		}).open();
	}

	async loadSettings() {
		const data = (await this.loadData()) as Record<string, unknown> | null ?? {};
		// Strip internal keys so they don't leak into settings
		const rest = { ...data };
		delete rest.index;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, rest as Partial<EasyPaperSettings>);
	}

	async saveSettings() {
		// Preserve other keys (e.g. index) already in data.json
		const existing = (await this.loadData()) as Record<string, unknown> | null ?? {};
		await this.saveData({ ...existing, ...this.settings });
	}
}
