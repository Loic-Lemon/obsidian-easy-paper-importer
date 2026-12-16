import { Notice, setIcon } from "obsidian";
import type { View } from "obsidian";
import type EasyPaperImporter from "./main";
import { detectPaper } from "./paper-detection";
import { copyPaperBibtex } from "./bibtex";
import type { Webview, WebViewerImporter } from "./web-viewer";
import { openInDefaultBrowser } from "./web-viewer";
import { showExternalBrowserButton } from "./browser-domains";
import { PAPER_METADATA_SCRIPT } from "./page-metadata";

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

	refresh(): void {
		this.sync(true);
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
		actions.hidden = true;
		actions.setAttribute("role", "region");
		// Easy Paper Importer is the plugin name.
		// eslint-disable-next-line obsidianmd/ui/sentence-case
		actions.setAttribute("aria-label", "Easy Paper Importer");
		const header = host.ownerDocument.createElement("div");
		header.className = "easy-paper-card-header";
		header.hidden = true;
		const emblem = host.ownerDocument.createElement("span");
		emblem.className = "easy-paper-card-emblem";
		emblem.setAttribute("aria-hidden", "true");
		setIcon(emblem, "file-text");
		const title = host.ownerDocument.createElement("h2");
		title.className = "easy-paper-card-title";
		title.textContent = "Paper detected";
		header.append(emblem, title);
		const buttons = host.ownerDocument.createElement("div");
		buttons.className = "easy-paper-card-buttons";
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
		const external = host.ownerDocument.createElement("button");
		external.type = "button";
		external.className = "easy-paper-floating-button easy-paper-external-button";
		external.title = "Open in default browser";
		const externalIcon = host.ownerDocument.createElement("span");
		externalIcon.className = "easy-paper-import-icon";
		externalIcon.setAttribute("aria-hidden", "true");
		setIcon(externalIcon, "arrow-up-right");
		const externalLabel = host.ownerDocument.createElement("span");
		externalLabel.textContent = "Open in browser";
		external.append(externalIcon, externalLabel);
		external.hidden = true;
		const open = host.ownerDocument.createElement("button");
		open.type = "button";
		open.className = "easy-paper-floating-button easy-paper-open-note-button";
		open.textContent = "Open note";
		open.hidden = true;
		host.classList.add("easy-paper-webviewer");
		buttons.append(button, copy, open, external);
		actions.append(header, buttons);
		host.appendChild(actions);
		let generation = 0;
		let removed = false;
		let visible = false;
		let paperIdentifier: string | null = null;
		let detectedUrl = "";
		let notePath: string | null = null;
		const timers = new Set<ReturnType<typeof setTimeout>>();

		const clearTimers = () => { for (const timer of timers) clearTimeout(timer); timers.clear(); };
		const hide = () => { generation++; visible = false; paperIdentifier = null; clearTimers(); button.hidden = true; copy.hidden = true; external.hidden = true; open.hidden = true; actions.hidden = true; notePath = null; };
		const update = async () => {
			const current = ++generation;
			button.hidden = true;
			copy.hidden = true;
			paperIdentifier = null;
			notePath = null;
			open.hidden = true;
			header.hidden = true;
			actions.hidden = true;
			actions.classList.remove("easy-paper-card-imported");
			external.hidden = true;
			try {
				const url = webview.getURL();
				external.hidden = !showExternalBrowserButton(url, this.plugin.settings.additionalPaperDomains);
				actions.hidden = external.hidden;
				const html = await webview.executeJavaScript(PAPER_METADATA_SCRIPT);
				if (removed || this.closed || generation !== current || webview.getURL() !== url || typeof html !== "string") return;
				const paper = detectPaper(url, html);
				external.hidden = !showExternalBrowserButton(url, this.plugin.settings.additionalPaperDomains, paper.status === "found");
				actions.hidden = external.hidden;
				if (paper.status !== "found") {
					visible = false;
					return;
				}
				paperIdentifier = paper.identifier;
				detectedUrl = url;
				const duplicate = this.plugin.paperIndex.findDuplicate({ doi: paper.identifier, arxivId: paper.identifier });
				const imported = Boolean(duplicate && (duplicate.type === "doi" || duplicate.type === "arxiv"));
				label.textContent = imported ? "Retry import" : "Import paper";
				button.classList.toggle("easy-paper-import-imported", imported);
				actions.classList.toggle("easy-paper-card-imported", imported);
				title.textContent = imported ? "Paper imported" : "Paper detected";
				setIcon(emblem, imported ? "check" : "file-text");
				setIcon(icon, imported ? "rotate-ccw" : "download");
				notePath = imported && duplicate ? duplicate.path : null;
				open.hidden = !notePath;
				header.hidden = false;
				actions.hidden = false;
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
		const openClick = () => {
			if (!notePath || removed || this.closed || webview.getURL() !== detectedUrl) return;
			void this.plugin.app.workspace.openLinkText(notePath, "", "split").catch(() => {
				new Notice("Could not open the note.");
			});
		};
		const externalClick = () => {
			const url = webview.getURL();
			if (external.disabled || !showExternalBrowserButton(url, this.plugin.settings.additionalPaperDomains, Boolean(paperIdentifier && url === detectedUrl))) return;
			external.disabled = true;
			void openInDefaultBrowser(url).catch(() => {
				new Notice("Could not open the default browser.");
			}).finally(() => { external.disabled = false; });
		};
		const startEvents = ["did-start-loading", "did-start-navigation"];
		const endEvents = ["dom-ready", "did-navigate", "did-navigate-in-page", "did-stop-loading", "page-title-updated"];
		for (const event of startEvents) webview.addEventListener(event, hide);
		for (const event of endEvents) webview.addEventListener(event, refresh);
		button.addEventListener("click", click);
		copy.addEventListener("click", copyClick);
		external.addEventListener("click", externalClick);
		open.addEventListener("click", openClick);
		this.controls.set(view, { webview, refresh, remove: () => {
			removed = true;
			generation++;
			clearTimers();
			for (const event of startEvents) webview.removeEventListener(event, hide);
			for (const event of endEvents) webview.removeEventListener(event, refresh);
			button.removeEventListener("click", click);
			copy.removeEventListener("click", copyClick);
			external.removeEventListener("click", externalClick);
			open.removeEventListener("click", openClick);
			actions.remove();
			host.classList.remove("easy-paper-webviewer");
		} });
		refresh();
	}
}
