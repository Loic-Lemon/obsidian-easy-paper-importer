# Easy Paper Importer for Obsidian 📚

[![Obsidian](https://img.shields.io/badge/Obsidian-0.15.0%2B-7C3AED?logo=obsidian&logoColor=white)](https://obsidian.md)
[![License](https://img.shields.io/github/license/Loic-Lemon/obsidian-easy-paper-importer)](https://github.com/Loic-Lemon/obsidian-easy-paper-importer/blob/master/LICENSE)
[![Release](https://img.shields.io/github/v/release/Loic-Lemon/obsidian-easy-paper-importer)](https://github.com/Loic-Lemon/obsidian-easy-paper-importer/releases)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

> **Import academic paper metadata from a DOI into Obsidian** — auto-fetches from CrossRef and arXiv, generates rich YAML frontmatter, and creates organized paper notes.

---

## 📋 Table of Contents

- [How it works](#-how-it-works)
- [Features](#-features)
- [Quick start](#-quick-start)
- [Import flow](#-import-flow)
- [Algorithm](#-metadata-fetching-algorithm)
- [Data model](#-data-model)
- [Frontmatter fields](#-frontmatter-fields)
- [Template tokens](#-template-tokens)
- [Commands](#-commands)
- [Settings](#-settings)
- [Development](#-development)
- [License](#-license)

---

## 🔧 How it works

The plugin is built around four cooperating layers:

```mermaid
graph TB
    subgraph Lifecycle["Plugin Lifecycle"]
        main["main.ts<br/><i>Commands, Ribbon,<br/>Vault Events</i>"]
    end

    subgraph Data["Data Layer"]
        types["types.ts<br/><i>PaperMetadata Interface<br/>&amp; normalizePaper()</i>"]
        indexer["indexer.ts<br/><i>PaperIndex<br/>In-memory Dupe Detection</i>"]
    end

    subgraph Logic["Logic Layer"]
        doi["doi.ts<br/><i>CrossRef API Client</i>"]
        arxiv["arxiv.ts<br/><i>arXiv API Client</i>"]
        bibtex["bibtex.ts<br/><i>BibTeX Transform</i>"]
        note["note.ts<br/><i>Note Generator<br/>Frontmatter + Body</i>"]
    end

    subgraph UI["User Interface"]
        doiModal["DoiInputModal<br/><i>DOI input &amp; import</i>"]
        dupModal["ConfirmDuplicateModal<br/><i>Duplicate warning</i>"]
        settingsUI["EasyPaperSettingTab<br/><i>Settings panel</i>"]
    end

    main --> doiModal
    main --> settingsUI
    main --> indexer
    main --> bibtex
    doiModal --> doi
    doiModal --> arxiv
    doiModal --> note
    doiModal --> dupModal
    doi -->|arXiv detected| arxiv
    doi --> types
    arxiv --> types
    note --> types
    dupModal --> indexer
    main -.->|vault events| indexer
```

- **Data layer** defines the `PaperMetadata` schema and maintains an in-memory index of imported papers for duplicate detection.
- **Logic layer** fetches metadata from CrossRef or arXiv, normalises it, and generates Markdown notes with YAML frontmatter.
- **UI layer** presents modals for DOI input, duplicate confirmation, and a full settings tab.
- **Plugin lifecycle** wires everything: commands, ribbon icon, vault file event listeners for index sync.

---

## ⚡ Features

| Icon | Feature | Detail |
|------|---------|--------|
| 🎯 | **DOI / arXiv input** | Paste any DOI, DOI URL, arXiv ID, or arXiv URL — auto-detects source |
| 🌐 | **Browse and import papers** | Open Google Scholar in Obsidian's Web viewer and import the current paper and an available PDF |
| 📡 | **CrossRef integration** | Fetches title, authors, abstract, journal, volume, issue, pages, publisher, ISSN, subjects, PDF link |
| 🌌 | **arXiv integration** | Auto-detects arXiv IDs (modern, legacy, DOI-embedded) and fetches from arXiv Atom API |
| 📝 | **Custom filename templates** | Use `{{title}}`, `{{year}}`, `{{doi}}`, `{{authors}}`, `{{first_authors}}` — auto-sanitised |
| 🏷️ | **Configurable YAML frontmatter** | Pick which fields to include; optional `date_imported` and custom empty properties |
| 📄 | **Body templates** | Optional `.md` template file with `{{abstract}}`, `{{authors}}`, `{{subjects}}` and more |
| 🔍 | **Duplicate detection** | In-memory index checks by DOI and title; optional confirmation modal |
| 🔄 | **Auto-index sync** | Vault create/delete/rename events keep the index up to date |
| 📋 | **BibTeX export** | Copy BibTeX from a paper note's tab header, the floating button on a paper page, or the command — CrossRef for DOIs, arXiv Atom data for arXiv-only papers |
| ⚙️ | **Full settings tab** | Folder picker, template picker, field selection, toggle switches |

---

## 🚀 Quick start

1. **Install** the plugin (see [Development](#-development) below)
2. **Open** Settings → Easy Paper Importer and set your **paper folder** (default: `Papers/`)
3. **Run** *Import paper from DOI* from the ribbon icon (<img src="https://lucide.dev/icons/quote" width="14" height="14" alt="quote">) or command palette
4. **Paste** a DOI (e.g., `10.1038/nature12373`) and press Enter — the note is created and opened automatically

### Browse and import a paper

1. On desktop, enable **Web viewer** under **Settings → Core plugins**.
2. Run **Open Google Scholar**, search, and open an individual paper's publisher or arXiv page.
3. Select the floating **Import paper** button on a detected paper page. You can also use the **Import current paper** ribbon icon or command, and assign the command a hotkey.
4. The plugin creates or opens the paper note and attempts to download its PDF. By default, PDFs are saved in an `Attachments` folder inside the paper folder. **Include PDF field** adds a `pdf` property linking to the downloaded attachment. The settings also let you change the attachment folder, disable downloads, or embed the PDF.

On an already imported paper the button reads **Already imported**; selecting it opens the existing note and retries the PDF download. A second floating **Copy BibTeX** button copies the citation of the current page, and paper notes also get a **Copy BibTeX** action in the tab header.

The importer identifies papers from their DOI/arXiv URL or primary citation metadata. If identification fails, enter the DOI or arXiv ID manually. When a PDF download fails, the note remains available: check your access, select the paper's Web viewer tab, and run **Import current paper** again, or attach the PDF manually.

PDF downloads use the current Web viewer page's browser session. Sign in to the publisher or university within Web viewer when needed; a Google Scholar login alone does not grant publisher access. The current downloader supports PDFs served by the same origin as the paper page; PDFs hosted on another domain, cross-origin redirects, or websites that block browser fetches may need manual attachment. PDFs are limited to 50 MB. Obsidian warns that third-party plugins can access Web viewer cookies; see [Web viewer security](https://help.obsidian.md/plugins/web-viewer).

Browsing sends requests to Google Scholar and the websites you visit. Importing sends the paper identifier to CrossRef or arXiv for metadata and requests the PDF from the paper's website. The plugin does not collect passwords or copy cookies into its settings.

---

## 🔄 Import flow

```mermaid
sequenceDiagram
    participant U as You
    participant Modal as DoiInputModal
    participant Fetch as fetchPaperMetadata
    participant CrossRef as CrossRef API
    participant ArXiv as arXiv API
    participant Index as PaperIndex
    participant Dup as ConfirmDuplicateModal
    participant Gen as createPaperNote
    participant Vault as Obsidian Vault

    U->>Modal: Click ribbon / command
    Modal->>Modal: Show DOI input field
    U->>Modal: Paste DOI & press Enter
    Modal->>Fetch: fetchPaperMetadata(doi)

    alt arXiv ID detected
        Fetch->>ArXiv: GET export.arxiv.org/api/query?id_list={id}
        ArXiv-->>Fetch: Atom XML → PaperMetadata
    else CrossRef DOI
        Fetch->>CrossRef: GET api.crossref.org/works/{doi}
        CrossRef-->>Fetch: JSON → PaperMetadata
    end

    Fetch-->>Modal: PaperMetadata (normalised)
    Modal->>Index: findDuplicate({doi, title})

    alt Duplicate found & confirm enabled
        Index-->>Modal: { type, path }
        Modal->>Dup: openAndWait()
        alt User cancels
            Dup-->>Modal: false
            Modal->>Modal: Abort import
        else User continues
            Dup-->>Modal: true
        end
    end

    Modal->>Gen: createPaperNote(app, paper, settings)
    Gen->>Vault: ensureFolder(paperFolder)
    Gen->>Gen: renderFilenameTemplate()
    Gen->>Gen: sanitiseFilename() + dedup suffix
    Gen->>Gen: buildFrontmatter() + buildBody()
    Gen->>Vault: vault.create(filePath, content)
    Gen-->>Modal: filePath
    Modal->>U: Open new note & show "Imported: {title}"
```

### What happens step by step

| Step | Component | Action |
|------|-----------|--------|
| 1 | `DoiInputModal` | User enters DOI, clicks Import or presses Enter |
| 2 | `fetchPaperMetadata()` | Checks if input looks like arXiv; delegates accordingly |
| 3 | `parseDoi()` / `parseArxivId()` | Strips URL prefixes, extracts clean identifier |
| 4 | CrossRef / arXiv API | GET request with metadata response |
| 5 | `parseCrossRefResponse()` / XML parser | Extracts all fields from JSON or Atom XML |
| 6 | `normalizePaper()` | Fills missing fields with safe defaults |
| 7 | `PaperIndex.findDuplicate()` | Checks byDOI (normalised), then byTitle (lowercased) |
| 8 | `ConfirmDuplicateModal` (optional) | Asks user to confirm or cancel duplicate import |
| 9 | `createPaperNote()` | Generates filename, frontmatter, body; writes to vault |
| 10 | Obsidian API | Opens the newly created note |

---

## 🧮 Metadata fetching algorithm

```mermaid
flowchart TD
    A["User input"] --> B{"parseArxivId(input)<br/>matches?"}
    B -->|Yes| C["arXiv ID detected"]
    C --> D["GET export.arxiv.org/api/query<br/>?id_list={id}"]
    D --> E["Parse Atom XML with DOMParser"]
    E --> F["Extract: title, authors,<br/>summary, published, year,<br/>PDF link, DOI"]
    F --> G["Hardcode publisher = 'arXiv'"]
    G --> H["normalizePaper()"]

    B -->|No| I["parseDoi(input)"]
    I --> J["Strip dx.doi.org / doi.org /<br/>doi: prefixes, trim"]
    J --> K["GET api.crossref.org/works/{doi}<br/>with User-Agent header"]
    K --> L{"Response OK?"}
    L -->|Yes| M["parseCrossRefResponse()"]
    L -->|No| N["Return error notice"]
    M --> O["Extract: title, authors (given+family),<br/>abstract (strip JATS tags), journal,<br/>volume, issue, pages, date,<br/>publisher, ISSN, subjects"]

    O --> P{"PDF link in<br/>response?"}
    P -->|Yes| Q["Use link[0].URL"]
    P -->|No| R["Fallback: doi.org URL"]
    Q --> H
    R --> H

    H --> S["Return PaperMetadata"]
    N --> T["Show error to user"]

    subgraph normalizePaper["normalizePaper()"]
        U["title = raw.title ?? ''"]    
        V["authors = raw.authors ?? []"]
        W["abstract = raw.abstract ?? ''"]
        X["journal = raw.journal ?? ''"]
        Y["year = raw.year ?? null"]
        Z["doi = raw.doi ?? ''"]
        AA["pdfUrl = raw.pdfUrl ?? ''"]
        AB["...all 16 fields with safe defaults"]
    end

    S --> U
    U --> V
    V --> W
    W --> X
    X --> Y
    Y --> Z
    Z --> AA
    AA --> AB
```

### Supported arXiv ID formats

| Format | Example | Regex source |
|--------|---------|-------------|
| Modern arXiv ID | `2101.01234` | `\d{4}\.\d{4,5}` |
| Legacy arXiv ID | `cs/0101010` | `[a-z\-]+(\.[A-Z]{2})?/\d{7}` |
| arXiv URL (abs) | `https://arxiv.org/abs/2101.01234` | URL prefix + ID |
| arXiv URL (pdf) | `https://arxiv.org/pdf/2101.01234.pdf` | URL prefix + ID |
| DOI-embedded arXiv | `10.48550/arXiv.2101.01234` | `10.48550/arXiv.` prefix |

### CrossRef date fallback chain

The plugin attempts to extract the publication date in this order:

1. `published-print.date-parts` (preferred)
2. `published-online.date-parts` (fallback)
3. `issued.date-parts` (last resort)

Each date-parts array is `[year, month?, day?]`. If all are missing, `year` defaults to `null`.

---

## 💾 Data model

```mermaid
erDiagram
    PaperMetadata {
        string title "Paper title"
        string[] authors "Author list"
        string abstract "Paper abstract (JATS-stripped)"
        string journal "Container/venue name"
        string volume "Journal volume"
        string issue "Journal issue"
        string pages "Page range"
        number year "Publication year (nullable)"
        number month "Publication month (nullable)"
        string doi "Digital Object Identifier"
        string doiUrl "https://doi.org/{doi}"
        string pdfUrl "PDF URL (or doi.org fallback)"
        string publisher "Publisher name"
        string[] issn "ISSN identifiers"
        string[] subjects "Subject categories / tags"
    }

    EasyPaperSettings {
        string paperFolder "Vault folder for paper notes"
        string noteTitleFormat "Filename template string"
        string[] metadataFields "Frontmatter fields to include"
        boolean includeImportDate "Add date_imported field"
        boolean includePdfField "Include PDF URL in frontmatter"
        string templateFilePath "Path to body template .md"
        boolean confirmDuplicateImports "Show duplicate warning"
        string[] customProperties "Extra empty frontmatter keys"
        string bibtexDoiField "Frontmatter key for DOI look-up"
        boolean downloadPdfs "Download PDFs during browser imports"
        string pdfFolder "Vault folder for downloaded PDFs"
        boolean embedPdf "Embed downloaded PDFs instead of linking"
    }

    IndexData {
        map byDOI "normalised DOI to file path"
        map byTitle "lowercased title to file path"
        object meta "version and lastBuilt timestamp"
    }

    EasyPaperSettings ||--|| PaperIndex : "index persisted alongside"
    PaperIndex ||--|{ PaperMetadata : "indexes"
    PaperMetadata ||--|| EasyPaperSettings : "configured output"
```

### Persistence (`data.json`)

The plugin stores settings and the paper index in a single `data.json` file:

```json
{
  "paperFolder": "Papers",
  "noteTitleFormat": "{{first_authors}}_{{year}}",
  "metadataFields": ["title", "authors", "year", "doi"],
  "includeImportDate": true,
  "includePdfField": true,
  "templateFilePath": "",
  "confirmDuplicateImports": true,
  "customProperties": [],
  "bibtexDoiField": "doi",
  "downloadPdfs": true,
  "pdfFolder": "",
  "embedPdf": false,
  "index": {
    "byDOI": {
      "10.1038/nature12373": "Papers/Smith_2013.md"
    },
    "byTitle": {
      "the structure of dna": "Papers/Smith_2013.md"
    },
    "meta": {
      "version": 1,
      "lastBuilt": "2026-07-02T12:00:00.000Z"
    }
  }
}
```

The index is stripped from settings on load (`loadSettings()`) and re-merged on save (`persist()`) to prevent conflicts.

---

## 📋 Frontmatter fields

These fields are rendered in order based on the `metadataFields` setting (comma-separated list in settings).

| Setting key | `PaperMetadata` source | YAML output | Notes |
|-------------|----------------------|-------------|-------|
| `title` | `paper.title` | `title: "The title"` | Double-quoted, escaped |
| `authors` | `paper.authors` | `authors:\n  - "Given Family"` | YAML list |
| `journal` | `paper.journal` | `journal: "Nature"` | |
| `year` | `paper.year` | `year: 2021` | Number (no quotes) |
| `volume` | `paper.volume` | `volume: "42"` | |
| `issue` | `paper.issue` | `issue: "1"` | |
| `pages` | `paper.pages` | `pages: "123-456"` | |
| `publisher` | `paper.publisher` | `publisher: "Springer"` | |
| `doi` | `paper.doi` | `doi: "10.1038/..."` | |
| `url` | `paper.doiUrl` | `url: "https://doi.org/..."` | |
| `pdf` | Local PDF link, or `paper.pdfUrl` for manual imports | `pdf: "[[Papers/Attachments/paper.pdf]]"` | Local links are added when **Include PDF field** is enabled. Manual imports can include the remote URL through **Note metadata fields**. |
| `issn` | `paper.issn` | `issn:\n  - "1234-5678"` | YAML list |
| `tags` | `paper.subjects` | `tags:\n  - subject-name` | Lowercased, hyphenated |

Additionally, if `includeImportDate` is `true`, a `date_imported` field is appended with the current ISO date (`2026-07-02`). Any keys in `customProperties` are appended as empty fields.

---

## 📝 Template tokens

### Filename template (`noteTitleFormat`)

| Token | Renders as | Example output |
|-------|-----------|---------------|
| `{{title}}` | Sanitised title (safe chars only) | `The structure of DNA` |
| `{{year}}` | Publication year | `2021` |
| `{{doi}}` | DOI with safe characters | `10.1038_nature12373` |
| `{{authors}}` | Surname list: ≤3 = "Surn1, Surn2, Surn3", >3 = "Surn1 et al." | `Watson et al.` |
| `{{first_authors}}` / `{{first_author}}` | Single first-author surname | `Watson` |

The filename is sanitised via `sanitiseFilename()`:
- Removes `\ / : * ? " < > |`
- Collapses whitespace, strips trailing dots
- Truncated at 200 characters
- Collisions auto-suffixed with ` (1)`, ` (2)`, etc.

### Body template (`templateFilePath`)

| Token | Renders as |
|-------|-----------|
| `{{title}}` | Full paper title |
| `{{year}}` | Publication year |
| `{{doi}}` | DOI string |
| `{{doiUrl}}` / `{{doi_url}}` | `https://doi.org/{doi}` |
| `{{pdf}}` / `{{pdfUrl}}` / `{{pdf_url}}` | PDF URL |
| `{{journal}}` | Journal/container name |
| `{{volume}}` | Volume |
| `{{issue}}` | Issue |
| `{{pages}}` | Page range |
| `{{publisher}}` | Publisher name |
| `{{abstract}}` | Full abstract text |
| `{{authors}}` | Comma-separated full names (given + family) |
| `{{first_authors}}` / `{{first_author}}` | Surname + " et al." |
| `{{subjects}}` | Comma-separated subject list |

Token matching is case-insensitive (e.g., `{{DOI}}` and `{{doi}}` both work).

---

## ⌨️ Commands

| ID | Name | Trigger | Action |
|----|------|---------|--------|
| `import-paper-from-doi` | Import paper from DOI | Ribbon icon (<img src="https://lucide.dev/icons/quote" width="14" height="14" alt="quote">) + Command palette | Opens `DoiInputModal` — enter DOI, fetches metadata, creates note |
| `open-google-scholar` | Open Google Scholar | Command palette | Opens Google Scholar in the Web viewer |
| `import-current-paper` | Import current paper | Ribbon icon + Command palette | Imports the current Web viewer paper and attempts to attach its PDF |
| `rebuild-paper-index` | Rebuild paper index | Command palette | Re-scans paper folder, rebuilds DOI/title index from frontmatter |
| `copy-bibtex-from-doi` | Copy BibTeX from DOI | Command palette | Reads DOI from active note's frontmatter, fetches BibTeX via CrossRef transform API, copies to clipboard |

---

## ⚙️ Settings

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| Paper folder | `string` | `"Papers"` | Vault folder where paper notes are created |
| Note title format | `string` | `"{{first_authors}}_{{year}}"` | Template for generated filenames |
| Metadata fields | `string[]` | `["title", "authors", "year", "doi"]` | Comma-separated frontmatter fields to include |
| Include import date | `boolean` | `true` | Append `date_imported` to frontmatter |
| Include PDF field | `boolean` | `true` | Add a `pdf` property linking to the downloaded attachment; allow the remote `pdf` field for manual imports |
| Download PDFs from the web viewer | `boolean` | `true` | Attempt a PDF download during browser imports |
| PDF attachment folder | `string` | Paper folder + `/Attachments` | Vault folder for downloaded PDFs |
| Embed downloaded PDFs | `boolean` | `false` | Embed downloaded PDFs instead of linking them |
| Template file path | `string` | `""` | Path to `.md` body template (optional) |
| Confirm duplicate imports | `boolean` | `true` | Show confirmation dialog when duplicate detected |
| Custom properties | `string[]` | `[]` | Extra empty frontmatter keys (comma-separated) |
| BibTeX DOI field | `string` | `"doi"` | Frontmatter property key used to read the DOI for BibTeX export |

---

## 🛠️ Development

### Prerequisites

- [Node.js](https://nodejs.org/) 18+
- npm

### Install

```bash
npm install
```

### Test

The integration tests require Node.js `^20.19.0`, `^22.13.0`, or `>=24.0.0` for jsdom.

```bash
npm test
```

### Dev (watch mode)

```bash
npm run dev
```

### Production build

```bash
npm run build
```

Runs TypeScript check (`tsc -noEmit -skipLibCheck`) then bundles with esbuild (CJS, ES2018 target).

### Lint

```bash
npm run lint
```

Uses ESLint with `typescript-eslint` and `eslint-plugin-obsidianmd`.

### Project structure

```
src/
├── main.ts               # Plugin lifecycle, commands, ribbon, vault events
├── types.ts              # PaperMetadata interface + normalizePaper()
├── settings.ts           # EasyPaperSettings + defaults + setting tab UI
├── doi.ts                # CrossRef API client + DOI parsing
├── arxiv.ts              # arXiv API client + arXiv ID parsing
├── bibtex.ts             # BibTeX via CrossRef transform and arXiv, note/page look-up
├── indexer.ts            # PaperIndex — in-memory duplicate detection
├── note.ts               # Note generation (frontmatter + body templates)
├── import-paper.ts       # Shared metadata fetch → note → PDF pipeline
├── paper-detection.ts    # Detects a paper and its identifiers on a web page
├── web-viewer.ts         # Web viewer helpers, Google Scholar, current-paper import
├── browser-import.ts     # Browser import flow (note + PDF into the vault)
├── floating-import.ts    # Floating controls over Web viewer tabs
├── note-bibtex-buttons.ts # Copy BibTeX action on paper notes
└── ui/
    ├── doi-modal.ts      # Main DOI input modal
    └── confirm-duplicate-modal.ts  # Duplicate confirmation dialog
tests/
└── browser-import.integration.test.cjs  # Browser import integration tests
```

### Build system

| Detail | Value |
|--------|-------|
| Bundler | esbuild (CJS format) |
| Target | ES2018 |
| Entry | `src/main.ts` → `main.js` |
| Runtime | Obsidian `0.15.0+` (desktop only) |

### Installation (in vault)

1. Build the plugin (`npm run build`)
2. Copy `main.js`, `manifest.json`, and `styles.css` to `<Vault>/.obsidian/plugins/easy-paper-importer/`
3. Enable the plugin in Obsidian Settings → Community plugins

---

## 📄 License

0BSD — See [LICENSE](./LICENSE) for details.
