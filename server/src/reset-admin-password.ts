import { config } from "./config.js";
import { getDb, run } from "./db/index.js";
import { hashPassword } from "./auth/index.js";

getDb();
if (!config.auth.superAdminEmail || !config.auth.superAdminPassword) {
  console.error("Credentials missing in .env");
  process.exit(1);
}
const hash = hashPassword(config.auth.superAdminPassword);
const changes = run(
  "UPDATE users SET password_hash = ? WHERE email = ? COLLATE NOCASE",
  [hash, config.auth.superAdminEmail],
).changes;
console.log(`Updated ${changes} admin password hash from .env`);
