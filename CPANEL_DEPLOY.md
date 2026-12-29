# Deploying rYN Plan on Imbra (Node.js + MySQL — No Firebase)

rYN Plan now runs completely self-hosted on **Imbra (iPanel or cPanel)** using **Node.js (20/22)** and your **Imbra MySQL database**—no Firebase project or Google Authorized Domains setup required.

## 1. Create a MySQL Database on Imbra
1. Open **iPanel → Databases → MySQL** (or cPanel → MySQL Databases).
2. Create a database, database user, and strong password, and grant the user full access to the database.
3. Note your **Host** (usually `localhost` or `127.0.0.1`), **Port** (`3306`), **Database Name**, **Username**, and **Password**.

## 2. Extract & Push via GitHub Desktop
1. Extract **`rynplan-cpanel.zip`** into a **new, empty GitHub Desktop repository**.
2. Confirm **`web/`**, **`server.js`**, **`index.js`**, **`app.cjs`**, **`package.json`**, and **`data/`** are all listed (never commit a real `.env` file).
3. Commit and push to GitHub.

## 3. Configure Node.js in Imbra iPanel
1. Open **iPanel → Websites → Add Website → Node.js**.
2. Choose **Use an Existing Domain** (`plan.ryntechbols.online`).
3. Set **Node.js version** to **`20` or `22`**, and **Entry Point** to **`server.js`** *(or `app.cjs` on cPanel Passenger)*.
4. Pull/upload your GitHub repository files directly into the site's root folder (delete any Imbra default `index.html`/`index.php`).
5. Under **Environment variables**, add:
   - `NODE_ENV` = `production`
   - `GEMINI_API_KEY` = *(your Google Gemini API key)*
   - `APP_URL` = `https://plan.ryntechbols.online`
   - `DB_HOST` = *(your Imbra MySQL host, usually `localhost`)*
   - `DB_PORT` = `3306`
   - `DB_NAME` = *(your MySQL database name)*
   - `DB_USER` = *(your MySQL username)*
   - `DB_PASSWORD` = *(your MySQL password)*
6. Click **Install Packages** (runs `npm install --omit=dev`) and **Restart**. All MySQL tables auto-create automatically on startup.

## 4. Enable HTTPS & First-Time Admin Setup
1. Open **iPanel → Websites → `plan.ryntechbols.online` → SSL → Install Free SSL Certificate**.
2. Visit **`https://plan.ryntechbols.online/api/health`** → confirm `"ok": true`, `"distFound": true`, and `"dbMode": "mysql"`.
3. Visit **`https://plan.ryntechbols.online`** → complete the one-time **Create Admin Account** screen (`rynzulu@gmail.com` is prefilled—choose your own password of at least 8 characters).

*(If MySQL environment variables are not set yet, the app still runs cleanly using a local file at `data/app-store.json` until you add your MySQL credentials and restart.)*
