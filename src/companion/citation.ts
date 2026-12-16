export interface PageCitation {
	title: string;
	authors: string[];
	journal: string;
	year: number | null;
	month: number | null;
	volume: string;
	issue: string;
	pages: string;
}

export interface CitationImport {
	citation: PageCitation;
	sourceUrl: string;
}

export function citationSource(value: string): string | null {
	if (value.length > 2048) return null;
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
		return url.origin + url.pathname;
	} catch { return null; }
}

export function validatePageCitation(value: unknown): PageCitation | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const fields = value as Record<string, unknown>;
	const clean = (item: unknown) => typeof item === "string" ? item.replace(/[\p{Cc}]+/gu, " ").trim() : "";
	const title = clean(fields.title);
	if (!title || title.length > 1024 || !Array.isArray(fields.authors) || fields.authors.length > 128) return null;
	const authors = fields.authors.map(clean);
	if (!authors.length || authors.some(author => !author || author.length > 256)) return null;
	const number = (item: unknown, min: number, max: number) =>
		typeof item === "number" && Number.isInteger(item) && item >= min && item <= max ? item : null;
	const citation = {
		title, authors, year: number(fields.year, 1000, 9999), month: number(fields.month, 1, 12),
		journal: clean(fields.journal).slice(0, 512), volume: clean(fields.volume).slice(0, 80),
		issue: clean(fields.issue).slice(0, 80), pages: clean(fields.pages).slice(0, 80),
	};
	return new TextEncoder().encode(JSON.stringify(citation)).length <= 12 * 1024 ? citation : null;
}
