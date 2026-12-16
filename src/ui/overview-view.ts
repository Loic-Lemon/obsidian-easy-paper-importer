import { ItemView, WorkspaceLeaf } from "obsidian";
import type EasyPaperImporter from "../main";
import { collectPaperEntries, formatAuthors, groupPapersByDay, groupPapersByMonth } from "../overview";
import type { PaperEntry } from "../overview";

export const OVERVIEW_VIEW_TYPE = "easy-paper-overview";

type AppWithSettings = { setting?: { openTabById?(id: string): void } };

/** A timeline of the notes in the paper folder, newest first. */
export class PaperOverviewView extends ItemView {
	private plugin: EasyPaperImporter;
	private refreshTimer?: number;

	constructor(leaf: WorkspaceLeaf, plugin: EasyPaperImporter) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return OVERVIEW_VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Paper overview";
	}

	getIcon(): string {
		return "library";
	}

	async onOpen(): Promise<void> {
		const refresh = () => this.queueRefresh();
		this.registerEvent(this.app.vault.on("create", refresh));
		this.registerEvent(this.app.vault.on("delete", refresh));
		this.registerEvent(this.app.vault.on("rename", refresh));
		this.registerEvent(this.app.metadataCache.on("changed", refresh));
		this.registerEvent(this.app.metadataCache.on("resolved", refresh));
		this.render();
	}

	async onClose(): Promise<void> {
		if (this.refreshTimer !== undefined) window.clearTimeout(this.refreshTimer);
	}

	/** Coalesce bursts of vault events into one render. */
	private queueRefresh(): void {
		if (this.refreshTimer !== undefined) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = undefined;
			this.render();
		}, 150);
	}

	/** Re-read settings and vault state without waiting for a vault event. */
	refresh(): void {
		if (this.refreshTimer !== undefined) {
			window.clearTimeout(this.refreshTimer);
			this.refreshTimer = undefined;
		}
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		const folder = this.plugin.settings.paperFolder.trim();
		const attachments = this.plugin.settings.pdfFolder.trim() || `${folder}/Attachments`;
		const entries = collectPaperEntries(this.app, folder, attachments === folder ? "" : attachments);
		contentEl.empty();
		contentEl.addClass("easy-paper-overview");
		const inner = contentEl.createDiv({ cls: "easy-paper-overview-inner" });

		const header = inner.createDiv({ cls: "easy-paper-overview-header" });
		header.createEl("h2", { text: "Recently added" });
		header.createDiv({ cls: "easy-paper-overview-count", text: entries.length === 1 ? "1 paper" : `${entries.length} papers` });

		if (entries.length === 0) {
			this.renderEmpty(inner, folder);
			return;
		}

		for (const month of groupPapersByMonth(entries)) {
			const monthEl = inner.createEl("section", { cls: "easy-paper-overview-month" });
			const heading = monthEl.createEl("h3", { cls: "easy-paper-overview-month-title" });
			heading.createSpan({ text: month.label });
			heading.createSpan({ cls: "easy-paper-overview-month-count", text: String(month.entries.length) });

			const timeline = monthEl.createEl("ol", { cls: "easy-paper-timeline" });
			for (const day of groupPapersByDay(month.entries)) {
				const dayEl = timeline.createEl("li", { cls: "easy-paper-timeline-day" });
				if (day.isToday) dayEl.addClass("is-today");
				if (day.startsWeek) dayEl.addClass("is-week-start");
				dayEl.createDiv({ cls: "easy-paper-timeline-day-label", text: day.label });

				const papers = dayEl.createEl("ul", { cls: "easy-paper-timeline-papers" });
				for (const entry of day.entries) this.renderEntry(papers, entry);
			}
		}
	}

	private renderEmpty(parent: HTMLElement, folder: string): void {
		const missing = folder.length > 0 && !this.app.vault.getAbstractFileByPath(folder);
		const where = folder ? `"${folder}"` : "this vault";
		parent.createEl("p", {
			cls: "easy-paper-overview-empty",
			text: missing
				? `The paper folder ${where} does not exist in this vault. Choose a folder in settings.`
				: `No papers in ${where} yet. Import one from a DOI or the browser to start your timeline.`,
		});
		const actions = parent.createDiv({ cls: "easy-paper-overview-actions" });
		const settingsButton = actions.createEl("button", { text: "Open settings" });
		settingsButton.addEventListener("click", () => this.openPluginSettings());
	}

	private openPluginSettings(): void {
		const setting = (this.app as AppWithSettings).setting;
		setting?.openTabById?.(this.plugin.manifest.id);
	}

	private renderEntry(list: HTMLElement, entry: PaperEntry): void {
		const item = list.createEl("li", { cls: "easy-paper-timeline-paper" });
		const open = () => { void this.app.workspace.openLinkText(entry.file.path, "", "tab"); };
		item.addEventListener("click", open);

		// A plain element, not a button: themes restyle buttons with fixed heights that clip wrapped titles.
		const title = item.createDiv({ cls: "easy-paper-timeline-title", text: entry.title });
		title.setAttribute("role", "link");
		title.tabIndex = 0;
		title.addEventListener("keydown", (event) => {
			if (event.key !== "Enter") return;
			event.preventDefault();
			open();
		});

		const meta = [formatAuthors(entry.authors), entry.journal, entry.year ? String(entry.year) : ""]
			.filter(Boolean)
			.join(" · ");
		if (meta) item.createDiv({ cls: "easy-paper-timeline-meta", text: meta });
	}
}
