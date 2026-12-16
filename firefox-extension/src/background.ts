import { validateCompanionConfig, MAX_CHUNK_BYTES, type ImportReply } from "../../src/companion/protocol";
import { normalizePaperIdentifier } from "../../src/paper-detection";
import { citationSource, validatePageCitation, type CitationImport } from "../../src/companion/citation";
import { CompanionClient, ConnectionUnavailable, requestId } from "./client";
import { publisherForPage } from "../../src/publishers";
import { authorizedSite, customHost, origin, reconcileSites, saveSites, storedSites } from "./sites";

type Job = {
	client: CompanionClient; reply: ImportReply; tabId: number; pageUrl: string;
	documentId?: string; offset: number; touched: number; busy: boolean;
};
const jobs = new Map<string, Job>();
const pendingTabs = new Map<number, { cancelled: boolean; pageUrl: string }>();
let starting = false;
let settingsRevision = 0;

async function cancelJobs(predicate: (job: Job) => boolean): Promise<void> {
	const cancelled: Job[] = [];
	for (const [id, job] of jobs) if (predicate(job)) { jobs.delete(id); cancelled.push(job); }
	await Promise.allSettled(cancelled.filter((job) => job.reply.pdfStatus === "needed").map((job) => job.client.post(`/v1/cancel/${job.reply.jobId}`, {})));
}

function invalidateTab(tabId: number): void {
	const pending = pendingTabs.get(tabId);
	if (pending) pending.cancelled = true;
	void cancelJobs((job) => job.tabId === tabId);
}

async function client(): Promise<CompanionClient> {
	const saved = await browser.storage.local.get("companion");
	try { return new CompanionClient(validateCompanionConfig(saved.companion)); }
	catch { throw new Error("Connect a vault in the extension settings first."); }
}

function obsidianUrl(vault: string, file?: string): string {
	const query = new URLSearchParams({ vault, ...(file ? { file } : {}) });
	return `obsidian://open?${query.toString()}`;
}

async function connect(launch: boolean): Promise<CompanionClient> {
	const deadline = Date.now() + 60000;
	const connection = await client();
	try { await connection.probe(); return connection; }
	catch (error) { if (!launch || !(error instanceof ConnectionUnavailable)) throw error; }
	let launchTab: number | undefined;
	try {
		launchTab = (await browser.tabs.create({ url: obsidianUrl(connection.config.vault), active: true })).id;
		while (Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, Math.min(1000, Math.max(0, deadline - Date.now()))));
			const remaining = deadline - Date.now();
			if (remaining <= 0) break;
			try { await connection.probe(Math.min(15000, remaining)); return connection; }
			catch (error) { if (!(error instanceof ConnectionUnavailable)) throw error; }
		}
		throw new Error("Obsidian did not connect. Enable the plugin connection in your chosen vault and retry.");
	} finally {
		if (launchTab !== undefined) await browser.tabs.remove(launchTab).catch(() => {});
	}
}

async function paperSender(sender: ExtensionSender): Promise<{ tabId: number; pageUrl: string }> {
	const tabId = sender.tab?.id;
	if (sender.id !== browser.runtime.id || sender.frameId !== 0 || tabId === undefined || !sender.url || !await authorizedSite(sender.url)) {
		throw new Error("This action is only available on an approved publisher page.");
	}
	const tab = await browser.tabs.get(tabId);
	if (tab.url !== sender.url) throw new Error("The paper page changed. Retry the import.");
	return { tabId, pageUrl: sender.url };
}

function identifier(value: unknown): string {
	if (typeof value !== "string") throw new Error("Enter a DOI or arXiv ID.");
	const normalized = normalizePaperIdentifier(value);
	if (!normalized) throw new Error("Enter a valid DOI or arXiv ID.");
	return normalized;
}

function reply(data: unknown): ImportReply {
	const value = data as ImportReply | null;
	if (!value || typeof value.jobId !== "string" || !/^[a-f0-9]{32}$/.test(value.jobId) || typeof value.filePath !== "string" ||
		typeof value.title !== "string" || typeof value.existing !== "boolean" || !["needed", "saved", "disabled", "failed"].includes(value.pdfStatus)) {
		throw new Error("Obsidian returned an invalid import result.");
	}
	return value;
}

function publicReply(value: ImportReply): object {
	return { jobId: value.jobId, title: value.title, existing: value.existing, pdfStatus: value.pdfStatus };
}

let siteQueue: Promise<void> = Promise.resolve();
function updateSites(action: () => Promise<void>): Promise<void> {
	const next = siteQueue.then(action);
	siteQueue = next.catch(() => {});
	return next;
}
async function refreshTabs(): Promise<void> {
	const tabs = await browser.tabs.query({});
	await Promise.all(tabs.map(async (tab) => {
		if (tab.id === undefined) return;
		if (tab.url && !await authorizedSite(tab.url)) invalidateTab(tab.id);
		await browser.tabs.sendMessage(tab.id, { type: "site-refresh" }).catch(() => {});
	}));
}
async function manageSites(message: Record<string, unknown>): Promise<void> {
	const host = typeof message.host === "string" ? message.host : "";
	if (customHost(`https://${host}/`) !== host || publisherForPage(`https://${host}/`)) throw new Error("This site cannot be changed here.");
	await updateSites(async () => {
		let sites = await storedSites();
		if (message.type === "site-add") {
			if (typeof message.tabId !== "number" || typeof message.pageUrl !== "string" || customHost(message.pageUrl) !== host ||
				(await browser.tabs.get(message.tabId)).url !== message.pageUrl || !await browser.permissions.contains({ origins: [origin(host)] })) {
				throw new Error("The page changed or access was not granted. Try again.");
			}
			const existed = sites.includes(host);
			if (!existed) { sites.push(host); await saveSites(sites); }
			try {
				await reconcileSites();
				if ((await browser.tabs.get(message.tabId)).url !== message.pageUrl) throw new Error("The page changed. Reload the site to activate it.");
				try { await browser.tabs.sendMessage(message.tabId, { type: "site-refresh" }); }
				catch { await browser.scripting.executeScript({ target: { tabId: message.tabId }, files: ["content.js"] }); }
			} catch (error) {
				if (!existed) { await saveSites(sites.filter(value => value !== host)); await reconcileSites(); }
				throw error;
			}
		} else {
			sites = sites.filter(value => value !== host);
			await saveSites(sites);
			invalidateHost(host);
			await refreshTabs();
			await reconcileSites();
			await browser.permissions.remove({ origins: [origin(host)] });
		}
	});
}

async function handle(message: Record<string, unknown>, sender: ExtensionSender): Promise<unknown> {
	if (sender.id === browser.runtime.id && (sender.url === browser.runtime.getURL("popup.html") || sender.url === browser.runtime.getURL("options.html")) &&
		(message.type === "site-add" || message.type === "site-remove")) {
		await manageSites(message); return {};
	}
	if (sender.id === browser.runtime.id && sender.url === browser.runtime.getURL("options.html")) {
		if (message.type === "test") { await connect(true); return { connected: true }; }
		if (message.type === "disconnect") {
			settingsRevision++;
			for (const pending of pendingTabs.values()) pending.cancelled = true;
			await cancelJobs(() => true);
			return {};
		}
	}
	const source = await paperSender(sender);
	if (message.type === "site-check") return { enabled: true };
	if (message.type === "settings") { await browser.runtime.openOptionsPage(); return {}; }
	if (message.type === "status") {
		const normalized = identifier(message.identifier);
		const revision = settingsRevision;
		const connection = await connect(false);
		const data = await connection.post<Omit<ImportReply, "jobId"> | null>("/v1/status", { identifier: normalized });
		if (!data) return {};
		await paperSender(sender);
		if (revision !== settingsRevision) return {};
		const result = reply({ ...data, jobId: requestId() });
		while (jobs.size >= 16) {
			const completed = [...jobs].find(([, job]) => job.reply.pdfStatus !== "needed");
			if (!completed) return {};
			jobs.delete(completed[0]);
		}
		jobs.set(result.jobId, { client: connection, reply: result, ...source, documentId: sender.documentId, offset: 0, touched: Date.now(), busy: false });
		return publicReply(result);
	}
	if (message.type === "bibtex") {
		const connection = await connect(true);
		const data = await connection.post<{ bibtex?: unknown }>("/v1/bibtex", { identifier: identifier(message.identifier) });
		if (typeof data.bibtex !== "string" || data.bibtex.length > 60000) throw new Error("Obsidian returned an invalid citation.");
		return { bibtex: data.bibtex };
	}
	if (message.type === "begin") {
		let paper: string | CitationImport;
		if (message.citation !== undefined) {
			const sourceUrl = citationSource(source.pageUrl);
			const citation = validatePageCitation(message.citation);
			if (message.identifier !== undefined || !citation || !sourceUrl) throw new Error("Invalid paper citation.");
			paper = { citation, sourceUrl };
		} else {
			paper = identifier(message.identifier);
		}
		await cancelJobs((job) => Date.now() - job.touched > 120000);
		if (starting || [...jobs.values()].some((job) => job.reply.pdfStatus === "needed")) throw new Error("Another import is running. Retry when it finishes.");
		starting = true;
		const revision = settingsRevision;
		const pending = { cancelled: false, pageUrl: source.pageUrl };
		const importId = requestId();
		let connection: CompanionClient | undefined;
		pendingTabs.set(source.tabId, pending);
		try {
			connection = await connect(true);
			if (pending.cancelled || revision !== settingsRevision) throw new Error(pending.cancelled ? "The paper page changed. Retry the import." : "Connection settings changed. Retry the import.");
			await paperSender(sender);
			const result = reply(await connection.import(importId, paper, () => !pending.cancelled && revision === settingsRevision));
			let pageCurrent = true;
			try { await paperSender(sender); } catch { pageCurrent = false; }
			if (pending.cancelled || revision !== settingsRevision || !pageCurrent) {
				void connection.post(`/v1/cancel/${result.jobId}`, {}).catch(() => {});
				throw new Error(pending.cancelled || !pageCurrent ? "The paper page changed. Retry the import." : "Connection settings changed. Retry the import.");
			}
			while (jobs.size >= 16) jobs.delete(jobs.keys().next().value!);
			jobs.set(result.jobId, { client: connection, reply: result, ...source, documentId: sender.documentId, offset: 0, touched: Date.now(), busy: false });
			return publicReply(result);
		} catch (error) {
			// A lost begin response must not leave a receiver job blocking the next import.
			void connection?.post(`/v1/cancel/${importId}`, {}).catch(() => {});
			throw error;
		} finally { starting = false; pendingTabs.delete(source.tabId); }
	}
	const job = typeof message.jobId === "string" ? jobs.get(message.jobId) : undefined;
	if (!job || job.tabId !== source.tabId || job.pageUrl !== source.pageUrl || job.documentId !== sender.documentId) throw new Error("Import expired. Select Import paper again.");
	if (job.busy) throw new Error("Wait for the current upload to finish.");
	job.touched = Date.now();
	if (message.type === "open") {
		await browser.tabs.create({ url: obsidianUrl(job.client.config.vault, job.reply.filePath), active: true });
		return {};
	}
	if (message.type === "chunk") {
		if (job.reply.pdfStatus !== "needed" || message.offset !== job.offset || !(message.bytes instanceof ArrayBuffer) ||
			message.bytes.byteLength < 1 || message.bytes.byteLength > MAX_CHUNK_BYTES) throw new Error("Invalid PDF upload. Retry the import.");
		job.busy = true;
		try {
			const chunk = new Uint8Array(message.bytes);
			const result = await job.client.post<{ offset?: unknown }>(`/v1/pdf/${job.reply.jobId}/${job.offset}`, chunk);
			if (result.offset !== job.offset + chunk.length) throw new Error("PDF upload was interrupted. Retry the import.");
			job.offset += chunk.length;
			return { offset: job.offset };
		} finally { job.busy = false; }
	}
	if (message.type === "complete" || message.type === "cancel") {
		job.busy = true;
		try {
			job.reply = reply(await job.client.post(`/v1/${message.type}/${job.reply.jobId}`, {}));
			return publicReply(job.reply);
		} finally { job.busy = false; }
	}
	throw new Error("Unsupported extension action.");
}

browser.runtime.onMessage.addListener((message, sender) => {
	if (!message || typeof message !== "object" || Array.isArray(message)) return undefined;
	return handle(message as Record<string, unknown>, sender).catch((error: unknown) => ({
		error: error instanceof Error ? error.message : "Import failed. Retry the import.",
	}));
});
browser.runtime.onInstalled.addListener(({ reason }) => { if (reason === "install") void browser.runtime.openOptionsPage(); });
browser.tabs.onUpdated.addListener((tabId, change) => { if (change.url !== undefined || change.status === "loading") invalidateTab(tabId); });
browser.tabs.onRemoved.addListener(invalidateTab);

// Permission changes can leave already injected scripts and active jobs behind.
const permissionChanged = () => {
	void updateSites(async () => { await refreshTabs(); await reconcileSites(); }).catch(() => {});
};
browser.permissions.onAdded?.addListener(permissionChanged);
function invalidateHost(host: string): void {
	for (const pending of pendingTabs.values()) if (customHost(pending.pageUrl) === host) pending.cancelled = true;
	void cancelJobs(job => customHost(job.pageUrl) === host);
}
browser.permissions.onRemoved?.addListener((removed) => {
	for (const pattern of removed.origins ?? []) {
		const host = customHost(pattern.replace(/\*$/, ""));
		if (host) invalidateHost(host);
	}
	permissionChanged();
});
if (browser.scripting) void updateSites(reconcileSites).catch(() => {});
