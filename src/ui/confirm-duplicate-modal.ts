import { App, Modal, ButtonComponent, Notice, TFile } from "obsidian";

export class ConfirmDuplicateModal extends Modal {
    private resolve!: (v: boolean | "opened") => void;
    public result: Promise<boolean | "opened">;

    constructor(app: App, private existingPath: string, private duplicateType: string) {
        super(app);
        this.result = new Promise((res) => (this.resolve = res));
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.createEl("h3", { text: "Duplicate import detected" });
        contentEl.createEl("p", { text: `A paper with matching ${this.duplicateType} already exists: ${this.existingPath}` });
        const btnRow = contentEl.createDiv();
        new ButtonComponent(btnRow)
            .setButtonText("Open existing note")
            .onClick(async () => {
                const file = this.app.vault.getAbstractFileByPath(this.existingPath);
                if (!(file instanceof TFile)) { new Notice("The existing note is no longer available."); return; }
                try {
                    await this.app.workspace.getLeaf(false).openFile(file);
                    this.resolve("opened");
                    this.close();
                } catch (error) {
                    new Notice(`Could not open existing note: ${error instanceof Error ? error.message : String(error)}`);
                }
            });
        new ButtonComponent(btnRow)
            .setButtonText("Cancel")
            .onClick(() => {
                this.resolve(false);
                this.close();
            });
        new ButtonComponent(btnRow)
            .setButtonText("Import anyway")
            .setCta()
            .onClick(() => {
                this.resolve(true);
                this.close();
            });
    }

    onClose() {
        const { contentEl } = this;
        contentEl.empty();
        // Resolve with false if closed without clicking "Import anyway"
        this.resolve(false);
    }

    // convenience helper
    openAndWait(): Promise<boolean | "opened"> {
        this.open();
        return this.result;
    }
}
