import { Notice, View } from "obsidian";
import type { App } from "obsidian";
import type EasyPaperImporter from "./main";
import { detectPaper } from "./paper-detection";
import { importBrowserPaper, safeHttpUrl } from "./browser-import";
import { DoiInputModal } from "./ui/doi-modal";

export interface Webview extends HTMLElement {
	getURL(): string;
	executeJavaScript(code: string): Promise<unknown>;
}

type ObsidianInternals = App & {
	internalPlugins?: { getEnabledPluginById(id: string): unknown };
};

export async function openScholar(app: App): Promise<void> {
	if (!(app as ObsidianInternals).internalPlugins?.getEnabledPluginById("webviewer")) {
		// Google Scholar and Web viewer are product names.
		// eslint-disable-next-line obsidianmd/ui/sentence-case
		new Notice("Enable Web viewer in Settings → Core plugins to browse Google Scholar.");
		return;
	}
	await app.workspace.getLeaf(true).setViewState({
		type: "webviewer", active: true,
		state: { url: "https://scholar.google.com/", navigate: true },
	});
}

async function downloadPdf(webview: Webview, pageUrl: string, url: string): Promise<Uint8Array> {
	if (!safeHttpUrl(url) || new URL(url).origin !== new URL(pageUrl).origin || webview.getURL() !== pageUrl) {
		throw new Error("The PDF is not available from the current page.");
	}
	// shortcut: same-origin browser fetch preserves login and browser security; cross-origin PDFs need manual attachment.
	const script = `(async () => {
		const controller = new AbortController();
		globalThis.__easyPaperImporterPdfAbort = controller;
		const timer = setTimeout(() => controller.abort(), 30000);
		try {
			const response = await fetch(${JSON.stringify(url)}, { credentials: 'include', mode: 'same-origin', signal: controller.signal });
			if (!response.ok || !response.body) throw new Error('PDF request failed');
			const reader = response.body.getReader();
			const chunks = [];
			let total = 0;
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				total += value.byteLength;
				if (total > 50 * 1024 * 1024) { await reader.cancel(); throw new Error('PDF too large'); }
				chunks.push(value);
			}
			const bytes = new Uint8Array(total);
			let offset = 0;
			for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
			return bytes;
		} finally {
			clearTimeout(timer);
			if (globalThis.__easyPaperImporterPdfAbort === controller) delete globalThis.__easyPaperImporterPdfAbort;
		}
	})()`;
	const result = await webview.executeJavaScript(script);
	if (ArrayBuffer.isView(result)) return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
	if (Object.prototype.toString.call(result) === "[object ArrayBuffer]") return new Uint8Array(result as ArrayBuffer);
	throw new Error("The browser could not return PDF data.");
}

export class WebViewerImporter {
	private busy = false;
	private active = true;
	private downloadView?: Webview;

	constructor(private plugin: EasyPaperImporter) {}

	dispose(): void {
		this.active = false;
		if (this.downloadView) {
			void this.downloadView.executeJavaScript("globalThis.__easyPaperImporterPdfAbort?.abort()").catch(() => {});
		}
	}

	async importCurrent(viewOverride?: View): Promise<void> {
		if (this.busy || !this.active) return;
		const view = (viewOverride ?? this.plugin.app.workspace.getActiveViewOfType(View)) as (View & { webview?: Webview }) | null;
		const webview = view?.getViewType() === "webviewer" ? view.webview : undefined;
		if (!webview || typeof webview.getURL !== "function" || typeof webview.executeJavaScript !== "function") {
			new Notice("Open a paper in the web viewer first.");
			return;
		}
		this.busy = true;
		try {
			const url = webview.getURL();
			const html = await webview.executeJavaScript("document.head ? document.head.outerHTML : ''");
			if (!this.active) return;
			if (typeof html !== "string" || webview.getURL() !== url) throw new Error("The browser page changed. Try again.");
			const detection = detectPaper(url, html);
			if (detection.status !== "found") {
				new Notice(detection.status === "ambiguous" ? "Multiple paper identifiers found. Enter a DOI manually." : "No DOI or arXiv ID found. Enter it manually.");
				new DoiInputModal(this.plugin.app, this.plugin.settings, this.plugin, (filePath) => {
					void this.plugin.app.workspace.openLinkText(filePath, "", "split");
				}).open();
				return;
			}
			const result = await importBrowserPaper(this.plugin, { url, html, download: async (pdfUrl) => {
				this.downloadView = webview;
				try { return await downloadPdf(webview, url, pdfUrl); }
				finally { this.downloadView = undefined; }
			} }, () => this.active);
			if (result && this.active) await this.plugin.app.workspace.openLinkText(result.filePath, "", "split");
		} catch (error) {
			if (this.active) new Notice(`Error importing paper: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.busy = false;
		}
	}
}
