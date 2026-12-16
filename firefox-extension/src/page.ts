import { detectPaper, normalizePaperIdentifier, type PaperDetection } from "../../src/paper-detection";
import { extractPaperMetadata } from "../../src/page-metadata";
import { validatePageCitation, type PageCitation } from "../../src/companion/citation";

/** Read the page's own Highwire citation tags, including repeated authors. */
export function pageCitation(document: Document): PageCitation | null {
	const values = new Map<string, Set<string>>();
	for (const tag of document.querySelectorAll('head meta[name^="citation_" i]')) {
		const name = tag.getAttribute("name")!.toLowerCase();
		const value = tag.getAttribute("content")?.trim();
		if (!value) continue;
		const items = values.get(name) ?? new Set<string>();
		items.add(value);
		values.set(name, items);
	}
	const one = (key: string) => {
		const items = values.get(`citation_${key}`);
		return items?.size === 1 ? items.values().next().value : undefined;
	};
	const date = (one("publication_date") || one("date") || "").match(/^(\d{4})(?:[-/](\d{1,2}))?(?:\b|$)/);
	const first = one("firstpage");
	const last = one("lastpage");
	return validatePageCitation({
		title: one("title"),
		authors: Array.from(values.get("citation_author") ?? [], author => {
			const name = author.match(/^([^,]+),\s*([^,]+)$/);
			return name ? `${name[2]} ${name[1]}` : author;
		}),
		journal: one("conference_title") || one("journal_title") || one("journal_abbrev"),
		year: Number(date?.[1]), month: Number(date?.[2]),
		volume: one("volume"), issue: one("issue"),
		pages: first && last && first !== last ? `${first}–${last}` : first || last,
	});
}

export function pageBibtexLink(document: Document, pageUrl: string): string | undefined {
	const origin = new URL(pageUrl).origin;
	const links = new Set<string>();
	for (const element of document.querySelectorAll("a[href], head link[href]")) {
		try {
			const url = new URL(element.getAttribute("href")!, pageUrl);
			if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password) continue;
			const type = element.getAttribute("type")?.split(";")[0]?.trim().toLowerCase();
			if (type === "application/x-bibtex" || /\.bib$/i.test(url.pathname) ||
				(/\/bibtex\/?$/i.test(url.pathname) && /^bibtex$/i.test(element.textContent?.trim() ?? ""))) {
				url.hash = "";
				links.add(url.href);
			}
		} catch { /* Skip malformed links. */ }
	}
	return links.size === 1 ? links.values().next().value : undefined;
}

export async function fetchPageBibtex(url: string): Promise<string> {
	const response = await fetch(url, { mode: "same-origin", credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(10000) });
	if (!response.ok || !response.body) {
		await response.body?.cancel();
		throw new Error("The publisher citation could not be downloaded.");
	}
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let size = 0;
	let citation = "";
	try {
		while (true) {
			const part = await reader.read();
			if (part.done) break;
			size += part.value.byteLength;
			if (size > 60_000) throw new Error("The publisher citation is too large.");
			citation += decoder.decode(part.value, { stream: true });
		}
	} finally { await reader.cancel().catch(() => {}); }
	citation = (citation + decoder.decode()).trim();
	if (!/^@[a-z]+\s*[{(]/i.test(citation)) throw new Error("The publisher did not return a BibTeX citation.");
	return citation;
}

/** Check the live document before metadata lookup or vault writes, including SPA navigation. */
export function currentPaperIdentifier(document: Document, pageUrl: string, initial: PaperDetection, manualValue: string): string {
	if (document.location?.href !== pageUrl) throw new Error("The paper page changed. Retry the import.");
	const fresh = detectPaper(pageUrl, extractPaperMetadata(document));
	if (initial.status === "found") {
		if (fresh.status !== "found" || fresh.identifier.toLowerCase() !== initial.identifier.toLowerCase()) {
			throw new Error("The paper metadata changed. Retry the import.");
		}
		return initial.identifier;
	}
	const identifier = normalizePaperIdentifier(manualValue);
	if (!identifier) throw new Error("Enter a valid DOI or arXiv ID.");
	if (fresh.status === "found" && fresh.identifier.toLowerCase() !== identifier.toLowerCase()) {
		throw new Error("The paper metadata changed. Retry the import.");
	}
	return identifier;
}
