/** Build only the citation fields needed for paper detection, never a raw page snapshot. */
export function extractPaperMetadata(source: Document): string {
	const allowed = ["citation_doi", "dc.identifier", "dc.identifier.doi", "prism.doi", "citation_arxiv_id", "arxiv_id", "eprints.arxivid", "citation_pdf_url"];
	const snapshot = source.implementation.createHTMLDocument("");
	let count = 0;
	for (const meta of Array.from(source.querySelectorAll("head meta[name], head meta[property]"))) {
		const name = (meta.getAttribute("name") || meta.getAttribute("property") || "").trim().toLowerCase();
		if (!allowed.includes(name)) continue;
		const value = meta.getAttribute("content")?.trim() || "";
		if (!value || value.length > 2048 || count++ >= 64) continue;
		const clean = snapshot.createElement("meta");
		clean.setAttribute("name", name);
		clean.setAttribute("content", value);
		snapshot.head.appendChild(clean);
	}
	for (const link of Array.from(source.querySelectorAll("head link[href][type]"))) {
		if ((link.getAttribute("type") || "").split(";")[0]?.trim().toLowerCase() !== "application/pdf") continue;
		const href = link.getAttribute("href") || "";
		if (!href || href.length > 2048 || count++ >= 64) continue;
		const clean = snapshot.createElement("link");
		clean.setAttribute("type", "application/pdf");
		clean.setAttribute("href", href);
		snapshot.head.appendChild(clean);
	}
	// IEEE embeds article metadata as JSON in a script rather than citation meta tags.
	const page = source.location;
	const article = page?.hostname === "ieeexplore.ieee.org" && page.pathname.match(/^\/(?:abstract\/)?document\/(\d+)\/?$/);
	if (article) {
		for (const script of Array.from(source.querySelectorAll("script:not([src])"))) {
			const text = script.textContent || "";
			if (text.length > 2 * 1024 * 1024) continue;
			const assignment = /\bxplGlobal\.document\.metadata\s*=\s*(?=\{)/.exec(text);
			if (!assignment) continue;
			const start = assignment.index + assignment[0].length;
			let depth = 0;
			let quoted = false;
			let escaped = false;
			for (let end = start; end < text.length; end++) {
				const character = text[end];
				if (quoted) {
					if (escaped) escaped = false;
					else if (character === "\\") escaped = true;
					else if (character === '"') quoted = false;
				} else if (character === '"') quoted = true;
				else if (character === "{") depth++;
				else if (character === "}" && --depth === 0) {
					try {
						// Parse data only; never execute the publisher's script.
						const data = JSON.parse(text.slice(start, end + 1)) as { articleNumber?: unknown; doi?: unknown };
						if (data.articleNumber !== undefined &&
							((typeof data.articleNumber !== "string" && typeof data.articleNumber !== "number") || String(data.articleNumber) !== article[1])) break;
						if (typeof data.doi === "string" && data.doi.length <= 2048) {
							const meta = snapshot.createElement("meta");
							meta.name = "citation_doi";
							meta.content = data.doi;
							snapshot.head.appendChild(meta);
						}
					} catch { /* Incomplete or non-JSON metadata stays on the manual-entry path. */ }
					break;
				}
			}
		}
	}
	return snapshot.head.innerHTML;
}

// The self-contained extractor runs inside the Web viewer; only its allowlisted result crosses the boundary.
export const PAPER_METADATA_SCRIPT = `(${extractPaperMetadata.toString()})(document)`;
