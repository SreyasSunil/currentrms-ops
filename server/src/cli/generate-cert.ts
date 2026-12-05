/**
 * HTTPS certificate for the office network, signed by a permanent office CA.
 *
 *   data/office-ca.pem      the office certificate authority (public; install
 *                           it once on every PC/phone as a trusted root)
 *   data/office-ca-key.pem  its private key (never leaves the server)
 *   data/cert.pem, key.pem  the server certificate, signed by the CA
 *
 * The CA is created only the first time (valid 10 years). Re-running this
 * makes a fresh server certificate for new names/IPs, and devices that already
 * trust the CA keep trusting it — no new browser warnings.
 *
 * Usage: npm run cert:generate -w server -- [extra names or IPs...]
 */
import selfsigned from "selfsigned";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { config, ensureDatabaseDir } from "../config.js";

const DAY = 24 * 3600 * 1000;

const hosts = new Set(["localhost", "127.0.0.1"]);
try { hosts.add(new URL(config.auth.publicBaseUrl).hostname); } catch { /* ignore */ }
for (const h of process.argv.slice(2)) if (h) hosts.add(h);

ensureDatabaseDir();
const dir = path.dirname(config.databasePath);
const caPath = path.join(dir, "office-ca.pem");
const caKeyPath = path.join(dir, "office-ca-key.pem");
const certPath = config.auth.tlsCertPath || path.join(dir, "cert.pem");
const keyPath = config.auth.tlsKeyPath || path.join(dir, "key.pem");

// 1. The office CA — made once, reused forever after.
let ca: { cert: string; key: string };
if (fs.existsSync(caPath) && fs.existsSync(caKeyPath)) {
  ca = { cert: fs.readFileSync(caPath, "utf8"), key: fs.readFileSync(caKeyPath, "utf8") };
  console.log(`Office CA:   ${caPath} (existing — devices that trust it stay trusted)`);
} else {
  const made = await selfsigned.generate(
    [{ name: "commonName", value: `Current RMS Ops Office CA (${os.hostname()})` },
     { name: "organizationName", value: "Current RMS Ops" }],
    {
      notAfterDate: new Date(Date.now() + 3650 * DAY),
      keySize: 2048,
      algorithm: "sha256",
      extensions: [
        { name: "basicConstraints", cA: true, pathLenConstraint: 0, critical: true },
        { name: "keyUsage", keyCertSign: true, cRLSign: true, critical: true },
      ],
    },
  );
  ca = { cert: made.cert, key: made.private };
  fs.writeFileSync(caPath, ca.cert);
  fs.writeFileSync(caKeyPath, ca.key, { mode: 0o600 });
  console.log(`Office CA:   ${caPath} (NEW — install it once on each device)`);
}

// 2. The server certificate, signed by the CA. Browsers cap server
//    certificates at ~825 days (Apple), so keep under that.
const altNames: Array<{ type: 2 | 7; value?: string; ip?: string }> = [...hosts].map((host) =>
  /^\d+\.\d+\.\d+\.\d+$/.test(host) ? { type: 7, ip: host } : { type: 2, value: host },
);
const leaf = await selfsigned.generate([{ name: "commonName", value: [...hosts][0] }], {
  notAfterDate: new Date(Date.now() + 800 * DAY),
  keySize: 2048,
  algorithm: "sha256",
  ca,
  extensions: [
    { name: "basicConstraints", cA: false },
    { name: "keyUsage", digitalSignature: true, keyEncipherment: true, critical: true },
    { name: "extKeyUsage", serverAuth: true },
    { name: "subjectAltName", altNames },
  ],
});

// Serve the chain (server cert + CA) so every client can build the path.
fs.writeFileSync(certPath, leaf.cert.trimEnd() + "\n" + ca.cert.trimEnd() + "\n");
fs.writeFileSync(keyPath, leaf.private, { mode: 0o600 });
console.log(`Certificate: ${certPath}`);
console.log(`Key:         ${keyPath}`);
console.log(`Names:       ${[...hosts].join(", ")}`);
console.log("Devices: open https://<server>/office-ca.crt and install it as a trusted root (see docs).");
