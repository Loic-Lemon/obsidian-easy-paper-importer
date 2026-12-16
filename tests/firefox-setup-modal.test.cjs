const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const esbuild = require("esbuild");
const { JSDOM } = require("jsdom");

test("pairing popup enables the connection explicitly, shows selectable setup, and copies on request", async () => {
	const dom = new JSDOM("<body></body>");
	const document = dom.window.document;
	const notices = [];
	const actions = [];
	const setup = '{"secret":"TEST_PAIRING_ONLY"}';
	let copies = 0;
	let enables = 0;
	let failCopy = false;
	dom.window.HTMLElement.prototype.empty = function () { this.replaceChildren(); };
	dom.window.HTMLElement.prototype.createEl = function (tag, options) {
		const element = document.createElement(tag); element.textContent = options.text; this.append(element); return element;
	};
	class Modal {
		contentEl = document.body;
		setTitle(title) { this.title = title; }
	}
	class Setting {
		constructor(container) { this.container = container; }
		setName() { return this; }
		setDesc() { return this; }
		addButton(configure) {
			const button = { setButtonText(text) { this.text = text; return this; }, setCta() { return this; }, setDisabled() { return this; }, onClick(callback) { this.click = callback; return this; } };
			configure(button); actions.push(button); return this;
		}
		addTextArea(configure) {
			const inputEl = document.createElement("textarea"); this.container.append(inputEl);
			configure({ inputEl, setValue(value) { inputEl.value = value; } }); return this;
		}
	}
	const built = await esbuild.build({ entryPoints: ["src/ui/firefox-setup-modal.ts"], bundle: true, platform: "node", format: "cjs", write: false, external: ["obsidian"] });
	const module = { exports: {} };
	vm.runInNewContext(built.outputFiles[0].text, { module, exports: module.exports, require: () => ({ Modal, Setting, Notice: class { constructor(message) { notices.push(message); } } }) });
	const connection = {
		enabled: false, status: "Disconnected",
		async setEnabled(enabled) { enables++; this.enabled = enabled; },
		getSetup() { return setup; },
		async copySetup() { copies++; if (failCopy) throw Error("Clipboard unavailable"); },
	};
	try {
		const modal = new module.exports.FirefoxSetupModal({}, connection);
		modal.onOpen();
		assert.equal(enables, 0);
		assert.equal(document.querySelector("textarea"), null);
		await actions.find(action => action.text === "Enable connection").click();
		assert.equal(enables, 1);
		const input = document.querySelector("textarea");
		assert.equal(input.value, setup);
		assert.equal(input.readOnly, true);
		input.focus();
		assert.equal(input.selectionEnd - input.selectionStart, setup.length);
		assert.equal(copies, 0);
		await actions.find(action => action.text === "Copy setup").click();
		assert.equal(copies, 1);
		assert.match(notices.at(-1), /copied/);
		failCopy = true;
		await actions.find(action => action.text === "Copy setup").click();
		assert.match(notices.at(-1), /manually/);
		modal.onClose();
		assert.equal(document.body.textContent, "");
	} finally { dom.window.close(); }
});
