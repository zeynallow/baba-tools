# Baba

A developer toolbox in one window: JSON formatter, multi-cursor text editor, Excel (open, create, edit, filter), notes, Markdown → PDF/HTML, Base64 / PDF viewer / URL / JWT, and list & text compare.

**Use it:** https://zeynallow.github.io/baba-tools/ — in Chrome or Edge, click **Install** in the address bar to run it as an app. Works offline and updates itself.

On first launch Baba asks for a folder and keeps your notes there as `baba.db` (a plain SQLite file) — it never leaves your computer. Pinned tools and actions are saved there too. **Export .db** / **Import** in Notes for extra backups.

## Develop

```
npm install
npm run build   # → dist/
```

Every push to `main` deploys to GitHub Pages.
