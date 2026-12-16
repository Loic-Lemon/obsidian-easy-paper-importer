import { publisherForPage } from "../../src/publishers";
import { customHost, origin, storedSites } from "./sites";

const site = document.querySelector<HTMLElement>("#site")!;
const status = document.querySelector<HTMLParagraphElement>("#site-status")!;
const enable = document.querySelector<HTMLButtonElement>("#enable-site")!;
const settings = document.querySelector<HTMLButtonElement>("#settings")!;
let tabId: number | undefined;
let pageUrl = "";
let host = "";
let alreadyGranted = false;

async function send(message: object): Promise<void> {
	const result = await browser.runtime.sendMessage(message) as { error?: string } | undefined;
	if (result?.error) throw new Error(result.error);
}

async function refresh(): Promise<void> {
	enable.disabled = true;
	const tab = (await browser.tabs.query({ active: true, currentWindow: true }))[0];
	tabId = tab?.id; pageUrl = tab?.url ?? ""; host = customHost(pageUrl) ?? "";
	const builtIn = !!publisherForPage(pageUrl);
	if (tabId === undefined || !host) { site.textContent = "Site unavailable"; status.textContent = "Open an HTTPS paper website to use this extension."; return; }
	site.textContent = host;
	const granted = await browser.permissions.contains({ origins: [origin(host)] });
	alreadyGranted = granted;
	const enabled = granted && (builtIn || (await storedSites()).includes(host));
	if (builtIn) {
		status.textContent = enabled ? "Supported site enabled." : "Allow this site in Firefox extension permissions and reload the page.";
	} else {
		status.textContent = enabled ? "Publisher added." : "Add this site to import papers from it.";
		enable.disabled = enabled;
	}
}

enable.addEventListener("click", () => {
	if (!host || tabId === undefined) return;
	const capturedHost = host, capturedTab = tabId, capturedUrl = pageUrl, hadPermission = alreadyGranted;
	enable.disabled = true;
	// Firefox requires the permission request to start directly in this click handler.
	void browser.permissions.request({ origins: [origin(capturedHost)] }).then(async (granted) => {
		if (!granted) { enable.disabled = false; status.textContent = "Access was not granted. Try again when ready."; return; }
		try {
			await send({ type: "site-add", host: capturedHost, tabId: capturedTab, pageUrl: capturedUrl });
			await refresh();
		} catch (error) {
			if (!hadPermission) await browser.permissions.remove({ origins: [origin(capturedHost)] }).catch(() => {});
			enable.disabled = false;
			status.textContent = error instanceof Error ? error.message : "Could not enable this site.";
		}
	}).catch(() => { enable.disabled = false; status.textContent = "Could not request site access. Try again."; });
});
settings.addEventListener("click", () => { void browser.runtime.openOptionsPage(); window.close(); });
void refresh().catch(() => { status.textContent = "Could not check site access. Reopen the extension."; });
