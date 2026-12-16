# Easy Paper Importer for Obsidian

Import papers into Obsidian using a DOI, an arXiv ID, Obsidian's Web viewer, or the Firefox companion. The plugin fetches metadata, creates a note, and can attach a PDF from a browser session.

Requires Obsidian 1.8.7 or later on desktop.

## Features

- Import metadata from Crossref and arXiv into configurable note properties.
- Browse Google Scholar in Obsidian and import papers from the Web viewer.
- Use the Firefox companion to import from supported publisher pages with your existing Firefox session.
- Download PDFs, choose an attachment folder, and optionally embed them in notes.
- Convert an open PDF to Markdown with MarkItDown.
- Copy BibTeX from a paper page, a note's tab header, or the command palette.
- Open an **Overview** timeline of your papers, newest first.
- Link a Base file and open it with the **Open literature base** command.
- Detect duplicates by DOI, arXiv ID, or title; customize filenames and note templates.

## Install

Build the plugin and copy `main.js`, `manifest.json`, and `styles.css` into `<Vault>/.obsidian/plugins/easy-paper-importer/`. Enable it under **Settings → Community plugins**. See [Development](#development) for build commands.

## Import a paper

### DOI or arXiv

Run **Import paper from DOI** from the command palette or ribbon. Enter a DOI, arXiv ID, or a link to either. The plugin creates and opens a note in the configured paper folder. This method imports metadata; use a browser import to download the PDF.

### Obsidian Web viewer

1. Enable **Web viewer** under **Settings → Core plugins**.
2. Run **Open Google Scholar**, then open a paper's publisher or arXiv page.
3. Select **Import paper** on the page, or run **Import current paper** from the command palette or ribbon.

- The plugin creates or reuses the note and attempts to download its PDF.
- Select **Copy BibTeX** to copy the citation.
- For an imported paper, select **Open note** or **Retry import**.
- If the PDF download fails, select **Retry PDF** while the original page is open, or attach it manually. The note is kept.

PDF downloads use the current Web viewer session and must come from the same origin as the paper page. A Google Scholar login does not grant access to a publisher. Obsidian notes that third-party plugins can access Web viewer cookies; see [Web viewer security](https://help.obsidian.md/plugins/web-viewer).

**Open in default browser** appears on detected papers and known paper sites. To add another site, enter its domain under **Settings → Easy Paper Importer → Additional paper domains**. Use one domain per line, without a scheme or path; subdomains are included.

### Firefox

The separate Firefox companion adds **Import paper** and **Copy BibTeX** to supported paper pages, including ICLR Proceedings. If a paper has no DOI or arXiv ID, Firefox can import it from the citation metadata in the page and copy BibTeX from the publisher's download link when available. It requires desktop Firefox 142 or later.

1. Run `npm install` and `npm run build` from this project. In Firefox, open `about:debugging`, select **This Firefox → Load Temporary Add-on**, and choose `firefox-extension/dist/manifest.json`.
2. In Obsidian, run **Show Firefox pairing setup**. Enable the connection and select **Copy setup**.
3. Open the extension settings, paste the setup, select **Save vault**, and select **Test connection**. Grant publisher access and reload open paper tabs.
4. Sign in to the publisher in Firefox, open a paper, and select **Import paper**. Select **Open note** to open the result in Obsidian.

For another site, open it in Firefox, select the extension's toolbar button, then select **Add publisher** and grant access. The extension looks for identifiers or standard citation metadata. If it cannot identify a paper, you can import its DOI or arXiv ID using Obsidian's **Import paper from DOI** command. Manage or remove enabled sites in the extension settings. Firefox's site list is separate from Obsidian's **Additional paper domains** setting.

**Privacy and connection**

- The connection is disabled by default and limited to this computer.
- Keep the pairing setup private. **Revoke connection** in the plugin settings invalidates it.
- Firefox handles publisher authentication. The extension does not read or copy passwords or cookies.
- The extension sends the paper identifier or citation fields and source URL, plus any downloaded PDF, to the paired plugin over an authenticated local connection. Crossref or arXiv receives the identifier when fetching metadata or citations.

**PDF limits**

- PDFs are limited to 50 MB.
- Same-origin PDFs work, as do approved cross-origin PDFs when the publisher permits the request.
- On additional sites, PDF downloads are limited to the same origin and do not follow redirects. University proxies, cross-origin PDFs, unsupported redirects, and Firefox's built-in PDF viewer may require opening the original publisher page or attaching the file manually.
- Publisher access still needs live verification.

The development install lasts until Firefox restarts. Permanent installation in release Firefox requires a Mozilla-signed extension. See the [Firefox companion guide](firefox-extension/README.md) for packaging, limitations, and verification.

## Notes and PDFs

To convert a PDF, install [MarkItDown with PDF support](https://github.com/microsoft/markitdown) and make `markitdown` available on Obsidian's PATH. Open a PDF and run **Convert active PDF to Markdown**. The output is saved beside the PDF in `markitdown/<PDF name>.md`. Run the command again to replace the output after confirming. Conversion is local; scanned PDFs may need OCR, and tables, columns, and equations may not be preserved accurately.

With the PDF open, run **Copy converted PDF path** to copy the absolute path of its Markdown file. The command reports when the file has not been created yet.

Defaults:

- Notes go in `Papers` and use the filename `{{first_authors}}_{{year}}`.
- Browser imports save PDFs in `Papers/Attachments` and add a `file` property linking to the attachment.
- If the PDF property is disabled or cannot be updated, the plugin adds a link to the note body.

Change these options in **Settings → Easy Paper Importer**:

- Choose note and PDF folders, the PDF property name, and whether to download or embed PDFs.
- Choose metadata fields: `title`, `authors`, `journal`, `year`, `volume`, `issue`, `pages`, `publisher`, `doi`, `url`, `pdf`, `issn`, and `tags`.
- Add the import date and custom empty properties. arXiv imports retain an `arxiv_id` property for duplicate detection.

The plugin indexes paper notes for duplicate detection. Run **Rebuild paper index** to rebuild it manually. A reminder appears after seven days; **Later** postpones it for another week.

## Templates

### Filename

Set **Note title** using these tokens:

| Token | Value |
| --- | --- |
| `{{title}}` | Paper title |
| `{{year}}` | Publication year |
| `{{doi}}` | DOI |
| `{{authors}}` | Surnames for up to three authors; otherwise the first surname and “et al.” |
| `{{first_authors}}`, `{{first_author}}` | First author's surname |

Filename tokens are case-sensitive. Invalid filename characters are removed, and a number is appended when a filename already exists.

### Note body

Choose a Markdown file under **Template file path**. Its tokens are case-insensitive:

| Token | Value |
| --- | --- |
| `{{title}}`, `{{year}}`, `{{doi}}` | Paper title, year, and DOI |
| `{{doiUrl}}`, `{{doi_url}}` | DOI URL |
| `{{pdf}}`, `{{pdfUrl}}`, `{{pdf_url}}` | Remote PDF URL |
| `{{journal}}`, `{{volume}}`, `{{issue}}`, `{{pages}}`, `{{publisher}}` | Publication details |
| `{{abstract}}`, `{{subjects}}` | Abstract and subjects |
| `{{authors}}` | Full author names |
| `{{first_authors}}`, `{{first_author}}` | First surname, followed by “et al.” for multiple authors |

## Commands

| Command | Action |
| --- | --- |
| **Import paper from DOI** | Import metadata from a DOI or arXiv ID |
| **Open Google Scholar** | Open Google Scholar in the Web viewer |
| **Import current paper** | Import the current Web viewer paper and attempt its PDF |
| **Convert active PDF to Markdown** | Convert the open PDF with MarkItDown |
| **Copy converted PDF path** | Copy the absolute path of the active PDF's converted Markdown file |
| **Copy BibTeX from DOI** | Copy a citation using the active note's DOI or arXiv ID |
| **Rebuild paper index** | Rebuild the duplicate-detection index |
| **Overview** | Open a timeline of papers in your vault, newest first |
| **Open literature base** | Open the Base file linked in settings |
| **Show Firefox pairing setup** | Enable or copy the Firefox connection setup |

## Development

Use npm and a Node.js version supported by the tests: `^20.19.0`, `^22.13.0`, or `>=24.0.0`.

```sh
npm install
npm test
npm run lint
npm run build
```

- `npm run build` builds the plugin and Firefox companion.
- `npm run dev` runs the plugin's watch build.
- `npm run build:firefox` builds the extension alone.
- `npm run package:firefox` creates an unsigned XPI.

## License

[0BSD](LICENSE)
