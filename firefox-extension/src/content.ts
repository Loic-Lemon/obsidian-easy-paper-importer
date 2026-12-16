import { detectPaper } from "../../src/paper-detection";
import { extractPaperMetadata } from "../../src/page-metadata";
import { isArticlePage, publisherForPage, publisherPdfLinks } from "../../src/publishers";
import { transferPdf, uploadPdfBytes, validPdfBytes } from "./pdf";
import { MAX_PDF_BYTES } from "../../src/companion/protocol";
import { currentPaperIdentifier, fetchPageBibtex, pageBibtexLink, pageCitation } from "./page";
import css from "../content.css";

interface Result { jobId?: string; title?: string; existing?: boolean; pdfStatus?: string; bibtex?: string; error?: string }

function errorMessage(error: unknown, fallback: string): string {
	try {
		if (typeof error === "string" && error.trim()) return error;
	} catch { /* Cross-compartment errors may block property access. */ }
	try {
		if (error && typeof error === "object") {
			const message = (error as { message?: unknown }).message;
			if (typeof message === "string" && message.trim()) return message;
		}
	} catch { /* Cross-compartment errors may block property access. */ }
	return fallback;
}

function readFileBytes(file: File): Promise<Uint8Array> {
	// Read binary strings so no ArrayBuffer crosses Firefox's content-script/page boundary.
	return new Promise((resolve, reject) => {
		const bytes = new Uint8Array(file.size);
		const chunkSize = 1024 * 1024;
		let offset = 0;
		const next = () => {
			if (offset >= file.size) { resolve(bytes); return; }
			const end = Math.min(file.size, offset + chunkSize);
			const reader = new FileReader();
			reader.onload = () => {
				try {
					const chunk = reader.result;
					if (typeof chunk !== "string") throw new Error("Could not read the PDF.");
					for (let index = 0; index < chunk.length; index++) bytes[offset + index] = chunk.charCodeAt(index) & 0xff;
					offset += chunk.length;
					next();
				} catch (error) { reject(new Error(errorMessage(error, "Could not read the PDF."))); }
			};
			reader.onerror = () => reject(new Error("Could not read the PDF."));
			reader.onabort = () => reject(new Error("PDF upload was cancelled."));
			// Binary strings avoid Firefox cross-compartment ArrayBuffer errors for page-realm File objects.
			// eslint-disable-next-line @typescript-eslint/no-deprecated
			reader.readAsBinaryString(file.slice(offset, end));
		};
		next();
	});
}

async function send(message: object): Promise<Result> {
	let response: Result | null;
	try { response = await browser.runtime.sendMessage(message) as Result | null; }
	catch (error) { throw new Error(errorMessage(error, "Could not reach the extension. Reload the paper page and retry.")); }
	if (!response || typeof response !== "object") throw new Error("The extension restarted. Reload the paper page.");
	if (response.error) throw new Error(response.error);
	return response;
}

let remove: (() => void) | undefined;
let shownSignature = "";
let allowedCustom = false;
let accessBlocked = false;
let manualPage = "";
let authorizationRevision = 0;

async function authorize(): Promise<void> {
	const revision = ++authorizationRevision;
	const pageUrl = location.href;
	let enabled = false;
	try { enabled = (await send({ type: "site-check" }) as Result & { enabled?: boolean }).enabled === true; } catch { /* Permission revoked or extension unavailable. */ }
	if (location.href !== pageUrl || revision !== authorizationRevision) return;
	allowedCustom = enabled; accessBlocked = !enabled;
	if (!enabled) { remove?.(); remove = undefined; manualPage = ""; }
	else mount();
}


function mount(): void {
	if (accessBlocked || (!publisherForPage(location.href) && !allowedCustom)) return;
	const detection = detectPaper(location.href, extractPaperMetadata(document));
	const citation = detection.status === "not-found" ? pageCitation(document) : null;
	const citationSignature = JSON.stringify(citation);
	const signature = `${location.href}\n${detection.status}\n${detection.status === "found" ? detection.identifier : citationSignature}`;
	if (shownSignature === signature && remove) return;
	remove?.(); remove = undefined; shownSignature = signature;
	if (detection.status !== "found" && !citation && !isArticlePage(location.href) && manualPage !== location.href) return;
	const pageUrl = location.href;
	const host = document.createElement("aside");
	host.setAttribute("aria-label", "Easy Paper Importer");
	const shadow = host.attachShadow({ mode: "closed" });
	const style = document.createElement("style"); style.textContent = css;
	const panel = document.createElement("div"); panel.className = "panel";
	const header = document.createElement("div"); header.className = "header";
	const emblem = document.createElement("span"); emblem.className = "emblem"; emblem.setAttribute("aria-hidden", "true");
	const paperIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	paperIcon.setAttribute("viewBox", "0 0 24 24");
	const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
	path.setAttribute("d", "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5Zm0 0v5h5M9 12h6m-6 4h6");
	paperIcon.append(path);
	const tick = document.createElement("span"); tick.className = "tick"; tick.textContent = "✓";
	emblem.append(paperIcon, tick);
	const title = document.createElement("h2"); title.textContent = "Paper detected";
	header.append(emblem, title);
	const status = document.createElement("div"); status.setAttribute("role", "status"); status.className = "status";
	const manual = document.createElement("input"); manual.type = "text"; manual.placeholder = "DOI or arXiv ID"; manual.setAttribute("aria-label", "DOI or arXiv ID");
	manual.hidden = detection.status === "found" || !!citation;
	if (!manual.hidden) status.textContent = detection.status === "ambiguous" ? "Several identifiers found. Enter the paper identifier." : "Enter the paper identifier.";
	const buttons = document.createElement("div"); buttons.className = "buttons";
	function button(text: string, iconPath?: string): HTMLButtonElement {
		const element = document.createElement("button"); element.type = "button";
		if (iconPath) {
			const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
			svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
			const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
			path.setAttribute("d", iconPath); svg.append(path); element.append(svg);
		}
		const label = document.createElement("span"); label.textContent = text; element.append(label);
		buttons.appendChild(element); return element;
	}
	const importButton = button("Import paper", "M12 3v12m-5-5 5 5 5-5M5 17v4h14v-4"); importButton.className = "primary";
	const importLabel = importButton.querySelector("span")!;
	const copy = button("Copy BibTeX", "M9 9h12v12H9zM15 9V3H3v12h6"); copy.className = "copy";
	const open = button("Open note"); open.className = "open-note"; open.hidden = true;
	const upload = button("Upload PDF", "M12 16V4m-5 5 5-5 5 5M5 20h14"); upload.className = "upload"; upload.hidden = true;
	const settings = button("Settings"); settings.className = "secondary";
	const fileInput = document.createElement("input"); fileInput.type = "file"; fileInput.accept = "application/pdf,.pdf";
	fileInput.hidden = true; fileInput.setAttribute("aria-label", "Choose PDF file");
	panel.append(header, manual, buttons, status, fileInput); shadow.append(style, panel); document.documentElement.appendChild(host);
	let jobId: string | undefined;
	let busy = false;
	let controller: AbortController | undefined;
	const currentIdentifier = (): string => currentPaperIdentifier(document, pageUrl, detection, manual.value);
	function checkCitation() {
		if (!host.isConnected || location.href !== pageUrl || JSON.stringify(pageCitation(document)) !== citationSignature) {
			throw new Error("The paper page changed. Retry the import.");
		}
	}
	const setBusy = (value: boolean) => { panel.classList.toggle("busy", value); panel.setAttribute("aria-busy", String(value)); busy = value; importButton.disabled = value; copy.disabled = value; manual.disabled = value; upload.disabled = value; fileInput.disabled = value; };
	const showResult = (result: Result) => {
		jobId = result.jobId; open.hidden = !jobId;
		upload.hidden = result.pdfStatus !== "failed" || !jobId;
		panel.classList.toggle("upload-available", !upload.hidden);
		panel.classList.add("imported");
		title.textContent = "Paper imported";
		importLabel.textContent = result.pdfStatus === "failed" ? "Retry PDF" : "Retry import";
		importButton.querySelector("path")!.setAttribute("d", "M3 10a9 9 0 1 1 2.7 8M3 4v6h6");
		status.textContent = result.pdfStatus === "saved" ? "Note and PDF saved." : result.pdfStatus === "disabled" ? "Note saved. PDF downloads are disabled in Obsidian." : result.jobId ? "Note saved; PDF unavailable. Check access and retry." : "Note saved; PDF not found.";
	};
	const uploadFile = async (file: File) => {
		if (busy) return;
		setBusy(true); status.textContent = "Checking PDF…";
		let startedJobId: string | undefined;
		try {
			if (file.size === 0) throw new Error("The selected file is empty.");
			if (file.size > MAX_PDF_BYTES) throw new Error("PDF exceeds the 50 MB limit.");
			const bytes = await readFileBytes(file);
			if (!validPdfBytes(bytes)) throw new Error("The selected file is not a valid PDF under 50 MB.");
			open.hidden = true; status.textContent = "Connecting to Obsidian…";
			if (citation) checkCitation();
			const result = await send(citation ? { type: "begin", citation } : { type: "begin", identifier: currentIdentifier() });
			if (!result.jobId) throw new Error("Obsidian returned an invalid import result.");
			startedJobId = result.jobId; jobId = startedJobId;
			if (result.pdfStatus !== "needed") { showResult(result); return; }
			status.textContent = "Uploading PDF…";
			controller = new AbortController();
			const timer = setTimeout(() => controller?.abort(), 120000);
			try {
				await uploadPdfBytes(bytes, async (chunk, offset) => {
					await send({ type: "chunk", jobId: startedJobId, offset, bytes: chunk.buffer });
				}, controller.signal);
				const completed = await send({ type: "complete", jobId: startedJobId });
				showResult(completed);
				if (completed.pdfStatus === "failed") status.textContent = "PDF could not be saved. Select Upload PDF to try another file.";
			} finally { clearTimeout(timer); controller = undefined; }
		} catch (error) {
			if (startedJobId) {
				try { showResult(await send({ type: "cancel", jobId: startedJobId })); }
				catch { /* The job may have expired; keep the upload error below. */ }
			} else if (jobId) open.hidden = false;
			status.textContent = errorMessage(error, "Could not upload the PDF.");
		} finally { setBusy(false); }
	};
	importButton.addEventListener("click", (event) => {
		if (!event.isTrusted || busy) return;
		void (async () => {
			setBusy(true); open.hidden = true; status.textContent = "Connecting to Obsidian…";
			try {
				const slowTimer = setTimeout(() => {
					if (host.isConnected && location.href === pageUrl && busy) status.textContent = "Import is taking longer…";
				}, 15000);
				let result: Result;
				try {
					if (citation) checkCitation();
					result = await send(citation ? { type: "begin", citation } : { type: "begin", identifier: currentIdentifier() });
				}
				finally { clearTimeout(slowTimer); }
				jobId = result.jobId;
				if (!jobId) throw new Error("Obsidian returned an invalid import result.");
				if (result.pdfStatus !== "needed") { showResult(result); return; }
				status.textContent = "Saving PDF…";
				controller = new AbortController();
				const timer = setTimeout(() => controller?.abort(), 60000);
				try {
					const current = detectPaper(pageUrl, extractPaperMetadata(document));
					if (citation) {
						checkCitation();
					} else if (location.href !== pageUrl || (current.status === "found" && current.identifier !== currentIdentifier())) {
						throw new Error("The paper page changed. Retry the import.");
					}
					await transferPdf([...current.pdfUrls, ...publisherPdfLinks(document, pageUrl)], pageUrl, async (bytes, offset) => {
						await send({ type: "chunk", jobId, offset, bytes: bytes.buffer });
					}, controller.signal);
					showResult(await send({ type: "complete", jobId }));
				} catch (error) {
					showResult(await send({ type: "cancel", jobId }));
					status.textContent = `Note saved; ${errorMessage(error, "PDF unavailable. Retry the import.")}`;
				} finally { clearTimeout(timer); controller = undefined; }
			} catch (error) { status.textContent = errorMessage(error, "Import failed. Retry the import."); }
			finally { setBusy(false); }
		})();
	});
	copy.addEventListener("click", (event) => {
		if (!event.isTrusted || busy) return;
		void (async () => {
			setBusy(true); status.textContent = "Fetching citation…";
			try {
				let bibtex: string | undefined;
				if (citation) {
					checkCitation();
					const link = pageBibtexLink(document, pageUrl);
					if (!link) throw new Error("No BibTeX download was found on this page.");
					bibtex = await fetchPageBibtex(link);
					checkCitation();
				} else {
					bibtex = (await send({ type: "bibtex", identifier: currentIdentifier() })).bibtex;
				}
				if (typeof bibtex !== "string") throw new Error("Citation unavailable.");
				await navigator.clipboard.writeText(bibtex); status.textContent = "BibTeX copied.";
			} catch (error) { status.textContent = errorMessage(error, "Could not copy BibTeX."); }
			finally { setBusy(false); }
		})();
	});
	open.addEventListener("click", (event) => { if (event.isTrusted && jobId) void send({ type: "open", jobId }).catch(() => { status.textContent = "Could not open the note. Retry the import."; }); });
	const uploadClick = (event: MouseEvent) => {
		if (!event.isTrusted || busy) return;
		fileInput.value = "";
		fileInput.click();
	};
	const fileChange = () => { const file = fileInput.files?.[0]; if (file && !busy) void uploadFile(file); };
	upload.addEventListener("click", uploadClick);
	fileInput.addEventListener("change", fileChange);
	settings.addEventListener("click", (event) => { if (event.isTrusted) void send({ type: "settings" }).catch(() => { status.textContent = "Open settings from the extension's toolbar icon."; }); });
	remove = () => { controller?.abort(); upload.removeEventListener("click", uploadClick); fileInput.removeEventListener("change", fileChange); host.remove(); };
	if (detection.status === "found") {
		void send({ type: "status", identifier: detection.identifier }).then((result) => {
			if (host.isConnected && location.href === pageUrl && !busy && !jobId && result.existing) showResult(result);
		}).catch(() => { /* A passive check must not launch Obsidian or interrupt the page. */ });
	}

}

let timer: ReturnType<typeof setTimeout> | undefined;
const refresh = () => { if (timer === undefined) timer = setTimeout(() => { timer = undefined; if (publisherForPage(location.href) && !accessBlocked) mount(); else void authorize(); }, 250); };
new MutationObserver((records) => {
	if (typeof document === "undefined") return;
	if (records.some((record) => document.head?.contains(record.target) ||
		record.target.parentElement?.closest("script") ||
		(record.target instanceof Element && record.target.matches("script")) ||
		Array.from(record.addedNodes).some((node) => node instanceof Element && (node.matches("script") || node.querySelector("script"))))) refresh();
}).observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
addEventListener("popstate", refresh);
addEventListener("hashchange", refresh);
addEventListener("pagehide", () => { authorizationRevision++; allowedCustom = false; remove?.(); remove = undefined; });
addEventListener("pageshow", refresh);
browser.runtime.onMessage?.addListener((message, sender) => {
	if (sender.id !== browser.runtime.id || !message || typeof message !== "object") return undefined;
	const request = message as { type?: string; pageUrl?: string };
	if (request.type === "site-refresh") return authorize().then(() => ({}));
	if (request.type === "manual-entry" && sender.url === browser.runtime.getURL("popup.html") && request.pageUrl === location.href) {
		return (async () => { await authorize(); if (location.href === request.pageUrl && allowedCustom) { manualPage = location.href; shownSignature = ""; mount(); return {}; } throw new Error("Enable this site first."); })();
	}
	return undefined;
});
if (publisherForPage(location.href)) mount(); else void authorize();
setTimeout(refresh, 1500);
