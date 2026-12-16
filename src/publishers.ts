type Publisher = { name: string; pages: string[]; pdfs: string[]; article: RegExp };

export const PUBLISHERS: Publisher[] = [
	{ name: "Springer", pages: ["link.springer.com", "link.springernature.com"], pdfs: ["link.springer.com", "link.springernature.com", "media.springernature.com", "static-content.springer-cdn.com"], article: /^\/(?:article|chapter|book|content\/pdf)\// },
	{ name: "Elsevier", pages: ["www.sciencedirect.com", "sciencedirect.com"], pdfs: ["www.sciencedirect.com", "sciencedirect.com", "pdf.sciencedirectassets.com"], article: /^\/science\/article\// },
	{ name: "IEEE", pages: ["ieeexplore.ieee.org"], pdfs: ["ieeexplore.ieee.org"], article: /^\/(?:document|abstract\/document|stamp|stampPDF)\// },
	{ name: "ACM", pages: ["dl.acm.org"], pdfs: ["dl.acm.org"], article: /^\/doi\// },
	{ name: "arXiv", pages: ["arxiv.org", "www.arxiv.org"], pdfs: ["arxiv.org", "www.arxiv.org"], article: /^\/(?:abs|pdf)\// },
	{ name: "MDPI", pages: ["www.mdpi.com", "mdpi.com"], pdfs: ["www.mdpi.com", "mdpi.com", "mdpi-res.com"], article: /^\/\d{4}-\d{3}[\dX]\// },
	{ name: "PubMed Central", pages: ["pmc.ncbi.nlm.nih.gov"], pdfs: ["pmc.ncbi.nlm.nih.gov"], article: /^\/articles\/PMC\d+\/?$/i },
	{ name: "Nature", pages: ["www.nature.com", "nature.com"], pdfs: ["www.nature.com", "nature.com", "media.nature.com", "static-content.springer-cdn.com"], article: /^\/articles\// },
	// ICLR changes its proceedings URL structure across years; rely on the hostname and page metadata instead.
	{ name: "ICLR", pages: ["proceedings.iclr.cc"], pdfs: ["proceedings.iclr.cc"], article: /^\// },
	{ name: "CVF Open Access", pages: ["openaccess.thecvf.com"], pdfs: ["openaccess.thecvf.com"], article: /^\/(?:content|html)\// },
	{ name: "ACL Anthology", pages: ["aclanthology.org"], pdfs: ["aclanthology.org"], article: /^\/[^/]+\/[^/]+\/?$/ },
	{ name: "PMLR", pages: ["proceedings.mlr.press"], pdfs: ["proceedings.mlr.press"], article: /^\/v\d+\/[^/]+\.html$/ },
];

function httpsUrl(value: string): URL | null {
	try {
		const url = new URL(value);
		return url.protocol === "https:" && !url.username && !url.password && !url.port ? url : null;
	} catch { return null; }
}

export function publisherForPage(value: string): Publisher | undefined {
	const url = httpsUrl(value);
	return url ? PUBLISHERS.find((publisher) => publisher.pages.includes(url.hostname)) : undefined;
}

export function isArticlePage(value: string): boolean {
	const url = httpsUrl(value);
	return Boolean(url && publisherForPage(value)?.article.test(url.pathname));
}

export function approvedPdfUrl(value: string, pageUrl: string): boolean {
	const url = httpsUrl(value);
	return Boolean(url && publisherForPage(pageUrl)?.pdfs.includes(url.hostname));
}

export function publisherPdfLinks(document: Document, pageUrl: string): string[] {
	const page = httpsUrl(pageUrl);
	if (!page || !publisherForPage(pageUrl)) return [];
	const expected: string[] = [];
	const springer = page.pathname.match(/^\/(?:article|chapter)\/(10\..+)$/);
	if (springer?.[1]) expected.push(`/content/pdf/${springer[1]}.pdf`);
	if (page.pathname.startsWith("/science/article/pii/")) expected.push(`${page.pathname.replace(/\/(?:pdfft|pdf)$/, "")}/pdfft`);
	const ieee = page.pathname.match(/^\/(?:abstract\/)?document\/(\d+)/);
	if (page.hostname === "ieeexplore.ieee.org" && ieee?.[1]) expected.push(`/stampPDF/getPDF.jsp?tp=&arnumber=${ieee[1]}`);
	if (page.hostname === "dl.acm.org" && page.pathname.startsWith("/doi/")) {
		const doi = page.pathname.replace(/^\/doi\/(?:abs\/|full\/|pdf\/)?/, "");
		if (doi.startsWith("10.")) expected.push(`/doi/pdf/${doi}`);
	}
	if (page.hostname.endsWith("nature.com") && page.pathname.startsWith("/articles/")) expected.push(`${page.pathname.replace(/\.pdf$/, "")}.pdf`);
	if (page.hostname === "www.mdpi.com" || page.hostname === "mdpi.com") expected.push(`${page.pathname.replace(/\/(?:pdf|htm)\/?$/, "").replace(/\/$/, "")}/pdf`);
	const generated = expected.map((value) => new URL(value, page));
	const links: string[] = [];
	for (const link of Array.from(document.querySelectorAll("a[href]"))) {
		const href = link.getAttribute("href");
		if (!href || href.length > 8192) continue;
		try {
			const url = new URL(href, page);
			// Match the current article's PDF route, never a related paper or cited reference.
			if (url.origin === page.origin && generated.some((target) => target.pathname === url.pathname &&
				(!ieee || target.searchParams.get("arnumber") === url.searchParams.get("arnumber")))) links.push(url.href);
		} catch { /* Ignore malformed page links. */ }
		if (links.length >= 16) break;
	}
	links.push(...generated.map((url) => url.href));
	return [...new Set(links)].slice(0, 16);
}

export const PUBLISHER_ORIGINS = [...new Set(PUBLISHERS.flatMap((publisher) => [...publisher.pages, ...publisher.pdfs]))].map((host) => `https://${host}/*`);
