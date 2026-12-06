import { app } from "electron";
import path from "node:path";

/**
 * The app was called "Billing & Orders" until 0.2.39 and is "Quikpair ERP" now. Electron names its data folder after the
 * app, and that folder holds everything a shop PC keeps: the offline database (pgdata), licence, settings, backups,
 * logs and the signed-in session. So the folder keeps its old name — on PCs that update and on new installs alike —
 * and nothing has to move. Imported first in main.ts, before anything reads userData.
 */
export const DATA_FOLDER = "Billing & Orders";
app.setPath("userData", path.join(app.getPath("appData"), DATA_FOLDER));
