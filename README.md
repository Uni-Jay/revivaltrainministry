# Revival Train Ministry

**Equip • Empower • Ignite**

The website of Revival Train Ministry, led by Apostle Wesley Kayode: programs and mentorship, sermons, books, devotionals, giving and prayer requests.

## How this site runs

The same `index.html` works in three places:

| Where | What works |
|---|---|
| **Render** (`server.js` + Postgres) | Everything, for anyone: admin dashboard (password login at `/#admin`), posting, uploads, registrations, prayer requests, e-book orders |
| **Claude** (artifact) | Everything, for signed-in Claude users with access |
| **GitHub Pages** | A read-only preview from `data.json` and `assets/`. Forms point visitors to phone and WhatsApp. |

### Running the server

```
npm install
DATABASE_URL=postgres://... ADMIN_PASSWORD=... SESSION_SECRET=... npm start
```

On first start an empty database is filled from `data.json` and `assets/`. Uploads are stored in Postgres (32 MB per file).

Environment variables:

- `DATABASE_URL` — Postgres connection string
- `ADMIN_PASSWORD` — password for the admin dashboard
- `SESSION_SECRET` — any long random string; signs admin sessions

## Updating the GitHub version

Edit `data.json`:

- `settings`: Apostle's name, headline, about text, phone numbers, bank details
- `programs`, `sermons`, `books`, `posts`: lists of items
- `files`: maps a short id (used in the items, e.g. `"flyer": "dominion-flyer"`) to an image in `assets/`

Commit and push. GitHub Pages updates within a minute or two.

## Publishing with GitHub Pages

Repo **Settings → Pages → Build and deployment → Deploy from a branch → `main` / root**. The site appears at
`https://uni-jay.github.io/revivaltrainministry/`.

Live preview: https://uni-jay.github.io/revivaltrainministry/
