import { MAX_CHUNK_BYTES, MAX_PDF_BYTES } from "../../src/companion/protocol";
import { approvedPdfUrl, publisherForPage } from "../../src/publishers";
import { customHost } from "./sites";

function hasPdfHeader(bytes: Uint8Array): boolean {
	return /^(?:\uFEFF)?[\t\n\f\r ]*%PDF-(?:1\.[0-7]|2\.0)[\t\n\f\r ]/.test(new TextDecoder().decode(bytes.subarray(0, 1024)));
}

export function validPdfBytes(bytes: Uint8Array): boolean {
	return bytes.length > 0 && bytes.length <= MAX_PDF_BYTES && hasPdfHeader(bytes);
}

export async function uploadPdfBytes(
	bytes: Uint8Array<ArrayBufferLike>,
	send: (bytes: Uint8Array<ArrayBuffer>, offset: number) => Promise<void>,
	signal: AbortSignal,
): Promise<void> {
	if (!bytes.length || bytes.length > MAX_PDF_BYTES) throw new Error("PDF exceeds the 50 MB limit.");
	for (let start = 0; start < bytes.length; start += MAX_CHUNK_BYTES) {
		if (signal.aborted) throw new Error("PDF upload was cancelled.");
		const chunk = Uint8Array.from(bytes.subarray(start, start + MAX_CHUNK_BYTES));
		await send(chunk, start);
	}
}

/** Authentication stays browser-managed in the original tab, including Firefox containers. */
export async function transferPdf(
	candidates: string[], pageUrl: string,
	send: (bytes: Uint8Array<ArrayBuffer>, offset: number) => Promise<void>,
	signal: AbortSignal,
): Promise<void> {
	const builtIn = !!publisherForPage(pageUrl);
	const approved = (candidate: string) => {
		if (builtIn) return approvedPdfUrl(candidate, pageUrl);
		try { return !!customHost(pageUrl) && new URL(candidate).origin === new URL(pageUrl).origin && !!customHost(candidate); } catch { return false; }
	};
	for (const candidate of [...new Set(candidates)].slice(0, 16)) {
		if (!approved(candidate)) continue;
		let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBufferLike>> | undefined;
		let offset = 0;
		try {
			const sameOrigin = new URL(candidate).origin === new URL(pageUrl).origin;
			// shortcut: cross-origin PDFs require page CORS; never substitute another Firefox session in background code.
			const response = await fetch(candidate, { credentials: "include", mode: sameOrigin ? "same-origin" : "cors", redirect: sameOrigin && builtIn ? "follow" : "error", signal });
			if (!response.ok || !response.body || !approved(response.url)) { await response.body?.cancel(); continue; }
			reader = response.body.getReader();
			const contentType = (response.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
			if (contentType.includes("html") || contentType.includes("xml")) throw new Error("The website did not return a PDF.");
			const declared = Number(response.headers.get("Content-Length"));
			if (declared > MAX_PDF_BYTES) throw new Error("PDF exceeds the 50 MB limit.");
			let prefix = new Uint8Array(0);
			let verified = false;
			while (true) {
				if (location.href !== pageUrl || signal.aborted) throw new Error("The paper page changed. Retry the import.");
				const part = await reader.read();
				if (part.done) {
					if (!verified) throw new Error("The website did not return a PDF.");
					return;
				}
				let bytes = Uint8Array.from(part.value);
				if (offset + prefix.length + bytes.length > MAX_PDF_BYTES) throw new Error("PDF exceeds the 50 MB limit.");
				if (!verified) {
					const joined = new Uint8Array(prefix.length + bytes.length);
					joined.set(prefix); joined.set(bytes, prefix.length); prefix = joined;
					if (!hasPdfHeader(prefix)) {
						if (prefix.length >= 1024) throw new Error("The website did not return a PDF.");
						continue;
					}
					verified = true; bytes = prefix; prefix = new Uint8Array(0);
				}
				for (let start = 0; start < bytes.length; start += MAX_CHUNK_BYTES) {
					const chunk = bytes.slice(start, start + MAX_CHUNK_BYTES);
					await send(chunk, offset); offset += chunk.length;
				}
			}
		} catch (error) {
			if (offset || signal.aborted || (error instanceof Error && error.message.includes("50 MB"))) throw error;
		} finally { await reader?.cancel().catch(() => {}); }
	}
	throw new Error("PDF unavailable. Check access in Firefox and retry.");
}
