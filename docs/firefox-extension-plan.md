# Firefox companion extension plan

Status: implemented as plugin/companion 0.1.0; an unsigned development package is available. Mozilla signing and live university/publisher verification remain before a public release.

## Agreed behavior

- The Firefox extension is part of Easy Paper Importer, maintained in this repository and installed separately from the Obsidian plugin.
- The first release must be suitable for other people to use, with documented setup, signed installation, and clear failure messages.
- Firefox imports both the paper note and an available university-access PDF automatically.
- The user signs in through Firefox before importing. The extension does not automate university login.
- Hard constraint: extract only the required paper information and PDF. Never read, copy, store, log, or export university/publisher passwords, login cookies, or other website authentication tokens.
- Floating **Import paper** and **Copy BibTeX** buttons appear on supported individual paper pages.
- Setup grants access to the supported publisher sites together. Access remains limited to an explicit domain list.
- Extension settings store one destination vault. Note folders, PDF folders, templates, naming, and metadata options remain in Obsidian's settings.
- Importing can launch Obsidian and open the configured vault when necessary.
- After importing, Firefox shows the result and an **Open note** button. Saving does not deliberately open the note or switch applications.
- Obsidian's existing public-page import flow remains available, including arXiv. A third action, **Open in default browser**, lets users move a page into their regular browser before signing in.

## User flows

### Setup

1. Install the Obsidian plugin and the Firefox companion extension separately.
2. Enable the Firefox connection in the destination vault's plugin settings. The connection is disabled by default.
3. Copy the vault's connection setup into the extension settings. Show **Destination vault**, connection status, and **Test connection**.
4. Grant the listed publisher permissions during setup. Explain that they enable floating controls and authenticated PDF retrieval.
5. Show how to disconnect Firefox, change the destination vault, and revoke an old connection.

Use a single setup value containing the destination and pairing information where practical. Avoid asking users to find a filesystem path, choose a port, or copy several unrelated values. Advanced port changes are only needed for conflicts.

### Import from Firefox

1. Detect the article's identifier and explicit PDF candidates on the current approved page.
2. On **Import paper**, validate that the request came from the current document and show progress beside the button.
3. Connect to the paired vault. If unavailable, invoke an Obsidian URI to launch that vault, then retry connection for a bounded startup period.
4. Reuse the existing metadata lookup and duplicate detection to create or reuse the note. Return whether a tracked PDF already exists.
5. If a PDF is needed, download it in Firefox using the current browsing session and send the PDF bytes to the plugin.
6. Attach the PDF through the shared vault attachment logic and return the actual saved result.
7. Show **Imported**, **Already imported**, or **Note saved; PDF unavailable**, with **Open note** and a retry action where relevant.

Opening Obsidian may trigger Firefox's external-application permission prompt or temporarily focus Obsidian. Respect those platform behaviors; do not promise invisible startup or repeatedly fight for focus. Preserve the publisher tab and avoid opening the note unless the user selects **Open note**.

### Leave Obsidian for Firefox

- Show **Open in default browser** on detected papers, known paper sites, and domains added through **Additional paper domains**. Include publisher access/login pages, but hide it on unrelated websites. Custom domains include their subdomains and affect only the Obsidian button.
- Open the current page through the system's external-browser mechanism. It opens Firefox when Firefox is the user's default browser.
- The Firefox extension supplies the return step. Browser sessions are not copied between applications.

## Publisher coverage

The first verification set includes SpringerLink/Springer Nature, Elsevier/ScienceDirect, IEEE Xplore, ACM Digital Library, arXiv, MDPI, and Nature. ACM is included because broad computer science coverage requires it.

Use the existing citation metadata detector first. Add small publisher-specific PDF discovery rules only where standard citation metadata and explicit PDF links are insufficient. Maintain a publisher catalog containing page hosts, article page patterns, and verified PDF delivery hosts.

Support both publisher-hosted PDFs and verified publisher/CDN redirects. A separate PDF delivery domain must be reviewed, permissioned, and tested before use. Do not silently request access to arbitrary redirect destinations.

Broader computer science publisher coverage is part of the product direction. Record supported domains and verified cases explicitly; add further major venues through the same catalog and tests. Do not describe every website or university proxy as verified merely because generic metadata detection succeeds.

University-specific domains are not required for ordinary publisher pages that already have an authenticated session. Rewritten university proxy hosts may require additional explicit permission and handling. Detect that case and explain it rather than requesting access to every website or university login domain.

Pages without a reliable DOI or arXiv ID need a clear message and manual identifier entry. Do not guess from cited references or silently import a different paper. Importing identifier-free venue records would require a separate metadata fallback beyond the current plugin's DOI/arXiv pipeline.

## Transfer architecture

### Firefox downloads; Obsidian writes

- Keep authentication, cookies, session headers, signed PDF URLs, and temporary download links inside Firefox.
- Let Firefox apply authentication to its own requests. Do not request the `cookies` permission, call cookie APIs, read `document.cookie`, inspect password fields, or read website authentication storage.
- Do not intercept, copy, or reconstruct `Cookie`, `Set-Cookie`, or website `Authorization` headers. Normal browser-managed authenticated requests are permitted; extracting their credentials is not.
- Extract an explicit allowlist of paper metadata fields and PDF links in the page context. Do not send raw page/head HTML, form contents, or unrelated account data through extension messages, the local receiver, diagnostics, or clipboard output.
- Pass only the validated paper identifier, minimal canonical source information, import request identifier, and PDF bytes to Obsidian.
- Use an authenticated HTTP receiver bound explicitly to `127.0.0.1`, implemented inside the desktop Obsidian plugin with Node's built-in APIs.
- Do not require a separate native helper application or a hosted relay.
- Use `obsidian://` for launching the configured vault and opening the resulting note. Transfer PDF bytes through the local receiver, not a URI or a huge base64 query.
- Firefox's background script owns the connection. Content scripts communicate through extension messaging and do not expose pairing information to the publisher page.
- Use a small versioned protocol and return explicit outcomes. Prevent repeated clicks or network retries from creating duplicate notes or attachments.

### Pairing and local receiver

- Generate a cryptographically random, revocable pairing secret for the destination vault and local installation.
- The pairing secret is generated solely for this plugin connection. It contains no university or publisher credential or session data.
- Verify the paired receiver's identity before transferring article data. A different process occupying the port must not receive the secret or PDF merely because it returns a successful health response.
- Authenticate requests and validate the expected vault identity and protocol version. Never fall back to whichever vault was last active.
- Store the connection configuration locally in Firefox, not Firefox Sync. Keep the plugin's connection credential in device-local, vault-specific storage, outside synced plugin settings and version control.
- The connection uses `App.loadLocalStorage` and `App.saveLocalStorage`, available from Obsidian 1.8.7. Plugin 0.1.0 requires that minimum and records it in the release compatibility mapping.
- Device-local storage is not protection against another untrusted Obsidian plugin or a compromised operating system. Keep the connection narrowly scoped and revocable.
- Restrict HTTP methods, routes, Host, and Origin handling. Do not rely on CORS or an obscure port as authentication.
- Expose only paper import, attachment, citation, connection, and request-status operations needed by this feature. Never expose arbitrary commands, file reads, or caller-selected filesystem paths.
- Choose note and attachment paths from the paired vault's existing settings. Validate request sizes, identifiers, filenames, and PDF content before writing.
- Keep the existing 50 MB PDF limit, bound metadata and individual upload sizes, and cancel timed-out or abandoned work. Bound concurrent PDF work to avoid excessive memory use.
- Send binary data with bounded buffering/chunks. Avoid copying an entire PDF repeatedly through base64 strings or unbounded extension messages.
- Register cleanup for the receiver, connections, timers, and active downloads. Disable or revoke the connection when requested and stop it when the plugin unloads.

### Authenticated PDF retrieval

Follow the existing Web viewer principle: request the PDF within the signed-in browser and let that browser apply authentication automatically. Prefer fetching within the active article's content-script context so the original tab's session is used. In Firefox Manifest V3, content-script fetches follow the page's cross-origin restrictions; host permissions permit elevated cross-origin requests in extension background code, not content scripts. [Mozilla content scripts](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_scripts)

Use approved background requests for cross-origin PDF delivery only after verifying their session behavior. Test same-site cookies, redirects, and Firefox containers rather than assuming a background fetch uses every tab's login state. Never fall back to another account's session or copy raw cookies to Obsidian.

Validate PDF bytes rather than trusting a filename or `Content-Type`. A login form, access-denied page, redirect loop, or bot challenge is a PDF failure. Keep the note, show the specific failure, and offer a retry after the user resolves access in Firefox.

## Code changes

Keep the repository's npm/esbuild tooling. Add `firefox-extension/` for the manifest, TypeScript sources, options page, styles, icons, and extension-specific build configuration. Keep generated extension bundles and packages out of version control.

- `src/main.ts`: register connection lifecycle and commands; keep receiver and feature logic in separate modules.
- `src/settings.ts`: expose connection enablement, setup, status, and revocation. Store connection credentials separately from synced settings.
- New focused connection modules: local receiver, pairing, request validation, protocol handling, and import coordination.
- `src/import-paper.ts`: preserve the shared metadata and duplicate pipeline. Return enough structured information for Firefox to report real outcomes.
- `src/browser-import.ts`: reuse its PDF validation, existing-attachment detection, safe attachment naming, linking, and cleanup. Extract only the attachment work needed by both import paths; preserve failure handling and the existing Web viewer download restrictions.
- `src/paper-detection.ts`: share the browser-compatible detection logic between builds. Keep site-specific extraction separate from the detector's identifier validation.
- Page extraction: return only allowlisted paper fields across browser boundaries. Replace the current Web viewer's full-head HTML transfer when adapting the shared extraction path.
- `src/bibtex.ts`: separate citation retrieval from clipboard writing. The plugin can return BibTeX through the paired connection; Firefox performs the clipboard operation and displays the result.
- `src/floating-import.ts`, `src/web-viewer.ts`, and `styles.css`: add the external-browser action with consistent lifecycle cleanup. Keep it independent of paper detection.
- Firefox content code: inject accessible floating controls once per supported paper document; handle navigation, loading, retries, and removal without polling entire pages continually.
- Firefox background code: validate content-script senders, coordinate jobs, launch Obsidian, transfer PDFs, and return status. Only trusted user actions may initiate imports.
- Firefox options: show one saved destination, connection setup, test/reconnect, publisher permission status, and disconnect.
- Build/lint/test configuration and `.gitignore`: support both artifacts without applying Obsidian-only lint rules blindly to extension code.
- `README.md`: document the full loop, setup, installation, permissions, publisher support, university proxy limitations, privacy, troubleshooting, and release compatibility.

Use Firefox-compatible Manifest V3 background scripts rather than assuming Chrome's service-worker arrangement. [Mozilla background manifest](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background)

## Failures and defaults

- Missing or ambiguous identifier: prompt for the paper's identifier instead of importing a guess.
- Existing note: reuse it. Skip an already tracked PDF and allow a failed or missing attachment to be retried.
- Expired login or unavailable PDF: retain the note and report partial success in Firefox.
- Obsidian startup denied, plugin disabled, wrong vault, incompatible version, or occupied port: show a specific connection error and a retry action.
- Navigation during extraction or download: cancel or safely finish the captured job; never mix identifiers and files from different documents.
- Interrupted upload or attachment write: remove incomplete attachments and release job state while preserving the note.
- Firefox restart: show that an interrupted job needs retrying. Do not persist PDF contents or signed URLs just to support an unrequested offline queue.
- Respect the destination vault's PDF download setting. If disabled, report that the note was saved without a PDF rather than claiming complete PDF success.

## Implementation order

1. **Prove the transfer path.** Verify actual Firefox external-app launch, vault selection, receiver authentication, and a real authenticated PDF transfer. Include one same-origin and one approved cross-origin publisher case. Establish startup timeouts, focus behavior, and container limitations before building the full UI.
2. **Share the existing import/attachment work.** Extend the current integration coverage so both entry points preserve duplicate handling, PDF linking, and partial-success behavior.
3. **Build the paired receiver and extension setup.** Complete validation and cleanup alongside the happy path. Exercise wrong-vault and unauthorized-request cases.
4. **Build Firefox controls and complete the loop.** Add import, BibTeX, progress, success/error feedback, **Open note**, automatic startup, and Obsidian's **Open in default browser** action.
5. **Verify the publisher catalog.** Exercise actual article pages and PDFs for every claimed publisher. Add regression fixtures for identifiers and PDF discovery; document unresolved access or proxy cases.
6. **Prepare distribution.** Validate compatibility, documentation, reproducible builds, signed extension packaging, and installation by a new user.

The feasibility checks are the first implementation work, not a reduction to a metadata-only first release. Any browser or publisher constraint that prevents a required behavior must be reported before promising that behavior works.

## Verification and release criteria

- Automated tests cover pairing/revocation, receiver authentication, hostile web-origin requests, wrong vault, protocol mismatch, malformed payloads, private-network PDF targets, upload limits, and cancellation.
- Use fake credential sentinels in page fixtures to verify that login fields, cookies, authentication metadata, and unrelated account data never enter transferred payloads, diagnostics, or clipboard output. Verify that the extension requests no cookie-reading permission.
- Integration tests cover new import, duplicate/retry, existing PDF, partial success, attachment cleanup, and plugin unload. Keep the current Web viewer integration tests passing.
- Firefox checks cover permission approval/revocation, real extension messaging, page navigation, clipboard behavior, containers, startup with Obsidian closed, and **Open note**.
- Publisher verification records metadata detection and PDF download separately, including signed-in access, expired access, same-origin delivery, and relevant approved cross-origin/CDN delivery.
- Test the publisher page flow as the main entry point. Firefox's built-in PDF viewer does not support content-script injection, so do not promise floating buttons inside that viewer. [Mozilla content-script restrictions](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_scripts)
- Run the applicable npm tests, TypeScript checks, production builds, lint, and Firefox extension validation. Test installation from clean plugin and extension packages.
- Target Firefox and Obsidian on desktop. Smoke-test macOS first and verify Windows/Linux before claiming support; avoid platform-specific paths or shell launch commands.
- Ship the Firefox extension as a separately installed, Mozilla-signed add-on, linked from this plugin's documentation and release notes. Standard release Firefox requires signing even for self-distributed add-ons. [Mozilla signing and distribution](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/)
- Keep plugin and extension compatibility explicit through the protocol version. Do not require identical release numbers or silently run incompatible combinations.
- Disclose the local transfer and existing CrossRef/arXiv identifier requests accurately. New Firefox extensions must declare their data collection/transmission behavior. Having no telemetry does not by itself justify declaring no data transmission. Verify the applicable declarations against the final data flow. [Mozilla data declarations](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/)
- Provide source and build instructions for Mozilla review. Publishing, signing submission, and release creation are separate from implementing this plan.

## Remaining uncertainty

Automated tests, TypeScript builds, lint, and Firefox extension validation cover the implementation. Real Firefox 159 tests have exercised browser-managed synthetic login, same-origin and approved cross-origin PDF retrieval, exact transferred bytes, credential exclusion, duplicate PDF reuse, BibTeX, and startup through an isolated profile-local application handler. See `tests/firefox-smoke.py` and the companion README for the reproducible commands.

These fixtures do not certify individual publisher or university access policies. Actual Obsidian application startup, live publisher sessions, university proxy/container combinations, and Windows/Linux behavior remain environment checks. Cross-origin PDFs require compatible page CORS; unsupported redirects fail safely while preserving the note. The extension package is unsigned until Mozilla signing is completed.
