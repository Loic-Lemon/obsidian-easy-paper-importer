import { randomBytes } from "crypto";
import type EasyPaperImporter from "../main";
import { attachBrowserPdf, browserImportStatus, prepareBrowserImport } from "../browser-import";
import { fetchPaperBibtex } from "../bibtex";
import { DuplicatePaperError } from "../import-paper";
import { CompanionJobs } from "./jobs";
import { DEFAULT_PORT, PROTOCOL_VERSION, validateCompanionConfig } from "./protocol";
import type { CompanionConfig } from "./protocol";
import { CompanionHttpError, startCompanionServer } from "./server";

const STORAGE_KEY = "easy-paper-importer:firefox-connection";

export class CompanionConnection {
	enabled = false;
	status = "Disconnected";
	private config?: CompanionConfig;
	private server?: Awaited<ReturnType<typeof startCompanionServer>>;
	private jobs?: CompanionJobs;
	private closed = false;
	private tail: Promise<unknown> = Promise.resolve();

	constructor(private plugin: EasyPaperImporter) {
		plugin.register(() => {
			this.closed = true;
			this.jobs?.dispose();
			void this.stop();
		});
	}

	async initialize(): Promise<void> {
		const saved: unknown = this.plugin.app.loadLocalStorage(STORAGE_KEY);
		if (saved && typeof saved === "object") {
			const state = saved as { enabled?: unknown; config?: unknown };
			if (state.config !== undefined || state.enabled === true) {
				try {
					this.config = validateCompanionConfig(state.config);
					this.enabled = state.enabled === true;
				} catch {
					this.status = "Connection setup expired. Enable the connection and pair Firefox again.";
				}
			}
		}
		if (this.enabled) await this.setEnabled(true);
		this.plugin.registerInterval(window.setInterval(() => this.jobs?.expire(), 60000));
	}

	get port(): number { return this.config?.port ?? DEFAULT_PORT; }

	setEnabled(enabled: boolean): Promise<void> {
		return this.change(async () => {
			await this.stop();
			if (this.closed) return;
			this.enabled = enabled;
			if (enabled) {
				this.config ??= this.newConfig();
				this.config.vault = this.plugin.app.vault.getName();
				const jobs = new CompanionJobs({
					prepare: async (identifier, active) => {
						try { return await prepareBrowserImport(this.plugin, identifier, active, false); }
						catch (error) {
							if (error instanceof DuplicatePaperError) throw new CompanionHttpError(409, error.message);
							throw error;
						}
					},
					attach: (prepared, bytes, active) => attachBrowserPdf(this.plugin, prepared, bytes, active),
					bibtex: fetchPaperBibtex,
					status: (identifier) => browserImportStatus(this.plugin, identifier),
				});
				this.jobs = jobs;
				try {
					const server = await startCompanionServer({ config: this.config, handle: (method, path, body) => jobs.handle(method, path, body) });
					if (this.closed) { await server.close(); jobs.dispose(); return; }
					this.server = server;
					this.status = "Ready for Firefox";
				} catch {
					jobs.dispose();
					this.enabled = false;
					this.status = "Could not start the connection. Try another port.";
				}
			} else this.status = "Disconnected";
			this.save();
		});
	}

	async setPort(port: number): Promise<void> {
		if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Choose a port between 1024 and 65535.");
		await this.change(async () => {
			this.config ??= this.newConfig();
			this.config.port = port;
			this.save();
		});
		await this.setEnabled(this.enabled);
	}

	revoke(): Promise<void> {
		return this.change(async () => {
			await this.stop();
			this.enabled = false;
			this.config = this.newConfig(this.port);
			this.status = "Connection revoked. Pair Firefox again to reconnect.";
			this.save();
		});
	}

	getSetup(): string {
		if (!this.enabled || !this.server || !this.config) throw new Error("Enable the Firefox connection first.");
		return JSON.stringify(this.config);
	}

	async copySetup(): Promise<void> {
		await navigator.clipboard.writeText(this.getSetup());
	}

	private newConfig(port = DEFAULT_PORT): CompanionConfig {
		return { version: PROTOCOL_VERSION, vault: this.plugin.app.vault.getName(), vaultKey: randomBytes(16).toString("hex"), port, secret: randomBytes(32).toString("hex") };
	}

	private save(): void {
		if (!this.closed) this.plugin.app.saveLocalStorage(STORAGE_KEY, { enabled: this.enabled, config: this.config });
	}

	private change(action: () => Promise<void>): Promise<void> {
		const result = this.tail.then(action);
		this.tail = result.catch(() => {});
		return result;
	}

	private async stop(): Promise<void> {
		this.jobs?.dispose();
		this.jobs = undefined;
		const server = this.server;
		this.server = undefined;
		if (server) await server.close();
	}
}
