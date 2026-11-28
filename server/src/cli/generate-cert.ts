/**
 * Generate a self-signed TLS certificate for local SSO testing.
 *
 * Microsoft and Google reject `http://192.168.x.x` redirect URLs, so the
 * callback endpoint needs HTTPS. A self-signed certificate is fine here: each
 * device on the LAN just has to trust it once (or click through the browser
 * warning). For a permanent setup, use a real certificate / reverse proxy.
 */
import selfsigned from "selfsigned";
import fs from "node:fs";
import path from "node:path";
import { config, ensureDatabaseDir } from "../config.js";

const hosts = new Set(["localhost", "127.0.0.1"]);
try { hosts.add(new URL(config.auth.publicBaseUrl).hostname); } catch { /* ignore */ }
const extra = process.argv.slice(2);
for (const h of extra) hosts.add(h);

const attrs = [{ name: "commonName", value: [...hosts][0] }];
const altNames: Array<{ type: 1 | 2 | 6 | 7; value?: string; ip?: string }> = [...hosts].map((host) =>
  /^\d+\.\d+\.\d+\.\d+$/.test(host) ? { type: 7, ip: host } : { type: 2, value: host },
);

const pems = await selfsigned.generate(attrs, {
  notAfterDate: new Date(Date.now() + 825 * 24 * 3600 * 1000),
  keySize: 2048,
  algorithm: "sha256",
  extensions: [
    { name: "subjectAltName", altNames },
    { name: "basicConstraints", cA: true },
    { name: "keyUsage", keyCertSign: true, digitalSignature: true, keyEncipherment: true },
    { name: "extKeyUsage", serverAuth: true, clientAuth: true },
  ],
});

ensureDatabaseDir();
const dir = path.dirname(config.databasePath);
const certPath = config.auth.tlsCertPath || path.join(dir, "cert.pem");
const keyPath = config.auth.tlsKeyPath || path.join(dir, "key.pem");
fs.writeFileSync(certPath, pems.cert);
fs.writeFileSync(keyPath, pems.private);
console.log(`Certificate: ${certPath}`);
console.log(`Key:         ${keyPath}`);
console.log(`Names:       ${[...hosts].join(", ")}`);
console.log("Set TLS_CERT_PATH / TLS_KEY_PATH in .env (or leave blank to use these defaults).");
