import { Notice, Setting } from "obsidian";
import type { CompanionConnection } from "./connection";

export function renderCompanionSettings(container: HTMLElement, connection: CompanionConnection, refresh: () => void): void {
	new Setting(container).setName("Firefox companion").setHeading();
	container.createEl("p", { text: "Install the separate Firefox companion to import papers and PDFs using your existing browser session. Passwords and login cookies stay in Firefox." });
	new Setting(container)
		.setName("Enable Firefox connection")
		.setDesc("Allow the paired Firefox extension to save papers into this vault through a local connection on this computer.")
		.addToggle(toggle => toggle.setValue(connection.enabled).onChange(async enabled => {
			await connection.setEnabled(enabled);
			refresh();
		}));
	new Setting(container)
		.setName("Connection status")
		.setDesc(connection.status)
		.addButton(button => button.setButtonText("Copy Firefox setup").setDisabled(!connection.enabled).onClick(async () => {
			try {
				await connection.copySetup();
				new Notice("Paste the setup into the Firefox companion settings. Keep it private.");
			} catch { new Notice("Could not copy setup. Enable the connection and try again."); }
		}))
		.addButton(button => button.setButtonText("Revoke connection").onClick(async () => {
			await connection.revoke();
			refresh();
		}));
	let port = String(connection.port);
	new Setting(container)
		.setName("Connection port")
		.setDesc("Change only if another vault or application uses this port. Copy the setup into Firefox again after changing it.")
		.addText(text => text.setValue(port).onChange(value => { port = value; }))
		.addButton(button => button.setButtonText("Apply").onClick(async () => {
			try {
				if (!/^\d+$/.test(port)) throw new Error();
				await connection.setPort(Number(port));
				refresh();
			} catch { new Notice("Choose a port between 1024 and 65535."); }
		}));
}
