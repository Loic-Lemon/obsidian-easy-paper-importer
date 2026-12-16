import { type CompanionConfig, PROTOCOL_VERSION } from "../../src/companion/protocol";
import type { CitationImport } from "../../src/companion/citation";

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer): string => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
const fromHex = (value: string): Uint8Array<ArrayBuffer> => Uint8Array.from(value.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

export function requestId(): string { return hex(crypto.getRandomValues(new Uint8Array(16)).buffer); }

export class PairingError extends Error {}
export class ConnectionUnavailable extends Error {}
export class ImportUncertain extends Error {}
class HttpError extends Error { constructor(message: string, readonly status: number) { super(message); } }
function isImportResult(value: unknown, id: string): value is Record<string, unknown> {
	const item = value as Partial<ImportReplyLike> | null;
	return !!item && item.jobId === id && typeof item.filePath === "string" && typeof item.title === "string" &&
		typeof item.existing === "boolean" && ["needed", "saved", "disabled", "failed"].includes(String(item.pdfStatus));
}
type ImportReplyLike = { jobId: string; filePath: string; title: string; existing: boolean; pdfStatus: string };

export class CompanionClient {
	private key: Promise<CryptoKey>;
	private base: string;
	private supportsCitationImport = false;

	constructor(readonly config: CompanionConfig) {
		this.base = `http://127.0.0.1:${config.port}`;
		this.key = crypto.subtle.importKey("raw", fromHex(config.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
	}

	private async digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> { return hex(await crypto.subtle.digest("SHA-256", bytes)); }
	private async signature(message: string): Promise<string> { return hex(await crypto.subtle.sign("HMAC", await this.key, encoder.encode(message))); }
	private async verifies(message: string, proof: unknown): Promise<boolean> {
		return typeof proof === "string" && /^[a-f0-9]{64}$/.test(proof) && crypto.subtle.verify("HMAC", await this.key, fromHex(proof), encoder.encode(message));
	}

	private async fetch(path: string, options: RequestInit = {}, timeout = 15000): Promise<Response> {
		try {
			return await fetch(this.base + path, { ...options, cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(timeout) });
		} catch { throw new ConnectionUnavailable("Cannot connect to Obsidian."); }
	}

	private async bytes(response: Response): Promise<Uint8Array<ArrayBuffer>> {
		if (!response.body) throw new PairingError("Obsidian returned an invalid response.");
		const reader = response.body.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		try {
			while (true) {
				const part = await reader.read();
				if (part.done) break;
				size += part.value.byteLength;
				if (size > 65536) throw new PairingError("Obsidian returned an invalid response.");
				chunks.push(part.value);
			}
		} catch (error) { await reader.cancel().catch(() => {}); throw error; }
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
		return bytes;
	}

	async probe(timeout = 15000): Promise<void> {
		this.supportsCitationImport = false;
		const nonce = requestId();
		const response = await this.fetch(`/v1/challenge?nonce=${nonce}`, {}, timeout);
		let data: unknown;
		try { data = JSON.parse(new TextDecoder().decode(await this.bytes(response))); }
		catch { throw new PairingError("Cannot verify the local connection. Pair Firefox with this vault again."); }
		const challenge = data as { version?: unknown; vaultKey?: unknown; proof?: unknown; citationImportProof?: unknown } | null;
		const proofInput = `server\n${nonce}\n${this.config.vaultKey}`;
		if (!response.ok || !challenge || challenge.version !== PROTOCOL_VERSION || challenge.vaultKey !== this.config.vaultKey ||
			!await this.verifies(proofInput, challenge.proof)) {
			throw new PairingError("Cannot verify the local connection. Pair Firefox with this vault again.");
		}
		this.supportsCitationImport = await this.verifies(`${proofInput}\ncitation-import`, challenge.citationImportProof);
	}

	async post<T>(path: string, data: object | Uint8Array<ArrayBuffer>, timeout = 15000): Promise<T> {
		const bytes = data instanceof Uint8Array ? data : encoder.encode(JSON.stringify(data));
		const nonce = requestId();
		const time = String(Date.now());
		const proof = await this.signature(`${time}\n${nonce}\nPOST\n${path}\n${await this.digest(bytes)}`);
		const response = await this.fetch(path, { method: "POST", headers: {
			"Content-Type": data instanceof Uint8Array ? "application/octet-stream" : "application/json",
			"X-Epi-Time": time, "X-Epi-Nonce": nonce, "X-Epi-Proof": proof,
		}, body: bytes }, timeout);
		let result: Uint8Array<ArrayBuffer>;
		try { result = await this.bytes(response); }
		catch (error) {
			if (error instanceof PairingError) throw error;
			throw new ConnectionUnavailable("The response was interrupted.");
		}
		if (!await this.verifies(`response\n${nonce}\n${response.status}\n${await this.digest(result)}`, response.headers.get("X-Epi-Proof"))) {
			throw new PairingError("Cannot verify the local connection. Pair Firefox with this vault again.");
		}
		let parsed: unknown;
		try { parsed = JSON.parse(new TextDecoder().decode(result)); }
		catch { throw new Error("Obsidian returned an invalid response."); }
		if (!response.ok) {
			const error = (parsed as { error?: unknown } | null)?.error;
			throw new HttpError(typeof error === "string" && error.length <= 300 ? error : "Obsidian could not complete the request.", response.status);
		}
		return parsed as T;
	}

	async import(requestId: string, paper: string | CitationImport, canRecover: () => boolean = () => true): Promise<Record<string, unknown>> {
		if (typeof paper !== "string" && !this.supportsCitationImport) {
			throw new Error("Reload Easy Paper Importer in Obsidian using the latest build to import papers without a DOI or arXiv ID.");
		}
		try {
			const input = typeof paper === "string" ? { identifier: paper } : paper;
			const result = await this.post<Record<string, unknown>>("/v1/import", { requestId, ...input }, 60000);
			if (!isImportResult(result, requestId)) throw new ImportUncertain("Could not confirm the import. Check Obsidian before retrying.");
			return result;
		}
		catch (error) {
			if (error instanceof HttpError && error.status < 500) throw error;
			if (!(error instanceof ConnectionUnavailable) && !(error instanceof HttpError) && !(error instanceof PairingError)) {
				throw new ImportUncertain("Could not confirm the import. Check Obsidian before retrying.");
			}
			if (error instanceof PairingError) throw new ImportUncertain("Could not confirm the import. Check Obsidian before retrying.");
		}
		if (!canRecover()) throw new ImportUncertain("Could not confirm the import. Check Obsidian before retrying.");
		let recovered: Record<string, unknown> | null = null;
		try { recovered = await this.post<Record<string, unknown> | null>(`/v1/recover/${requestId}`, {}, 60000); }
		catch { /* Recovery failed; leave the outcome uncertain. */ }
		if (recovered && isImportResult(recovered, requestId)) return recovered;
		throw new ImportUncertain("Could not confirm the import. Check Obsidian before retrying.");
	}
}
