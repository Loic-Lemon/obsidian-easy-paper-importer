import type { MarkdownView } from "obsidian";
import type EasyPaperImporter from "./main";
import { copyPaperBibtex, notePaperIdentifier } from "./bibtex";

export class NoteBibtexButtons {
    private controls = new Map<MarkdownView, HTMLElement>();
    private closed = false;

    constructor(private plugin: EasyPaperImporter) {
        const workspace = plugin.app.workspace;
        plugin.registerEvent(workspace.on("layout-change", () => this.sync()));
        plugin.registerEvent(workspace.on("active-leaf-change", () => this.sync()));
        plugin.registerEvent(workspace.on("file-open", () => this.sync()));
        plugin.registerEvent(plugin.app.metadataCache.on("changed", () => this.sync()));
        plugin.register(() => this.dispose());
        workspace.onLayoutReady(() => this.sync());
    }

    dispose(): void {
        this.closed = true;
        for (const button of this.controls.values()) button.remove();
        this.controls.clear();
    }

    private sync(): void {
        if (this.closed) return;
        try {
            const views = new Set(this.plugin.app.workspace.getLeavesOfType("markdown")
                .map((leaf) => leaf.view as MarkdownView)
                // Background tabs restored from the saved layout use a deferred placeholder
                // view without addAction or file, so only real views can host the action.
                .filter((view) => typeof view.addAction === "function"));
            for (const [view, button] of this.controls) {
                if (!views.has(view)) { button.remove(); this.controls.delete(view); }
            }
            for (const view of views) {
                let button = this.controls.get(view);
                if (!button) {
                    button = view.addAction("copy", "Copy BibTeX", () => {
                        const identifier = notePaperIdentifier(this.plugin, view.file);
                        if (identifier) void copyPaperBibtex(identifier);
                    });
                    button.classList.add("easy-paper-bibtex-action");
                    this.controls.set(view, button);
                }
                button.hidden = !notePaperIdentifier(this.plugin, view.file);
            }
        } catch (error) {
            console.error("Easy Paper Importer: failed to sync note actions", error);
        }
    }
}
