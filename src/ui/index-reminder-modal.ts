import { App, Modal, Notice, Setting } from "obsidian";

export class IndexReminderModal extends Modal {
	private completed = false;
	private busy = false;
	constructor(app: App, private rebuild: () => Promise<void>, private later: () => Promise<void>) { super(app); }
	onOpen() {
		this.setTitle("Rebuild paper index?");
		this.contentEl.createEl("p", { text: "It has been a week since the paper index was rebuilt." });
		new Setting(this.contentEl).addButton(b => b.setButtonText("Rebuild index").setCta().onClick(async () => {
			if (this.busy) return;
			this.busy = true;
			b.setDisabled(true);
			try { await this.rebuild(); this.completed = true; this.close(); }
			catch { new Notice("Could not rebuild the paper index. Try again."); }
			finally { this.busy = false; b.setDisabled(false); }
		}));
		new Setting(this.contentEl).addButton(b => b.setButtonText("Later").onClick(() => this.close()));
	}
	onClose() { if (!this.completed && !this.busy) void this.later().catch(() => new Notice("Could not save reminder. Try again.")); this.contentEl.empty(); }
}
