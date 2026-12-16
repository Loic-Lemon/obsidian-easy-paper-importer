import { App, FuzzySuggestModal, Notice, PluginSettingTab, Setting, TFile, TFolder, TextComponent, TextAreaComponent } from "obsidian";
import EasyPaperImporter from "./main";
import { renderCompanionSettings } from "./companion/settings";
import { parsePaperDomains } from "./browser-domains";

export interface EasyPaperSettings {
	/** Folder in the vault where paper notes are saved. */
	paperFolder: string;
	noteTitleFormat: string;
	metadataFields: string[];
	includeImportDate: boolean;
	includePdfField: boolean;
	/** Frontmatter property name used for the downloaded PDF link. */
	pdfFieldName: string;
	templateFilePath?: string;
	confirmDuplicateImports: boolean;
	customProperties: string[];
	bibtexDoiField: string;
	downloadPdfs: boolean;
	pdfFolder: string;
	embedPdf: boolean;
	additionalPaperDomains: string[];
	/** Vault path of the Bases file opened by the Open literature base command. */
	literatureBasePath: string;
}

export const DEFAULT_SETTINGS: EasyPaperSettings = {
	paperFolder: "Papers",
	noteTitleFormat: "{{first_authors}}_{{year}}",
	metadataFields: ['title', 'authors', 'year', 'doi'],
	includeImportDate: true,
	includePdfField: true,
	pdfFieldName: "file",
	templateFilePath: "",
	confirmDuplicateImports: true,
	customProperties: [],
	bibtexDoiField: "doi",
	downloadPdfs: true,
	pdfFolder: "",
	embedPdf: false,
	additionalPaperDomains: [],
	literatureBasePath: "",
};

class FolderSuggestModal extends FuzzySuggestModal<TFolder> {
	private onChoose: (folder: TFolder) => void;

	constructor(app: App, onChoose: (folder: TFolder) => void) {
		super(app);
		this.onChoose = onChoose;
	}

	getItems(): TFolder[] {
		const folders: TFolder[] = [];
		const root = this.app.vault.getRoot();
		const recurse = (folder: TFolder) => {
			folders.push(folder);
			for (const child of folder.children) {
				if (child instanceof TFolder) recurse(child);
			}
		};
		recurse(root);
		return folders;
	}

	getItemText(item: TFolder): string {
		return item.path || '/';
	}

	onChooseItem(item: TFolder): void {
		this.onChoose(item);
	}
}

class FileSuggestModal extends FuzzySuggestModal<TFile> {
	private onChoose: (file: TFile) => void;
	private extensions: string[];

	constructor(app: App, onChoose: (file: TFile) => void, extensions: string[] = ["md"]) {
		super(app);
		this.onChoose = onChoose;
		this.extensions = extensions;
	}

	getItems(): TFile[] {
		return this.app.vault.getFiles().filter(f => this.extensions.includes(f.extension));
	}

	getItemText(item: TFile): string {
		return item.path;
	}

	onChooseItem(item: TFile): void {
		this.onChoose(item);
	}
}

export class EasyPaperSettingTab extends PluginSettingTab {
	plugin: EasyPaperImporter;

	constructor(app: App, plugin: EasyPaperImporter) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		renderCompanionSettings(containerEl, this.plugin.companion, () => this.display());

		new Setting(containerEl).setName("Setup basics").setHeading();
		containerEl.createEl("p", {
			text: "Pick where to import your papers and how to name them."
		});

		let folderInput: TextComponent;
		new Setting(containerEl)
			.setName("Folder path")
			.setDesc("Folder where imported paper notes will be created.")
			.addText(t => {
				folderInput = t;
				t.setPlaceholder('Papers')
					.setValue(this.plugin.settings.paperFolder)
					.setDisabled(true);
			})
			.addButton(b => b
				.setButtonText('Browse')
				.onClick(() => {
					new FolderSuggestModal(this.app, (folder) => {
						this.plugin.settings.paperFolder = folder.path;
						void this.plugin.saveSettings();
						folderInput.setValue(folder.path);
					}).open();
				})
			)
			.addButton(b => b
				.setButtonText('Clear')
				.onClick(() => {
					this.plugin.settings.paperFolder = '';
					void this.plugin.saveSettings();
					folderInput.setValue('');
				})
			);
		
		new Setting(containerEl)
			.setName("Note title")
			.setDesc("Define the note title format using metadata keys in double curly braces. E.g. {{title}} - {{authors}} ({{year}}).")
			.addText((text) => text
					.setPlaceholder("{{first_authors}}_{{year}}")
					.setValue(this.plugin.settings.noteTitleFormat)
					.onChange(async (value) => {
						this.plugin.settings.noteTitleFormat = value.trim() || "{{first_authors}}_{{year}}";
						await this.plugin.saveSettings();
					}));

		let domainInput: TextAreaComponent;
		new Setting(containerEl)
			.setName("Additional paper domains")
			.setDesc("Show the browser button on these extra domains and their subdomains. Enter one domain per line.")
			.addTextArea(input => {
				domainInput = input;
				input.setPlaceholder("Library domain").setValue(this.plugin.settings.additionalPaperDomains.join("\n"));
				input.inputEl.rows = 3;
			})
			.addButton(button => button.setButtonText("Save domains").onClick(async () => {
				const domains = parsePaperDomains(domainInput.getValue());
				if (!domains) { new Notice("Enter domain names only, such as library.example.edu."); return; }
				const previous = this.plugin.settings.additionalPaperDomains;
				this.plugin.settings.additionalPaperDomains = domains;
				try { await this.plugin.saveSettings(); }
				catch {
					this.plugin.settings.additionalPaperDomains = previous;
					new Notice("Could not save domains. Try again.");
					return;
				}
				domainInput.setValue(domains.join("\n"));
				this.plugin.floatingPaperButton.refresh();
			}));

		new Setting(containerEl).setName("Metadata").setHeading();
		containerEl.createEl("p", {
			text: "It is important to decide on which metadata you want early to avoid any unnecessary hassle later."
		});

		new Setting(containerEl)
			.setName('Note metadata fields')
			.setDesc('Comma-separated list of metadata keys to include. Incorrect metadata keys will be ignored.')
			.addText(t => t
				.setPlaceholder('Title, authors, DOI, year')
				.setValue(this.plugin.settings.metadataFields.join(', '))
				.onChange(async v => {
				this.plugin.settings.metadataFields = v.split(',').map(s => s.trim()).filter(Boolean);
				await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Include import date')
			.setDesc('Toggle including the date when the paper was imported as part of the note metadata.')
			.addToggle(t => t
				.setValue(this.plugin.settings.includeImportDate)
				.onChange(async v => {
					this.plugin.settings.includeImportDate = v;
					await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('Include PDF field')
			.setDesc('Add a property linking to the downloaded PDF.')
			.addToggle(t => t
				.setValue(this.plugin.settings.includePdfField)
				.onChange(async v => {
					this.plugin.settings.includePdfField = v;
					await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('PDF property name')
			.setDesc('Frontmatter property used for the downloaded PDF link.')
			.addText(t => t
				// "file" is a literal frontmatter property name.
				// eslint-disable-next-line obsidianmd/ui/sentence-case
				.setPlaceholder('file')
				.setValue(this.plugin.settings.pdfFieldName)
				.onChange(async v => {
					this.plugin.settings.pdfFieldName = v.trim() || 'file';
					await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName("Download PDFs")
			.setDesc("Save an available PDF when importing a paper from the browser.")
			.addToggle(t => t.setValue(this.plugin.settings.downloadPdfs).onChange(async value => {
				this.plugin.settings.downloadPdfs = value;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName("PDF attachment folder")
			.setDesc("Leave blank to use an attachments folder inside the paper folder.")
			.addText(t => t.setPlaceholder("Paper folder/attachments").setValue(this.plugin.settings.pdfFolder).onChange(async value => {
				const folder = value.trim();
				if (folder.startsWith("/") || /^[a-z]:[\\/]/i.test(folder) || folder.split(/[\\/]/).includes("..")) {
					new Notice("Choose a folder inside the vault.");
					return;
				}
				this.plugin.settings.pdfFolder = folder;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName("Embed downloaded PDFs")
			.setDesc("Show the PDF in the note body as well as its property.")
			.addToggle(t => t.setValue(this.plugin.settings.embedPdf).onChange(async value => {
				this.plugin.settings.embedPdf = value;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl).setName("Note body").setHeading();
		containerEl.createEl("p", {
			text: "Allow for custom automated note body content on file creation."
		});

		let templateInput: TextComponent;
		new Setting(containerEl)
			.setName('Template file path')
			.setDesc('Set the path to a Markdown file in your vault to use as a template.')
			.addText(t => {
				templateInput = t;
				t.setPlaceholder('No template selected')
					.setValue(this.plugin.settings.templateFilePath || '')
					.setDisabled(true);
			})
			.addButton(b => b
				.setButtonText('Browse')
				.onClick(() => {
					new FileSuggestModal(this.app, (file) => {
						this.plugin.settings.templateFilePath = file.path;
						void this.plugin.saveSettings();
						templateInput.setValue(file.path);
					}).open();
				})
			)
			.addButton(b => b
				.setButtonText('Clear')
				.onClick(() => {
					this.plugin.settings.templateFilePath = '';
					void this.plugin.saveSettings();
					templateInput.setValue('');
				})
			);

		new Setting(containerEl)
			.setName('Custom properties')
			.setDesc('Comma-separated list of custom frontmatter properties to include in new notes (e.g. "tags, comment").')
			.addText(t => t
				.setPlaceholder('Tags, comment')
				.setValue(this.plugin.settings.customProperties.join(', '))
				.onChange(async v => {
					this.plugin.settings.customProperties = v.split(',').map(s => s.trim()).filter(Boolean);
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl).setName("Literature base").setHeading();
		containerEl.createEl("p", {
			text: "Link a base file so it can be opened from the command palette."
		});

		let baseInput: TextComponent;
		new Setting(containerEl)
			.setName("Literature file")
			.setDesc("File opened by the literature base command.")
			.addText(t => {
				baseInput = t;
				t.setPlaceholder("No base file selected")
					.setValue(this.plugin.settings.literatureBasePath || '')
					.setDisabled(true);
			})
			.addButton(b => b
				.setButtonText('Browse')
				.onClick(() => {
					new FileSuggestModal(this.app, (file) => {
						this.plugin.settings.literatureBasePath = file.path;
						void this.plugin.saveSettings();
						baseInput.setValue(file.path);
					}, ["base"]).open();
				})
			)
			.addButton(b => b
				.setButtonText('Clear')
				.onClick(() => {
					this.plugin.settings.literatureBasePath = '';
					void this.plugin.saveSettings();
					baseInput.setValue('');
				})
			);

		new Setting(containerEl).setName("Extras").setHeading();
		containerEl.createEl("p", {
			text: "More functionality."
		});

		new Setting(containerEl)
			.setName('Duplicate check')
			.setDesc('Enable a confirmation prompt when importing a paper that already exists.')
			.addToggle(t => t
				.setValue(this.plugin.settings.confirmDuplicateImports)
				.onChange(async v => {
					this.plugin.settings.confirmDuplicateImports = v;
					await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('BibTeX DOI field')
			.setDesc('Frontmatter property key used to read the DOI for BibTeX export.')
			.addText(t => t
				// "doi" is a frontmatter property name.
				// eslint-disable-next-line obsidianmd/ui/sentence-case
				.setPlaceholder('doi')
				.setValue(this.plugin.settings.bibtexDoiField)
				.onChange(async v => {
					this.plugin.settings.bibtexDoiField = v.trim() || 'doi';
					await this.plugin.saveSettings();
				}));
	}
}
