# Publishing Church Projection to GitHub (repo name: `church-proj`)

The code was prepared as a single git bundle (`church-proj.bundle`) because this
cloud workspace has no GitHub login. Pushing takes about two minutes from your
own laptop.

## 1. Create the empty repo on GitHub

1. Go to <https://github.com/new>
2. Repository name: `church-proj`
3. Visibility: **Private** (recommended until launch)
4. Leave *“Add a README” / “Add .gitignore” / license* **unticked** — the repo
   must start empty so the push applies cleanly.
5. Click **Create repository**.

## 2. Push the bundle from your laptop

You need [Git for Windows](https://git-scm.com/download/win) installed.
Download `church-proj.bundle`, then in a terminal:

```bash
git clone church-proj.bundle church-proj
cd church-proj
git remote add origin https://github.com/YOUR-USERNAME/church-proj.git
git push -u origin main
```

When GitHub asks for a password, enter a
[Personal Access Token](https://github.com/settings/tokens) (classic token
with `repo` scope, or a fine-grained token with Contents: Read/Write on this
repo) — GitHub no longer accepts account passwords for git.

## 3. Run it locally after pushing

```bash
npm install
copy .env.example .env.local   # fill in your real keys (Windows: `copy`)
npm run dev
```

Notes:

- `.env.local`, `node_modules/` and `.next/` are **intentionally not** in git
  (see `.gitignore`) — secrets must never be committed.
- Test screenshots under `screenshots/` **are** included in this first commit
  so the whole working history is uploaded; delete them later if you want a
  leaner repo.
