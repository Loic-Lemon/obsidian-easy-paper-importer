# Easy Paper Importer for Firefox

This companion extension is maintained with the Obsidian plugin and installed separately. It adds **Import paper** and **Copy BibTeX** to supported paper pages, including ICLR Proceedings. You can also enable it on additional sites.

## Build and development install

From the repository root, run:

```sh
npm install
npx tsc --noEmit -p firefox-extension/tsconfig.json
node firefox-extension/build.mjs
```

In Firefox, open `about:debugging`, select **This Firefox**, select **Load Temporary Add-on**, and choose `firefox-extension/dist/manifest.json`. Temporary installs are removed when Firefox restarts.

For a distributable unsigned package, run `node firefox-extension/build.mjs --package`. Release Firefox requires a Mozilla-signed package for permanent installation; the unsigned development package is not a signed public release. See [Mozilla signing instructions](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/).

## Connect one vault

1. Install and enable Easy Paper Importer in the destination Obsidian vault.
2. In Obsidian’s command palette, run **Easy Paper Importer: Show Firefox pairing setup**, enable the connection if needed, and select **Copy setup**. You can also copy it from the plugin settings.
3. Open the extension's settings, paste the setup, select **Save vault**, then **Test connection**.
4. Grant the supported publisher permissions and reload existing paper tabs.
5. Sign in normally on the publisher site in Firefox, open an individual paper, and select **Import paper**.

The extension launches Obsidian if needed. Firefox may ask permission to open the application. The publisher tab remains available. Results appear in Firefox; select **Open note** to open the note explicitly.

Your Obsidian settings control note and attachment folders, templates, duplicate handling, and PDF downloads. A PDF failure preserves the paper note and offers **Retry PDF** or **Upload PDF** to send a PDF you saved yourself from the same page. Papers without a DOI or arXiv ID can be imported from standard citation tags in the page, including tags for the title and authors. **Copy BibTeX** uses the paired plugin for a DOI or arXiv ID and the publisher's same-origin BibTeX link for these citation-only pages.

## Enable another site

Open a paper site in Firefox, select the extension's toolbar button, then select **Add publisher** and grant the requested access. Access is for the displayed HTTPS hostname, not its subdomains. The extension shows its controls when it finds an unambiguous paper identifier or standard citation metadata. You can remove access in the extension settings. Firefox's enabled sites are stored locally and are separate from Obsidian's **Additional paper domains** setting.

## Privacy and limitations

On paper pages, the extension checks the paired vault for an existing note to restore the import status after a refresh. This read-only check sends the detected identifier locally and does not launch Obsidian or fetch metadata.

The extension sends the paper identifier or citation fields and source URL, plus any downloaded PDF bytes, to the paired plugin through an authenticated connection to `127.0.0.1`. Source URLs exclude query parameters and fragments. The Obsidian plugin requests metadata and citations from Crossref or arXiv for imports by identifier. Firefox does not send browser login data to Obsidian.

Firefox applies the existing website session to PDF requests. The extension never reads passwords, login cookies, website authentication storage, or website authentication headers. It requests no cookie-reading permission. Pairing setup is stored in the extension's local storage, not Firefox Sync; revoke the pairing in Obsidian to invalidate an old setup.

PDFs are limited to 50 MB. Downloads run in the original article tab so Firefox containers retain their own session. Same-origin PDFs and approved cross-origin PDFs with compatible CORS are supported. A cross-origin PDF that lacks page CORS, an unapproved delivery domain, or a cross-origin redirect fails clearly. The extension does not substitute a background browser session or copy cookies to make such a download work. Publisher support still requires live verification; metadata recognition alone does not prove authenticated PDF access works.

University proxy hosts are not granted automatically; enable the exact HTTPS host if appropriate. For additional sites, only explicitly identified same-origin PDFs are attempted, without redirects. Use **Upload PDF** in the paper panel if that fails. Floating controls appear on paper pages, not inside Firefox's built-in PDF viewer. IEEE article detection also reads the DOI from its embedded article metadata, including metadata added after loading. Only the DOI is extracted from that data; account information and references are excluded. Recognized publisher article pages without a reliable DOI/arXiv ID allow manual identifier entry.

This extension targets Firefox 142 or newer on desktop. Mozilla signing and live publisher/university access verification remain release work. macOS startup and transfer have been exercised through an isolated Firefox profile and a fixture application; actual Obsidian startup and other operating systems still need user-environment checks.

## Verification

From the repository root:

```sh
npm test
npm run lint
npm run build
npx web-ext lint --source-dir firefox-extension/dist --warnings-as-errors
```

The real-Firefox smoke test uses a temporary profile, synthetic login, local HTTPS publisher fixture, and temporary vault. It never opens a user profile or reads a real login. Python Selenium, Firefox, Node, OpenSSL, and (for the macOS startup fixture) Clang are required:

```sh
python3 -m venv /tmp/easy-paper-smoke-env
/tmp/easy-paper-smoke-env/bin/pip install selenium
/tmp/easy-paper-smoke-env/bin/python tests/firefox-smoke.py
/tmp/easy-paper-smoke-env/bin/python tests/firefox-smoke.py --cross-origin --start-on-demand
```

Use `--firefox /path/to/firefox` if Firefox is outside the default macOS application path. Startup tests configure their own profile-local protocol handler. On macOS the helper is a temporary application bundle that receives URL events; it does not change the system's default Obsidian handler. The checks cover authenticated same-origin and approved cross-origin PDFs, exact file bytes, exclusion of credential sentinels, duplicate reuse, BibTeX, the publisher tab remaining available, and starting the receiver on demand.
