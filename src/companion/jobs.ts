import type { PreparedBrowserImport } from "../browser-import";
import { normalizePaperIdentifier } from "../paper-detection";
import { MAX_CHUNK_BYTES, MAX_PDF_BYTES } from "./protocol";
import type { ImportReply } from "./protocol";
import { CompanionHttpError } from "./server";
import { citationSource, validatePageCitation } from "./citation";
import { normalizePaper, type PaperMetadata } from "../types";

interface ImportOperations {
	status(identifier: string): Omit<ImportReply, "jobId"> | null;
	prepare(paper: string | PaperMetadata, active: () => boolean): Promise<PreparedBrowserImport | null>;
	attach(prepared: PreparedBrowserImport, bytes: Uint8Array, active: () => boolean): Promise<{ filePath: string; pdfPath?: string }>;
	bibtex(identifier: string): Promise<string>;
}

interface Job {
	identifier: string;
	prepared: PreparedBrowserImport;
	reply: ImportReply;
	chunks: Map<number, Uint8Array>;
	size: number;
	touched: number;
}

function json(body: Uint8Array, keys: string[]): Record<string, unknown> {
	try {
		const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
		if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
		if (Object.keys(value).some(key => !keys.includes(key))) throw new Error();
		return value as Record<string, unknown>;
	} catch {
		throw new CompanionHttpError(400, "Invalid import request.");
	}
}

function identifier(value: unknown): string {
	const result = typeof value === "string" ? normalizePaperIdentifier(value) : null;
	if (!result) throw new CompanionHttpError(400, "Enter a valid DOI or arXiv ID.");
	return result;
}

/** Owns only bounded, temporary paper import state for one paired vault. */
export class CompanionJobs {
	private jobs = new Map<string, Job>();
	private active = true;
	private uploading?: string;
	private queued = 0;
	private tail: Promise<unknown> = Promise.resolve();

	constructor(private operations: ImportOperations) {}

	dispose(): void {
		this.active = false;
		this.jobs.clear();
		this.uploading = undefined;
	}

	expire(): void {
		for (const [id, job] of this.jobs) {
			if (Date.now() - job.touched > 10 * 60 * 1000) {
				this.jobs.delete(id);
				if (this.uploading === id) this.uploading = undefined;
			}
		}
	}

	handle(method: string, path: string, body: Uint8Array): Promise<unknown> {
		if (!this.active) return Promise.reject(new CompanionHttpError(503, "The connection is closed."));
		if (this.queued >= 8) return Promise.reject(new CompanionHttpError(429, "An import is already in progress. Retry shortly."));
		this.queued++;
		const result = this.tail.then(() => this.run(method, path, body));
		this.tail = result.catch(() => {});
		return result.finally(() => { this.queued--; });
	}

	private async run(method: string, path: string, body: Uint8Array): Promise<unknown> {
		if (!this.active) throw new CompanionHttpError(503, "The connection is closed.");
		this.expire();
		if (method !== "POST") throw new CompanionHttpError(405, "Unsupported request.");
		if (path === "/v1/status") {
			const input = json(body, ["identifier"]);
			return this.operations.status(identifier(input.identifier));
		}
		if (path === "/v1/bibtex") {
			const input = json(body, ["identifier"]);
			return { bibtex: await this.operations.bibtex(identifier(input.identifier)) };
		}
		const recovery = path.match(/^\/v1\/recover\/([a-f0-9]{32})$/);
		if (recovery) {
			json(body, []);
			const job = this.jobs.get(recovery[1]!);
			if (!job) return null;
			job.touched = Date.now();
			return job.reply;
		}
		if (path === "/v1/import") {
			const input = json(body, ["requestId", "identifier", "citation", "sourceUrl"]);
			const id = input.requestId;
			if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) throw new CompanionHttpError(400, "Invalid import request.");
			let paper: string | PaperMetadata;
			if (input.citation !== undefined || input.sourceUrl !== undefined) {
				const sourceUrl = typeof input.sourceUrl === "string" ? citationSource(input.sourceUrl) : null;
				const citation = validatePageCitation(input.citation);
				if (input.identifier !== undefined || !citation || !sourceUrl || sourceUrl !== input.sourceUrl) {
					throw new CompanionHttpError(400, "Invalid paper citation.");
				}
				paper = normalizePaper({ ...citation, sourceUrl });
			} else {
				paper = identifier(input.identifier);
			}
			const paperId = typeof paper === "string" ? paper : `${paper.sourceUrl}\n${paper.title}`;
			const previous = this.jobs.get(id);
			if (previous) {
				if (previous.identifier !== paperId) throw new CompanionHttpError(409, "This request belongs to another paper.");
				previous.touched = Date.now();
				return previous.reply;
			}
			if (this.jobs.size >= 16) {
				const completed = [...this.jobs].find(([, job]) => job.reply.pdfStatus !== "needed");
				if (completed) this.jobs.delete(completed[0]);
				else throw new CompanionHttpError(429, "Too many active imports. Retry shortly.");
			}
			const prepared = await this.operations.prepare(paper, () => this.active);
			if (!this.active || !prepared) throw new CompanionHttpError(409, "Import cancelled.");
			const reply: ImportReply = {
				jobId: id, filePath: prepared.filePath, title: prepared.paper.title, existing: prepared.existing,
				pdfStatus: prepared.pdfPath ? "saved" : prepared.attachmentError ? "failed" : prepared.downloadPdfs ? "needed" : "disabled",
			};
			this.jobs.set(id, { identifier: paperId, prepared, reply, chunks: new Map(), size: 0, touched: Date.now() });
			return reply;
		}
		const match = path.match(/^\/v1\/(pdf|complete|cancel)\/([a-f0-9]{32})(?:\/(0|[1-9]\d*))?$/);
		if (!match) throw new CompanionHttpError(404, "Unknown request.");
		const [, action, id, rawOffset] = match;
		const job = this.jobs.get(id!);
		if (!job) throw new CompanionHttpError(404, "Import expired. Select import again.");
		job.touched = Date.now();
		if (action === "pdf" && rawOffset !== undefined) {
			if (job.reply.pdfStatus !== "needed") throw new CompanionHttpError(409, "This paper does not need an upload.");
			if (this.uploading && this.uploading !== id) throw new CompanionHttpError(409, "Another PDF is uploading. Retry shortly.");
			const offset = Number(rawOffset);
			if (!Number.isSafeInteger(offset) || !body.length || body.length > MAX_CHUNK_BYTES || offset + body.length > MAX_PDF_BYTES) {
				throw new CompanionHttpError(413, "PDF exceeds the 50 MB limit.");
			}
			const previous = job.chunks.get(offset);
			if (previous && previous.length === body.length && previous.every((byte, i) => byte === body[i])) return { offset: offset + body.length };
			if (offset !== job.size) throw new CompanionHttpError(409, "PDF upload offset changed. Retry the import.");
			this.uploading = id;
			job.chunks.set(offset, body);
			job.size += body.length;
			return { offset: job.size };
		}
		if (rawOffset !== undefined || action === "pdf") throw new CompanionHttpError(404, "Unknown request.");
		json(body, []);
		if (action === "cancel") {
			job.chunks.clear();
			job.size = 0;
			if (this.uploading === id) this.uploading = undefined;
			if (job.reply.pdfStatus === "needed") job.reply.pdfStatus = "failed";
			return job.reply;
		}
		if (job.reply.pdfStatus !== "needed") return job.reply;
		const bytes = new Uint8Array(job.size);
		for (const [offset, chunk] of job.chunks) bytes.set(chunk, offset);
		job.chunks.clear();
		job.size = 0;
		if (this.uploading === id) this.uploading = undefined;
		try {
			const result = await this.operations.attach(job.prepared, bytes, () => this.active);
			job.reply.pdfStatus = result.pdfPath ? "saved" : "failed";
		} catch {
			job.reply.pdfStatus = "failed";
		}
		return job.reply;
	}
}
