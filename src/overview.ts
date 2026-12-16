import type { App, TFile } from "obsidian";

/** A paper note shown in the overview timeline. */
export interface PaperEntry {
	file: TFile;
	title: string;
	authors: string[];
	journal: string;
	year?: number;
	/** Milliseconds since the epoch, from `date_imported` or the file's creation time. */
	importedAt: number;
}

export interface PaperMonth {
	key: string;
	label: string;
	entries: PaperEntry[];
}

export interface PaperDay {
	key: string;
	label: string;
	isToday: boolean;
	/** First day of its week, used to space week blocks apart. */
	startsWeek: boolean;
	entries: PaperEntry[];
}

function parseImportedAt(value: unknown): number | undefined {
	const time = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
	return Number.isFinite(time) ? time : undefined;
}

function parseYear(value: unknown): number | undefined {
	const year = typeof value === "number" ? value : typeof value === "string" ? Number.parseInt(value.slice(0, 4), 10) : NaN;
	return Number.isInteger(year) ? year : undefined;
}

function parseAuthors(value: unknown): string[] {
	const values = Array.isArray(value) ? value : [value];
	return values
		.filter((name): name is string => typeof name === "string" && name.trim().length > 0)
		.map((name) => name.trim());
}

/** Match whole path segments, so "Papers" does not also match "Papers2/". */
function inFolder(path: string, folder: string): boolean {
	const prefix = folder.replace(/^\/+|\/+$/g, "");
	return !prefix || path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * List paper notes, newest first: everything in the paper folder, plus notes
 * elsewhere that carry a DOI, arXiv ID, or source URL (so papers still show
 * when the folder setting points somewhere else).
 * `date_imported` wins when present; otherwise the file's creation time is used.
 */
export function collectPaperEntries(app: App, folder: string, excludeFolder = ""): PaperEntry[] {
	const excluded = excludeFolder.replace(/^\/+|\/+$/g, "");
	return app.vault.getMarkdownFiles()
		.filter((file) => !(excluded && inFolder(file.path, excluded))
			&& (inFolder(file.path, folder) || isPaperNote(app, file)))
		.map((file) => {
			const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
			const title = typeof frontmatter.title === "string" && frontmatter.title.trim()
				? frontmatter.title.trim()
				: file.basename;
			const journal = typeof frontmatter.journal === "string" ? frontmatter.journal : "";
			return {
				file,
				title,
				authors: parseAuthors(frontmatter.authors),
				journal,
				year: parseYear(frontmatter.year),
				importedAt: parseImportedAt(frontmatter.date_imported) ?? file.stat.ctime,
			};
		})
		.sort((a, b) => b.importedAt - a.importedAt);
}

function isPaperNote(app: App, file: TFile): boolean {
	const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
	return typeof frontmatter?.doi === "string"
		|| typeof frontmatter?.arxiv_id === "string"
		|| typeof frontmatter?.source_url === "string";
}

/** Group an already sorted entry list into month sections, newest month first. */
export function groupPapersByMonth(entries: PaperEntry[]): PaperMonth[] {
	const months = new Map<string, PaperMonth>();
	for (const entry of entries) {
		const date = new Date(entry.importedAt);
		const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
		let month = months.get(key);
		if (!month) {
			month = { key, label: date.toLocaleDateString(undefined, { month: "long", year: "numeric" }), entries: [] };
			months.set(key, month);
		}
		month.entries.push(entry);
	}
	return [...months.values()];
}

function dayKey(date: Date): string {
	return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** Monday-based week identifier. */
function weekKey(date: Date): string {
	const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
	monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
	return dayKey(monday);
}

/** Group an already sorted entry list into day sections, newest day first. */
export function groupPapersByDay(entries: PaperEntry[], now = Date.now()): PaperDay[] {
	const today = new Date(now);
	const yesterday = new Date(now);
	yesterday.setDate(yesterday.getDate() - 1);
	const todayKey = dayKey(today);
	const yesterdayKey = dayKey(yesterday);
	const days = new Map<string, PaperDay>();
	let previousWeek: string | undefined;
	for (const entry of entries) {
		const date = new Date(entry.importedAt);
		const key = dayKey(date);
		let day = days.get(key);
		if (!day) {
			const week = weekKey(date);
			day = {
				key,
				label: key === todayKey ? "Today" : key === yesterdayKey ? "Yesterday"
					: date.toLocaleDateString(undefined, { weekday: "short", day: "numeric" }),
				isToday: key === todayKey,
				startsWeek: week !== previousWeek,
				entries: [],
			};
			previousWeek = week;
			days.set(key, day);
		}
		day.entries.push(entry);
	}
	return [...days.values()];
}

export function formatAuthors(authors: string[]): string {
	if (authors.length === 0) return "";
	if (authors.length <= 3) return authors.join(", ");
	return `${authors[0] ?? ""} et al.`;
}
