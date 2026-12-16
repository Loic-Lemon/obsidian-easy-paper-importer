import { Plugin, Notice, TFile, normalizePath } from "obsidian";
import { DEFAULT_SETTINGS, EasyPaperSettings, EasyPaperSettingTab } from "./settings";
import { DoiInputModal } from "./ui/doi-modal";
import { FirefoxSetupModal } from "./ui/firefox-setup-modal";
import { PaperIndex } from "./indexer";
import { copyPaperBibtex, notePaperIdentifier } from "./bibtex";
import { openScholar, WebViewerImporter } from "./web-viewer";
import { FloatingPaperButton } from "./floating-import";
import { NoteBibtexButtons } from "./note-bibtex-buttons";
import { CompanionConnection } from "./companion/connection";
import { parsePaperDomains } from "./browser-domains";
import { IndexReminderModal } from "./ui/index-reminder-modal";
import { updatePluginData } from "./data-store";
import { indexReminderDue } from "./index-reminder";
import { convertActivePdf, copyConvertedPdfPath } from "./markitdown";
import { OVERVIEW_VIEW_TYPE, PaperOverviewView } from "./ui/overview-view";

type AppWithSettings = { setting?: { openTabById?(id: string): void } };

export default class EasyPaperImporter extends Plugin {
	settings: EasyPaperSettings;
	paperIndex: PaperIndex;
	companion: CompanionConnection;
	floatingPaperButton: FloatingPaperButton;
	private active = true;

	async onload() {
		await this.loadSettings();

		// Initialize paper index
		this.paperIndex = new PaperIndex(this);
		await this.paperIndex.load();
		this.companion = new CompanionConnection(this);
		await this.companion.initialize();
		this.registerView(OVERVIEW_VIEW_TYPE, (leaf) => new PaperOverviewView(leaf, this));
		this.app.workspace.onLayoutReady(() => { if (this.active) void this.maybeShowIndexReminder().catch(() => new Notice("Could not check the index reminder.")); });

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
		this.addCommand({
			id: "convert-active-pdf-to-markdown",
			name: "Convert active PDF to Markdown",
			callback: () => { void convertActivePdf(this.app); },
		});
		this.addCommand({
			id: "copy-converted-pdf-path",
			name: "Copy converted PDF path",
			callback: () => { void copyConvertedPdfPath(this.app); },
		});

		const webViewerImporter = new WebViewerImporter(this);
		this.register(() => webViewerImporter.dispose());
		this.floatingPaperButton = new FloatingPaperButton(this, webViewerImporter);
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
				try { await this.paperIndex.rebuild(true); new Notice("Paper index rebuilt."); }
				catch { new Notice("Could not rebuild the paper index. Try again."); }
			},
		});

		this.addCommand({
			id: "open-overview",
			name: "Overview",
			callback: () => void this.openOverview(),
		});

		this.addCommand({
			id: "open-literature-base",
			name: "Open literature base",
			callback: () => void this.openLiteratureBase(),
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

		this.addCommand({
			id: "show-firefox-pairing-setup",
			name: "Show Firefox pairing setup",
			callback: () => new FirefoxSetupModal(this.app, this.companion).open(),
		});

		// Settings tab
		this.addSettingTab(new EasyPaperSettingTab(this.app, this));
	}

	private async maybeShowIndexReminder() {
		const data = (await this.loadData()) as Record<string, unknown> | null ?? {};
		const saved = data.indexReminderAt;
		if (typeof saved !== "string") {
			await updatePluginData(this, current => ({ ...current, indexReminderAt: current.indexReminderAt ?? new Date().toISOString() }));
			return;
		}
		if (!this.active || !indexReminderDue(saved)) return;
		new IndexReminderModal(this.app, async () => {
			await this.paperIndex.rebuild(true);
			new Notice("Paper index rebuilt.");
		}, async () => {
			await updatePluginData(this, current => ({ ...current, indexReminderAt: new Date().toISOString() }));
		}).open();
	}

	onunload() {
		this.active = false;
	}

	/** Open the Base file linked in settings. */
	private async openLiteratureBase(): Promise<void> {
		const configured = (this.settings.literatureBasePath || "").trim();
		if (!configured) {
			new Notice("Choose a base file in settings first.");
			this.openPluginSettings();
			return;
		}
		const path = normalizePath(configured);
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			new Notice(`Could not find "${path}". Choose the base file again in settings.`);
			return;
		}
		try {
			await this.app.workspace.getLeaf(true).openFile(file);
		} catch (error) {
			new Notice("Could not open the base file. Enable its core plugin first.");
			console.error("Easy Paper Importer: could not open literature base", error);
		}
	}

	private openPluginSettings(): void {
		const setting = (this.app as AppWithSettings).setting;
		setting?.openTabById?.(this.manifest.id);
	}

	/** Reveal the overview pane, or open a new one when none is open. */
	private async openOverview(): Promise<void> {
		const [existing] = this.app.workspace.getLeavesOfType(OVERVIEW_VIEW_TYPE);
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		await this.app.workspace.getLeaf(true).setViewState({ type: OVERVIEW_VIEW_TYPE, active: true });
	}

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
		delete rest.indexReminderAt;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, rest as Partial<EasyPaperSettings>);
		this.settings.additionalPaperDomains = Array.isArray(this.settings.additionalPaperDomains)
			? parsePaperDomains(this.settings.additionalPaperDomains.filter(domain => typeof domain === "string").join("\n")) ?? [] : [];
	}

	async saveSettings() {
		// Preserve other keys (e.g. index) already in data.json
		await updatePluginData(this, existing => ({ ...existing, ...this.settings }));
		for (const leaf of this.app.workspace.getLeavesOfType(OVERVIEW_VIEW_TYPE)) {
			if (leaf.view instanceof PaperOverviewView) leaf.view.refresh();
		}
	}
}
