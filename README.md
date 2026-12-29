# rYN Plan — Self-Hosted on Imbra (Node.js + MySQL, No Firebase)

This folder contains the pre-built production app. No `vite build` step is needed on the server.

## Stages
1. Extract `rynplan-cpanel.zip` into a **new, empty GitHub Desktop repository**.
   - Confirm `web/`, `server.js`, `app.cjs`, `index.js`, `package.json`, and `data/` are all listed before committing.
   - Never add a `.env` file containing secrets to GitHub.
2. Commit and push to GitHub.
3. In **Imbra iPanel -> Databases -> MySQL**, create a database, database user, and password.
4. In **Imbra iPanel -> Websites -> Add Website -> Node.js**:
   - Select **Use an Existing Domain** (`plan.ryntechbols.online`).
   - Node.js version: **20 or 22 LTS**.
   - Entry Point: **`server.js`** (or `index.js` / `app.cjs`).
5. Connect/pull your GitHub repo into that website root folder (remove any default Imbra `index.html`/`index.php`).
6. Set Environment Variables in the Node.js settings:
   - `NODE_ENV=production`
   - `GEMINI_API_KEY=<your Gemini key>`
   - `APP_URL=https://plan.ryntechbols.online`
   - `DB_HOST=localhost` (or the MySQL host shown in iPanel)
   - `DB_PORT=3306`
   - `DB_NAME=<your MySQL database>`
   - `DB_USER=<your MySQL user>`
   - `DB_PASSWORD=<your MySQL password>`
7. Install runtime packages (`npm install --omit=dev` or the panel Install button) and click **Restart**.
   - Tables auto-create automatically on first startup.
8. Enable **SSL -> Install Free SSL Certificate** for `plan.ryntechbols.online`.
9. Verify `https://plan.ryntechbols.online/api/health` returns `"ok": true`, `"distFound": true`, and `"dbMode": "mysql"`.
10. Open `https://plan.ryntechbols.online` and create your first admin account (`rynzulu@gmail.com`).
