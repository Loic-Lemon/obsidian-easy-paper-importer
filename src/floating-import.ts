import { setIcon } from "obsidian";
import type { View } from "obsidian";
import type EasyPaperImporter from "./main";
import { detectPaper } from "./paper-detection";
import { copyPaperBibtex } from "./bibtex";
import type { Webview, WebViewerImporter } from "./web-viewer";

type BrowserView = View & { webview?: Webview };

export class FloatingPaperButton {
	private controls = new Map<BrowserView, { webview: Webview; remove: () => void; refresh: () => void }>();
	private closed = false;

	constructor(private plugin: EasyPaperImporter, private importer: WebViewerImporter) {
		plugin.registerEvent(plugin.app.workspace.on("layout-change", () => this.sync()));
		plugin.registerEvent(plugin.app.workspace.on("active-leaf-change", () => this.sync(true)));
		plugin.register(() => this.dispose());
		plugin.app.workspace.onLayoutReady(() => this.sync());
	}

	dispose(): void {
		this.closed = true;
		for (const control of this.controls.values()) control.remove();
		this.controls.clear();
	}

	private sync(refreshExisting = false): void {
		if (this.closed) return;
		const views = new Set(this.plugin.app.workspace.getLeavesOfType("webviewer").map((leaf) => leaf.view as BrowserView));
		for (const [view, control] of this.controls) {
			if (!views.has(view) || view.webview !== control.webview) {
				control.remove();
				this.controls.delete(view);
			}
		}
		for (const view of views) {
			const webview = view.webview;
			const existing = this.controls.get(view);
			if (existing) {
				if (refreshExisting) existing.refresh();
				continue;
			}
			if (!webview || typeof webview.executeJavaScript !== "function" || typeof webview.getURL !== "function") continue;
			this.attach(view, webview);
		}
	}

	private attach(view: BrowserView, webview: Webview): void {
		const host = view.containerEl;
		const actions = host.ownerDocument.createElement("div");
		actions.className = "easy-paper-floating-actions";
		const button = host.ownerDocument.createElement("button");
		button.type = "button";
		button.className = "easy-paper-floating-button easy-paper-import-button";
		const icon = host.ownerDocument.createElement("span");
		icon.className = "easy-paper-import-icon";
		icon.setAttribute("aria-hidden", "true");
		setIcon(icon, "download");
		const label = host.ownerDocument.createElement("span");
		label.textContent = "Import paper";
		button.append(icon, label);
		button.hidden = true;
		const copy = host.ownerDocument.createElement("button");
		copy.type = "button";
		copy.className = "easy-paper-floating-button easy-paper-bibtex-button";
		const copyIcon = host.ownerDocument.createElement("span");
		copyIcon.className = "easy-paper-import-icon";
		copyIcon.setAttribute("aria-hidden", "true");
		setIcon(copyIcon, "copy");
		const copyLabel = host.ownerDocument.createElement("span");
		copyLabel.textContent = "Copy BibTeX";
		copy.append(copyIcon, copyLabel);
		copy.hidden = true;
		host.classList.add("easy-paper-webviewer");
		actions.append(button, copy);
		host.appendChild(actions);
		let generation = 0;
		let removed = false;
		let visible = false;
		let paperIdentifier: string | null = null;
		let detectedUrl = "";
		const timers = new Set<ReturnType<typeof setTimeout>>();

		const clearTimers = () => { for (const timer of timers) clearTimeout(timer); timers.clear(); };
		const hide = () => { generation++; visible = false; paperIdentifier = null; clearTimers(); button.hidden = true; copy.hidden = true; };
		const update = async () => {
			const current = ++generation;
			button.hidden = true;
			copy.hidden = true;
			paperIdentifier = null;
			try {
				const url = webview.getURL();
				const html = await webview.executeJavaScript("document.head ? document.head.outerHTML : ''");
				if (removed || this.closed || generation !== current || webview.getURL() !== url || typeof html !== "string") return;
				const paper = detectPaper(url, html);
				if (paper.status !== "found") {
					visible = false;
					return;
				}
				paperIdentifier = paper.identifier;
				detectedUrl = url;
				const duplicate = this.plugin.paperIndex.findDuplicate({ doi: paper.identifier, arxivId: paper.identifier });
				const imported = Boolean(duplicate && (duplicate.type === "doi" || duplicate.type === "arxiv"));
				label.textContent = imported ? "Already imported" : "Import paper";
				button.classList.toggle("easy-paper-import-imported", imported);
				button.title = imported ? "Open the note or retry its PDF download" : "Import this paper";
				visible = true;
				button.hidden = false;
				copy.hidden = false;
			} catch {
				// The page may still be loading or the web viewer may have closed.
				visible = false;
			}
		};
		const scheduleRetries = () => {
			if (removed) return;
			for (const delay of [700, 2000, 5000]) {
				const timer = setTimeout(() => {
					timers.delete(timer);
					if (!removed && !visible) void update();
				}, delay);
				timers.add(timer);
			}
		};
		const refresh = () => { clearTimers(); void update(); scheduleRetries(); };
		const click = () => {
			if (button.disabled) return;
			button.disabled = true;
			label.textContent = "Importing…";
			void this.importer.importCurrent(view).finally(() => { button.disabled = false; if (!removed) refresh(); });
		};
		const copyClick = () => {
			if (!paperIdentifier || copy.disabled || webview.getURL() !== detectedUrl) return;
			const identifier = paperIdentifier;
			copy.disabled = true;
			copyLabel.textContent = "Copying…";
			void copyPaperBibtex(identifier).finally(() => { copy.disabled = false; copyLabel.textContent = "Copy BibTeX"; });
		};
		const startEvents = ["did-start-loading", "did-start-navigation"];
		const endEvents = ["dom-ready", "did-navigate", "did-navigate-in-page", "did-stop-loading", "page-title-updated"];
		for (const event of startEvents) webview.addEventListener(event, hide);
		for (const event of endEvents) webview.addEventListener(event, refresh);
		button.addEventListener("click", click);
		copy.addEventListener("click", copyClick);
		this.controls.set(view, { webview, refresh, remove: () => {
			removed = true;
			generation++;
			clearTimers();
			for (const event of startEvents) webview.removeEventListener(event, hide);
			for (const event of endEvents) webview.removeEventListener(event, refresh);
			button.removeEventListener("click", click);
			copy.removeEventListener("click", copyClick);
			actions.remove();
			host.classList.remove("easy-paper-webviewer");
		} });
		refresh();
	}
}
