export type PaperDetection =
	| { status: "found"; identifier: string; pdfUrls: string[] }
	| { status: "ambiguous" | "not-found"; pdfUrls: string[] };

const ARXIV_ID = /^(?:\d{4}\.\d{4,5}|[a-z][a-z.-]*\/\d{7})(?:v\d+)?$/i;

function httpUrl(value: string, base: string): string | null {
	try {
		const url = new URL(value, base);
		if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
		return url.href;
	} catch {
		return null;
	}
}

function decode(value: string): string | null {
	try {
		return decodeURIComponent(value);
	} catch {
		return null;
	}
}

function doi(value: string): string | null {
	let candidate = value.trim().replace(/^doi:\s*/i, "");
	if (/^https?:\/\//i.test(candidate)) {
		try {
			const url = new URL(candidate);
			if (url.hostname.toLowerCase() !== "doi.org" && url.hostname.toLowerCase() !== "dx.doi.org") return null;
			candidate = decode(url.pathname.slice(1)) ?? "";
		} catch {
			return null;
		}
	}
	if (candidate.length > 2048 || Array.from(candidate).some((character) => {
		const code = character.charCodeAt(0);
		return code < 32 || (code >= 127 && code <= 159);
	})) return null;
	return /^10\.\d{4,9}(?:\.\d+)*\/\S+$/i.test(candidate) ? candidate : null;
}

function arxivId(value: string): string | null {
	let candidate = value.trim().replace(/^arxiv:\s*/i, "");
	const arxivDoi = candidate.match(/^10\.48550\/arxiv\.(.+)$/i);
	if (arxivDoi?.[1]) candidate = arxivDoi[1];
	return ARXIV_ID.test(candidate) ? candidate : null;
}

function arxivFromUrl(value: string): string | null {
	try {
		const url = new URL(value);
		const host = url.hostname.toLowerCase();
		if (host !== "arxiv.org" && host !== "www.arxiv.org") return null;
		const match = url.pathname.match(/^\/(?:abs|pdf)\/(.+?)(?:\.pdf)?\/?$/i);
		const id = match?.[1] ? decode(match[1]) : null;
		return id ? arxivId(id) : null;
	} catch {
		return null;
	}
}

/** Normalize one explicitly supplied paper identifier without inspecting a page. */
export function normalizePaperIdentifier(value: string): string | null {
	return arxivFromUrl(value) || arxivId(value) || doi(value);
}

function unique(values: string[], key: (value: string) => string): string[] {
	const seen = new Set<string>();
	return values.filter((value) => {
		const normalized = key(value);
		if (seen.has(normalized)) return false;
		seen.add(normalized);
		return true;
	});
}

/** Identify the current article using its URL and primary document metadata. */
export function detectPaper(pageUrl: string, html: string): PaperDetection {
	const resolvedPageUrl = httpUrl(pageUrl, pageUrl);
	if (!resolvedPageUrl) return { status: "not-found", pdfUrls: [] };

	const doc = new DOMParser().parseFromString(html, "text/html");
	const dois: string[] = [];
	const arxivIds: string[] = [];
	const pdfs: string[] = [];
	const urlDoi = doi(resolvedPageUrl);
	const urlArxiv = arxivFromUrl(resolvedPageUrl);
	if (urlDoi) dois.push(urlDoi);
	if (urlArxiv) arxivIds.push(urlArxiv);

	for (const meta of Array.from(doc.querySelectorAll("meta[name], meta[property]"))) {
		const name = (meta.getAttribute("name") || meta.getAttribute("property") || "").toLowerCase().trim();
		const value = meta.getAttribute("content")?.trim() || "";
		if (!value) continue;
		if (["citation_doi", "dc.identifier", "dc.identifier.doi", "prism.doi"].includes(name)) {
			const candidate = doi(value);
			if (candidate) dois.push(candidate);
		} else if (["citation_arxiv_id", "arxiv_id", "eprints.arxivid"].includes(name)) {
			const candidate = arxivId(value);
			if (candidate) arxivIds.push(candidate);
		} else if (name === "citation_pdf_url") {
			const candidate = httpUrl(value, resolvedPageUrl);
			if (candidate) pdfs.push(candidate);
		}
	}

	for (const link of Array.from(doc.querySelectorAll("link[href]"))) {
		const type = (link.getAttribute("type") || "").split(";")[0]?.trim().toLowerCase();
		if (type !== "application/pdf") continue;
		const candidate = httpUrl(link.getAttribute("href") || "", resolvedPageUrl);
		if (candidate) pdfs.push(candidate);
	}

	const uniqueDois = unique(dois, (value) => value.toLowerCase());
	const arxivDoiIds = uniqueDois.map(arxivId).filter((value): value is string => value !== null);
	const uniqueArxiv = unique([...arxivIds, ...arxivDoiIds], (value) => value.toLowerCase().replace(/v\d+$/, ""));
	if (urlArxiv) pdfs.push(`https://arxiv.org/pdf/${urlArxiv}`);
	const pdfUrls = unique(pdfs, (value) => value);

	if (uniqueDois.length > 1 || uniqueArxiv.length > 1) return { status: "ambiguous", pdfUrls };
	const identifier = uniqueArxiv[0] || uniqueDois[0];
	return identifier ? { status: "found", identifier, pdfUrls } : { status: "not-found", pdfUrls };
}
