import { Notice, View } from "obsidian";
import { shell } from "electron";
import type { App } from "obsidian";
import type EasyPaperImporter from "./main";
import { detectPaper } from "./paper-detection";
import { importBrowserPaper, safeHttpUrl, validPdf } from "./browser-import";
import { DoiInputModal } from "./ui/doi-modal";
import { PAPER_METADATA_SCRIPT } from "./page-metadata";
import { externalBrowserUrl } from "./browser-domains";
export { externalBrowserUrl } from "./browser-domains";

export interface Webview extends HTMLElement {
	getURL(): string;
	executeJavaScript(code: string): Promise<unknown>;
}

type ObsidianInternals = App & {
	internalPlugins?: { getEnabledPluginById(id: string): unknown };
};

export async function openInDefaultBrowser(value: string): Promise<void> {
	const url = externalBrowserUrl(value);
	if (!url) return;
	await shell.openExternal(url);
}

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
			const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
			if (contentType.includes('html') || contentType.includes('xml')) { await response.body.cancel(); throw new Error('Not a PDF'); }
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
			if (!(${validPdf.toString()})(bytes)) throw new Error('Not a PDF');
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

	async importCurrent(viewOverride?: View, expected?: { url: string; identifier: string }): Promise<void> {
		if (this.busy || !this.active) {
			if (expected) new Notice("Cannot retry while another import is running or the plugin is disabled.");
			return;
		}
		const view = (viewOverride ?? this.plugin.app.workspace.getActiveViewOfType(View)) as (View & { webview?: Webview }) | null;
		const webview = view?.getViewType() === "webviewer" ? view.webview : undefined;
		if (expected && (!view || !this.plugin.app.workspace.getLeavesOfType("webviewer").some(leaf => leaf.view === view) || !this.plugin.settings.downloadPdfs)) {
			new Notice("The original paper page is unavailable or PDF downloads are disabled.");
			return;
		}
		if (!webview || typeof webview.getURL !== "function" || typeof webview.executeJavaScript !== "function") {
			new Notice("Open a paper in the web viewer first.");
			return;
		}
		this.busy = true;
		try {
			const url = webview.getURL();
			if (expected && url !== expected.url) throw new Error("The paper page changed. Open the original paper to retry.");
			const html = await webview.executeJavaScript(PAPER_METADATA_SCRIPT);
			if (!this.active) return;
			if (typeof html !== "string" || webview.getURL() !== url) throw new Error("The browser page changed. Try again.");
			const detection = detectPaper(url, html);
			if (expected && (detection.status !== "found" || detection.identifier !== expected.identifier)) throw new Error("The paper changed. Open the original paper to retry.");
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
			} }, () => this.active && (!expected || (this.plugin.settings.downloadPdfs && webview.getURL() === expected.url && this.plugin.app.workspace.getLeavesOfType("webviewer").some(leaf => leaf.view === view))));
			if (result && this.active) {
				await this.plugin.app.workspace.openLinkText(result.filePath, "", "split");
				if (result.pdfStatus === "saved") new Notice("Note and PDF saved.");
				else if (result.pdfStatus === "disabled") new Notice("Note saved. PDF downloads are disabled.");
				else {
					const fragment = webview.ownerDocument.createDocumentFragment();
					fragment.append("Note saved; PDF unavailable. Check access and retry. ");
					const retry = webview.ownerDocument.createElement("button");
					retry.textContent = "Retry PDF";
					fragment.append(retry);
					const notice = new Notice(fragment, 15000);
					retry.addEventListener("click", () => { notice.hide(); void this.importCurrent(view ?? undefined, { url, identifier: detection.identifier }); });
				}
			}
		} catch (error) {
			if (this.active) new Notice(`Error importing paper: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.busy = false;
		}
	}
}
