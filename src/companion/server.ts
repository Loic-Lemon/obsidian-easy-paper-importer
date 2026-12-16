import { createServer } from "http";
import { Buffer } from "buffer";
import type { IncomingMessage, ServerResponse } from "http";
import type { Socket } from "net";
import { MAX_CHUNK_BYTES, MAX_JSON_BYTES, PROTOCOL_VERSION } from "./protocol";
import type { CompanionConfig } from "./protocol";
import { bodyHash, matchesProof, sign } from "./server-crypto";

const EXTENSION_ORIGIN = /^moz-extension:\/\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const NONCE = /^[a-f0-9]{32}$/;
const JOB = "[a-f0-9]{32}";
const PDF_ROUTE = new RegExp(`^/v1/pdf/${JOB}/(?:0|[1-9][0-9]{0,8})$`);
const JOB_ROUTE = new RegExp(`^/v1/(?:complete|cancel)/${JOB}$`);
const RECOVERY_ROUTE = new RegExp(`^/v1/recover/${JOB}$`);
const AUTH_HEADERS = ["content-type", "x-epi-time", "x-epi-nonce", "x-epi-proof"];
const CLOCK_WINDOW = 60_000;
const MAX_NONCES = 1024;

export class CompanionHttpError extends Error {
	constructor(public readonly status: number, message: string) { super(message); }
}

interface ServerOptions {
	config: CompanionConfig;
	handle: (method: string, path: string, body: Uint8Array) => Promise<unknown>;
}

async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
	const length = request.headers["content-length"];
	if (length && (!/^[0-9]+$/.test(length) || Number(length) > limit)) {
		throw new CompanionHttpError(413, "Request too large.");
	}
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of request) {
		const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
		total += bytes.byteLength;
		if (total > limit) throw new CompanionHttpError(413, "Request too large.");
		chunks.push(bytes);
	}
	return Buffer.concat(chunks, total);
}

/** Start the paired receiver; callers own job validation and vault operations. */
export async function startCompanionServer({ config, handle }: ServerOptions): Promise<{ close(): Promise<void> }> {
	if (config.version !== PROTOCOL_VERSION || !/^[a-f0-9]{64}$/.test(config.secret) ||
		!NONCE.test(config.vaultKey) || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
		throw new Error("Invalid Firefox connection configuration.");
	}
	const nonces = new Map<string, number>();
	const sockets = new Set<Socket>();
	let closed = false;
	let closing: Promise<void> | undefined;

	const respond = (response: ServerResponse, status: number, value: unknown, nonce?: string) => {
		if (response.destroyed || response.writableEnded) return;
		const body = JSON.stringify(value === undefined ? {} : value);
		response.statusCode = status;
		response.setHeader("Content-Type", "application/json; charset=utf-8");
		response.setHeader("Cache-Control", "no-store");
		response.setHeader("X-Content-Type-Options", "nosniff");
		if (nonce) response.setHeader("X-Epi-Proof", sign(config.secret, `response\n${nonce}\n${status}\n${bodyHash(body)}`));
		response.end(body);
	};

	const serve = async (request: IncomingMessage, response: ServerResponse) => {
		let authenticatedNonce: string | undefined;
		try {
			if (closed) throw new CompanionHttpError(503, "Connection closed.");
			if (request.headers.host !== `127.0.0.1:${config.port}`) throw new CompanionHttpError(403, "Request refused.");
			const origin = request.headers.origin;
			if (origin && !EXTENSION_ORIGIN.test(origin)) throw new CompanionHttpError(403, "Request refused.");
			if (origin) {
				response.setHeader("Access-Control-Allow-Origin", origin);
				response.setHeader("Vary", "Origin");
				response.setHeader("Access-Control-Expose-Headers", "X-Epi-Proof");
			}
			const rawUrl = request.url ?? "";
			if (!rawUrl.startsWith("/")) throw new CompanionHttpError(400, "Invalid request.");
			const url = new URL(rawUrl, `http://127.0.0.1:${config.port}`);
			const path = url.pathname;
			if (url.origin !== `http://127.0.0.1:${config.port}` || rawUrl.split("?")[0] !== path) {
				throw new CompanionHttpError(400, "Invalid request.");
			}
			const challenge = path === "/v1/challenge";
			const pdf = PDF_ROUTE.test(path);
			const recovery = RECOVERY_ROUTE.test(path);
			const operation = path === "/v1/status" || path === "/v1/import" || path === "/v1/bibtex" || pdf || JOB_ROUTE.test(path) || recovery;
			if (!challenge && !operation) throw new CompanionHttpError(404, "Unknown operation.");
			if (!challenge && url.search) throw new CompanionHttpError(400, "Invalid request.");

			if (request.method === "OPTIONS") {
				const method = request.headers["access-control-request-method"];
				const headers = String(request.headers["access-control-request-headers"] ?? "").toLowerCase().split(",").map(value => value.trim()).filter(Boolean);
				if (!origin || method !== (challenge ? "GET" : "POST") || headers.some(header => !AUTH_HEADERS.includes(header))) {
					throw new CompanionHttpError(403, "Request refused.");
				}
				response.setHeader("Access-Control-Allow-Methods", challenge ? "GET" : "POST");
				response.setHeader("Access-Control-Allow-Headers", AUTH_HEADERS.join(", "));
				response.statusCode = 204;
				response.end();
				return;
			}
			if (challenge) {
				const nonce = url.searchParams.get("nonce") ?? "";
				if (request.method !== "GET" || !NONCE.test(nonce) || [...url.searchParams.keys()].length !== 1) {
					throw new CompanionHttpError(400, "Invalid challenge.");
				}
				const challenge = `server\n${nonce}\n${config.vaultKey}`;
				respond(response, 200, { version: PROTOCOL_VERSION, vaultKey: config.vaultKey,
					proof: sign(config.secret, challenge),
					citationImportProof: sign(config.secret, `${challenge}\ncitation-import`) });
				return;
			}
			if (request.method !== "POST") throw new CompanionHttpError(405, "Method not allowed.");
			const time = request.headers["x-epi-time"];
			const nonce = request.headers["x-epi-nonce"];
			const proof = request.headers["x-epi-proof"];
			if (typeof time !== "string" || !/^[0-9]{13}$/.test(time) || Math.abs(Date.now() - Number(time)) > CLOCK_WINDOW ||
				typeof nonce !== "string" || !NONCE.test(nonce) || typeof proof !== "string") {
				throw new CompanionHttpError(401, "Authentication failed.");
			}
			const type = String(request.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
			if (type !== (pdf ? "application/octet-stream" : "application/json")) throw new CompanionHttpError(415, "Invalid content type.");
			const body = await readBody(request, pdf ? MAX_CHUNK_BYTES : MAX_JSON_BYTES);
			if (!matchesProof(sign(config.secret, `${time}\n${nonce}\nPOST\n${path}\n${bodyHash(body)}`), proof)) {
				throw new CompanionHttpError(401, "Authentication failed.");
			}
			authenticatedNonce = nonce;
			const now = Date.now();
			for (const [key, expires] of nonces) if (expires <= now) nonces.delete(key);
			if (nonces.has(nonce)) throw new CompanionHttpError(409, "Request already received.");
			if (nonces.size >= MAX_NONCES) throw new CompanionHttpError(429, "Too many requests. Retry shortly.");
			// A future timestamp can remain valid for two clock windows.
			nonces.set(nonce, now + 2 * CLOCK_WINDOW);
			if ((path === "/v1/import" || recovery) && request.complete) request.socket.setTimeout(75_000);
			const result = await handle("POST", path, body);
			if (!closed && !request.aborted) respond(response, 200, result, nonce);
		} catch (error) {
			const safe = error instanceof CompanionHttpError;
			respond(response, safe ? error.status : 500, { error: safe ? error.message : "Paper operation failed. Retry from Firefox." }, authenticatedNonce);
			if (!request.complete) request.resume();
		} finally {
			if ((request.url === "/v1/import" || request.url?.match(RECOVERY_ROUTE)) && !response.destroyed) {
				response.once("finish", () => request.socket.setTimeout(30_000));
				if (response.writableEnded) request.socket.setTimeout(30_000);
			}
		}
	};

	const server = createServer((request, response) => {
		request.on("error", () => response.destroy());
		response.on("error", () => request.destroy());
		void serve(request, response);
	});
	server.requestTimeout = 30_000;
	server.headersTimeout = 10_000;
	server.keepAliveTimeout = 1000;
	server.maxHeadersCount = 30;
	server.maxConnections = 8;
	server.setTimeout(30_000);
	server.on("timeout", (socket: Socket) => { socket.destroy(); });
	server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
	const close = (): Promise<void> => {
		if (closing) return closing;
		closed = true;
		closing = new Promise(resolve => {
			server.close(() => resolve());
			for (const socket of sockets) socket.destroy();
		});
		return closing;
	};
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(config.port, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
	});
	server.on("error", () => { void close(); });
	return { close };
}
