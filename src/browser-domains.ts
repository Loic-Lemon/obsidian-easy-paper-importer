import { PUBLISHERS } from "./publishers";

const PAPER_DOMAINS = [...PUBLISHERS.flatMap(publisher => publisher.pages), "doi.org", "dx.doi.org", "scholar.google.com"];

export function externalBrowserUrl(value: string): string | null {
	try {
		const url = new URL(value);
		return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
	} catch {
		return null;
	}
}

function normalizeDomain(value: string): string | null {
	if (/[\s\\/:?#@]/.test(value) || Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return null;
	try {
		const host = new URL(`https://${value}`).hostname.toLowerCase().replace(/\.$/, "");
		return host.length <= 253 && host.includes(".") && !/^\d+(?:\.\d+){3}$/.test(host) &&
			host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? host : null;
	} catch {
		return null;
	}
}

export function parsePaperDomains(value: string): string[] | null {
	const domains: string[] = [];
	for (const entry of value.split(/[\s,;]+/).filter(Boolean)) {
		const domain = normalizeDomain(entry);
		if (!domain) return null;
		domains.push(domain);
	}
	return [...new Set(domains)];
}

export function showExternalBrowserButton(value: string, additionalDomains: readonly string[] = [], paperDetected = false): boolean {
	const url = externalBrowserUrl(value);
	if (!url) return false;
	if (paperDetected) return true;
	const host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
	return [...PAPER_DOMAINS, ...additionalDomains].some(value => {
		const domain = normalizeDomain(value);
		return domain !== null && (host === domain || host.endsWith(`.${domain}`));
	});
}
