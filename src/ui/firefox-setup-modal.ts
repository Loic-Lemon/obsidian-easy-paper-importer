import { App, Modal, Notice, Setting } from "obsidian";
import type { CompanionConnection } from "../companion/connection";

export class FirefoxSetupModal extends Modal {
	constructor(app: App, private connection: CompanionConnection) {
		super(app);
	}

	onOpen(): void {
		this.contentEl.empty();
		this.setTitle("Firefox pairing setup");
		if (!this.connection.enabled) {
			this.contentEl.createEl("p", { text: this.connection.status });
			new Setting(this.contentEl)
				.setDesc("Enable the local connection to let Firefox import papers into this vault.")
				.addButton(button => button.setButtonText("Enable connection").setCta().onClick(async () => {
					button.setDisabled(true);
					try { await this.connection.setEnabled(true); this.onOpen(); }
					catch { button.setDisabled(false); new Notice("Could not enable the Firefox connection. Try again."); }
				}));
			return;
		}
		let setup: string;
		try { setup = this.connection.getSetup(); }
		catch { this.contentEl.createEl("p", { text: this.connection.status }); return; }
		this.contentEl.createEl("p", { text: "Copy this setup into the Firefox companion settings. Keep it private: it grants access to import papers into this vault." });
		new Setting(this.contentEl)
			.setName("Pairing setup")
			.addTextArea(text => {
				text.setValue(setup);
				text.inputEl.readOnly = true;
				text.inputEl.rows = 6;
				text.inputEl.setAttribute("aria-label", "Firefox pairing setup");
				text.inputEl.addEventListener("focus", () => text.inputEl.select());
			});
		new Setting(this.contentEl).addButton(button => button.setButtonText("Copy setup").setCta().onClick(async () => {
			try { await this.connection.copySetup(); new Notice("Firefox setup copied."); }
			catch { new Notice("Could not copy setup. Select the text and copy it manually, or reopen this popup."); }
		}));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
