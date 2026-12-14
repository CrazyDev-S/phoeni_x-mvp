/**
 * Send the desktop app just built to the server, which offers it to every
 * installed copy: `npm run publish:desktop`, or with a server address after `--`.
 *
 * The build has to be signed (docs/desktop.md). That signature is what the
 * server checks, so there is no account or token to give.
 */
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BUNDLES = join(ROOT, "apps/desktop/src-tauri/target/release/bundle");
const SYSTEM = { win32: "windows", darwin: "darwin", linux: "linux" }[process.platform];
const PROCESSOR = { x64: "x86_64", arm64: "aarch64" }[process.arch];
const KIND = { ".exe": "nsis", ".app.tar.gz": "app", ".AppImage": "appimage", ".deb": "deb" };

const stop = (message) => {
  console.error(message);
  process.exit(1);
};

// The same address the app was built with, unless another is named.
try {
  process.loadEnvFile(join(ROOT, "apps/web/.env"));
} catch {
  // Not every machine keeps one.
}
const server = (process.argv[2] || process.env.NEXT_PUBLIC_API_URL || "").replace(/\/+$/, "");
if (!server) stop("Which server? Give its address: npm run publish:desktop -- http://host:8000");

const { version } = JSON.parse(await readFile(join(ROOT, "apps/desktop/package.json"), "utf8"));

// Older builds stay in the folder, so go by the version inside each signature.
const files = await readdir(BUNDLES, { recursive: true }).catch(() => []);
const built = [];
for (const file of files.filter((name) => name.endsWith(".sig"))) {
  const signature = (await readFile(join(BUNDLES, file), "utf8")).trim();
  const comment = Buffer.from(signature, "base64").toString();
  if (comment.split(/[\t\n]/).includes(`version:${version}`)) {
    built.push({ path: join(BUNDLES, file.slice(0, -".sig".length)), signature });
  }
}
if (!built.length) stop(`No signed build of ${version} in ${BUNDLES}. Run npm run build:desktop first.`);

for (const { path, signature } of built) {
  const kind = Object.entries(KIND).find(([ending]) => path.endsWith(ending))?.[1];
  const address = `${server}/api/v1/desktop/updates/${SYSTEM}-${PROCESSOR}-${kind}`;
  const reply = await fetch(address, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "X-Signature": signature },
    body: await readFile(path),
  }).catch((error) => stop(`${server} did not answer: ${error.cause?.message ?? error.message}`));
  if (!reply.ok) {
    const { detail } = await reply.json().catch(() => ({}));
    stop(`${basename(path)}: ${typeof detail === "string" ? detail : `refused (${reply.status})`}`);
  }
  console.log(`${basename(path)}: installed apps will now move to ${version}`);
}
