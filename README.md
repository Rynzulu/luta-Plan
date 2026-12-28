# rYN Plan — Ready to Deploy (GitHub Desktop -> Imbra iPanel / cPanel)

This folder contains the pre-built production app. No `vite build` step is needed on the server.

## Stages
1. Extract `rynplan-cpanel.zip` into a **new, empty GitHub Desktop repository**.
   - Confirm `dist/`, `server.js`, `app.cjs`, `index.js`, `package.json`, `data/`, and `firebase-applet-config.json` are all listed before committing.
   - Never add a `.env` file containing secrets to GitHub.
2. Commit and push to GitHub.
3. In **Imbra iPanel -> Websites -> Add Website -> Node.js**:
   - Select **Use an Existing Domain** (`plan.ryntechbols.online`).
   - Node.js version: **20 or 22 LTS**.
   - Entry Point: **`server.js`** (or `app.cjs` on cPanel Passenger).
4. Connect/pull your GitHub repo into that website root folder (remove any default Imbra `index.html`/`index.php`).
5. Set Environment Variables in the Node.js settings:
   - `NODE_ENV=production`
   - `GEMINI_API_KEY=<your key>`
   - `APP_URL=https://plan.ryntechbols.online`
6. Install runtime packages (`npm install --omit=dev` or the panel Install button) and click **Restart**.
7. Enable **SSL -> Install Free SSL Certificate** for `plan.ryntechbols.online`.
8. Add `plan.ryntechbols.online` under **Firebase Console -> Authentication -> Settings -> Authorized domains**.
9. Verify `https://plan.ryntechbols.online/api/health` returns `"ok": true` and `"distFound": true`.
