# Revival Train Ministry

**Equip • Empower • Ignite**

The website of Revival Train Ministry, led by Apostle Wesley Kayode: programs and mentorship, sermons, books, devotionals, giving and prayer requests.

## How this site runs

The same `index.html` works in two places:

| Where | What works |
|---|---|
| **Claude** (the live app) | Everything: admin dashboard, posting, uploads, registrations, prayer requests, e-book orders |
| **GitHub Pages** (this repo) | A read-only preview. Content comes from `data.json` and images from `assets/`. Register, Buy and Prayer forms point visitors to the ministry's phone and WhatsApp. The dashboard is hidden. |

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
