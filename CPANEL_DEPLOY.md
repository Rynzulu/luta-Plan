# Deploying rYN Plan on cPanel (Imbra Hosting / Node.js Selector)

This project includes a one-command packager that produces a clean, secret-free cPanel deployment archive (`rynplan-cpanel.zip`) and folder (`cpanel-deploy/`).

## 1. Build the Deployment Package

Run:

```bash
npm run build:cpanel
```

This creates:
- `cpanel-deploy/` — ready-to-upload production files (compiled `dist/`, bundled `server.js`, CommonJS Passenger loader `app.cjs`, lean runtime `package.json`, `firebase-applet-config.json`, `data/curriculum-db.json`, `data/cdcLibraryCatalog.json`, `.env.example`, and empty `uploads/curriculum/` and `.cdc-cache/` folders)
- `rynplan-cpanel.zip` — zipped archive of `cpanel-deploy/`

> No secret `.env` files, TypeScript source files, or dev dependencies (`vite`, `tailwindcss`, `eslint`, etc.) are included in the archive.

## 2. Upload to cPanel File Manager

1. Open **cPanel → File Manager**.
2. Create an application folder **outside** `public_html` (for example: `/home/YOUR_USER/rynplan`).
3. Upload **`rynplan-cpanel.zip`** into `/home/YOUR_USER/rynplan`.
4. Right-click `rynplan-cpanel.zip` → **Extract** (ensure `app.cjs`, `server.js`, `package.json`, and `dist/` sit directly inside `/home/YOUR_USER/rynplan`).
5. Delete `rynplan-cpanel.zip` after extracting.

## Deploying from GitHub to Imbra (Avoid Blank Page)

Do **not** point your live domain (`public_html`) at the repository root `index.html` — it references raw `/src/main.tsx` which browsers cannot execute.

Instead, choose one of these:

1. **GitHub repo directly on Imbra Node.js App**: After sharing to GitHub, `cpanel-deploy/` now includes the pre-built `cpanel-deploy/dist/` folder and `server.js`. Set **Application root** to `YOUR_REPO/cpanel-deploy` (or keep it at the repo root—`server.js` also falls back to `cpanel-deploy/dist/`) and **Startup file** to `app.cjs`.
2. **GitHub Actions (No npm on Imbra)**: Push to `main` and either add `CPANEL_FTP_SERVER`, `CPANEL_FTP_USERNAME`, and `CPANEL_FTP_PASSWORD` secrets in GitHub so `.github/workflows/cpanel-deploy.yml` auto-deploys `cpanel-deploy/` (with `node_modules` pre-installed), or download the `rynplan-cpanel-ready` artifact from the **Actions** tab and upload it to Imbra.
3. **Static frontend only (no AI/backend routes)**: Point `public_html` to the **contents** of `cpanel-deploy/dist/` (not the repo root). For full Gemini AI generation, use the Node.js App method above.

## 3. Configure "Setup Node.js App" in cPanel

1. Open **cPanel → Setup Node.js App → Create Application**.
2. Set:
   - **Node.js version**: `20.x` or `22.x` (LTS)
   - **Application mode**: `Production`
   - **Application root**: `rynplan`
   - **Application URL**: your domain or subdomain (e.g., `plan.yourdomain.com`)
   - **Application startup file**: `app.cjs`
3. Click **Create**.
4. Under **Environment variables**, add:
   - `NODE_ENV` = `production`
   - `GEMINI_API_KEY` = *(your Google Gemini API key)*
   - `APP_URL` = `https://your-domain.com`
   - `ADMIN_PASSCODE` = *(optional fallback passcode for Curriculum Admin)*
   - `MOMO_WEBHOOK_SECRET` = *(optional, min 16 chars if using automated Mobile Money webhooks)*
   - `MOMO_PROVIDER` = *(optional, e.g. `mtn_momo` / `airtel_money`)*
5. Click **Save**, then click **Run NPM Install**.
   *(Uses the lean runtime-only `package.json` for fast, low-memory installs on shared cPanel hosting.)*
6. Click **Restart**.

## 4. Authorize Your Domain in Firebase Auth (Required for Google Sign-In)

1. Open **Firebase Console** for project `gen-lang-client-0353969977`.
2. Go to **Authentication → Settings → Authorized domains**.
3. Click **Add domain** and add your exact live domain (without `https://`, e.g., `plan.yourdomain.com` or `yourdomain.com`).
4. Sign in on your live site with **`rynzulu@gmail.com`** (the configured initial admin account) to unlock the Admin Console.

## 5. Verify Deployment

- Visit `https://your-domain.com/api/health` → should return JSON with `"ok": true` and `"aiConfigured": true`.
- Visit `https://your-domain.com` → should load the **rYN Plan** sign-in screen.
- Check writable permissions on `data/`, `uploads/curriculum/`, and `.cdc-cache/` (usually `755` under your cPanel user).

## Updating Later

1. Run `npm run build:cpanel` locally or in AI Studio.
2. Upload and extract the new `rynplan-cpanel.zip` into `/home/YOUR_USER/rynplan` (back up `data/` and `uploads/` first so you keep any server-side curriculum uploads).
3. Click **Restart** in **cPanel → Setup Node.js App** (only re-run **Run NPM Install** if dependencies changed).

## Notes

- **Do not overwrite** the Passenger configuration block that cPanel automatically writes to `public_html/.htaccess`. See `htaccess.example` for optional HTTPS/security headers.
- For server-side file uploads larger than a few MB, confirm your cPanel/LiteSpeed reverse proxy allows the desired request body size.
