import { validateCompanionConfig } from "../../src/companion/protocol";
import { PUBLISHER_ORIGINS, PUBLISHERS } from "../../src/publishers";
import { origin, storedSites } from "./sites";

const setup = document.querySelector<HTMLTextAreaElement>("#setup")!;
const vault = document.querySelector<HTMLInputElement>("#vault")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const access = document.querySelector<HTMLParagraphElement>("#access")!;
const publisherNames = document.querySelector<HTMLParagraphElement>("#publishers")!;
const save = document.querySelector<HTMLButtonElement>("#save")!;
const test = document.querySelector<HTMLButtonElement>("#test")!;
const grant = document.querySelector<HTMLButtonElement>("#grant")!;
const customSites = document.querySelector<HTMLDivElement>("#custom-sites")!;
const disconnect = document.querySelector<HTMLButtonElement>("#disconnect")!;

publisherNames.textContent = PUBLISHERS.map((publisher) => publisher.name).join(", ") + ".";

async function refresh(): Promise<void> {
	const stored = await browser.storage.local.get("companion");
	try {
		const config = validateCompanionConfig(stored.companion);
		vault.value = config.vault;
		test.disabled = false; disconnect.disabled = false;
	} catch { vault.value = ""; test.disabled = true; disconnect.disabled = true; }
	const granted = await browser.permissions.contains({ origins: PUBLISHER_ORIGINS });
	access.textContent = granted ? "Access granted. Reload paper tabs after setup." : "Grant access to import papers and PDFs.";
	grant.hidden = granted;
	customSites.replaceChildren();
	for (const host of await storedSites()) {
		const row = document.createElement("p");
		const enabled = await browser.permissions.contains({ origins: [origin(host)] });
		row.append(document.createTextNode(`${host}${enabled ? "" : " (access revoked)"} `));
		const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Remove";
		remove.setAttribute("aria-label", `Remove ${host}`);
		remove.addEventListener("click", () => {
			void browser.runtime.sendMessage({ type: "site-remove", host }).then((result) => {
				if ((result as { error?: string })?.error) throw new Error();
				return refresh();
			}).catch(() => { status.textContent = "Could not remove site."; });
		});
		row.append(remove); customSites.append(row);
	}
}

save.addEventListener("click", () => {
	void (async () => {
		save.disabled = true;
		try {
			let parsed: unknown;
			try { parsed = JSON.parse(setup.value); } catch { throw new Error("Paste the Firefox pairing setup from Obsidian."); }
			const config = validateCompanionConfig(parsed);
			await browser.runtime.sendMessage({ type: "disconnect" });
			await browser.storage.local.set({ companion: config });
			setup.value = "";
			status.textContent = "Vault saved. Test the connection.";
			await refresh();
		} catch { status.textContent = "Invalid setup. Copy the Firefox pairing setup from Obsidian again."; }
		finally { save.disabled = false; }
	})();
});

test.addEventListener("click", () => {
	void (async () => {
		test.disabled = true; status.textContent = "Connecting… Obsidian may ask to open.";
		try {
			const result = await browser.runtime.sendMessage({ type: "test" }) as { connected?: boolean; error?: string } | null;
			status.textContent = result?.connected ? "Connected." : result?.error || "Could not connect. Check Obsidian's plugin settings.";
		} catch { status.textContent = "Could not connect. Reload the extension and retry."; }
		finally { test.disabled = false; }
	})();
});

grant.addEventListener("click", () => {
	void browser.permissions.request({ origins: PUBLISHER_ORIGINS }).then(refresh).catch(() => { access.textContent = "Access was not granted. You can retry here."; });
});
disconnect.addEventListener("click", () => {
	void browser.runtime.sendMessage({ type: "disconnect" }).then(() => browser.storage.local.remove("companion")).then(() => {
		setup.value = ""; status.textContent = "Disconnected. Revoke the old connection in Obsidian if this Firefox installation is no longer trusted.";
		return refresh();
	}).catch(() => { status.textContent = "Could not disconnect. Reload the extension and retry."; });
});
void refresh().catch(() => { status.textContent = "Could not load settings. Reload this page."; });
