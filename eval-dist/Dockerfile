# syntax=docker/dockerfile:1.7
#
# Obfuscated eval-server image. Ships only the minified+obfuscated SvelteKit
# adapter-node bundle — no TypeScript sources, no source maps, no Drizzle
# schema files. Gated to /api/external/* via EVAL_SERVER_MODE.

# ── Build stage ───────────────────────────────────────────────────────────────
FROM oven/bun:1 AS build
WORKDIR /app

# Native toolchain: better-sqlite3 has no prebuilt binary for Bun's Node ABI and
# falls back to node-gyp. The binary it produces here is thrown away — only the
# `deps` stage's node_modules reaches the runtime — but the install must succeed.
# Install scripts cannot be skipped wholesale: sharp (via @xenova/transformers)
# needs its own postinstall to run or `vite build` fails.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

# Install everything (build deps + runtime deps)
COPY package.json bun.lock ./
RUN bun install --no-progress

# Bring in sources and produce the adapter-node bundle
COPY . .
RUN bun run build

# Strip source maps that vite/svelte may have emitted
RUN find build -name '*.map' -delete 2>/dev/null || true

# Obfuscate the server bundle. Conservative settings — string-array transforms
# break a few SvelteKit chunks, so we stick with identifier/control-flow only.
RUN bun add -d javascript-obfuscator@4.1.1
RUN node -e "                                                              \
const fs = require('fs'); const path = require('path');                    \
const obf = require('javascript-obfuscator');                              \
const walk = d => fs.readdirSync(d, {withFileTypes:true}).flatMap(e => {   \
  const p = path.join(d, e.name);                                          \
  return e.isDirectory() ? walk(p) : (e.name.endsWith('.js') ? [p] : []);  \
});                                                                        \
const opts = {                                                             \
  compact: true,                                                           \
  controlFlowFlattening: false,                                            \
  identifierNamesGenerator: 'mangled-shuffled',                            \
  renameGlobals: false,                                                    \
  selfDefending: false,                                                    \
  simplify: true,                                                          \
  splitStrings: false,                                                     \
  stringArray: false,                                                      \
  transformObjectKeys: false,                                              \
  unicodeEscapeSequence: false,                                            \
};                                                                         \
for (const f of walk('build')) {                                           \
  const src = fs.readFileSync(f, 'utf8');                                  \
  if (src.length > 2_000_000) continue;                                    \
  try { fs.writeFileSync(f, obf.obfuscate(src, opts).getObfuscatedCode()); }\
  catch (e) { console.warn('skip', f, e.message); }                        \
}                                                                          \
"

# ── Production deps ───────────────────────────────────────────────────────────
# Installed with npm on the *runtime* Node version, not with Bun: better-sqlite3
# is a native module, and prebuild-install only fetches a matching prebuilt
# binary when the installing Node ABI equals the one that will load it. Bun
# would instead compile from source against its own (Node 24) headers, which
# fails outright in oven/bun:1 (no toolchain) and would not load on node:20.
FROM node:20-slim AS deps
WORKDIR /app
COPY package.json ./
# --legacy-peer-deps: svelte-chartjs declares a svelte@^4 peer that the project
# (svelte 5) does not satisfy. Bun installs through it; npm refuses without this.
RUN npm install --omit=dev --legacy-peer-deps --no-audit --no-fund

# ── Runtime ───────────────────────────────────────────────────────────────────
FROM node:20-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV EVAL_SERVER_MODE=1

COPY --from=deps  /app/node_modules ./node_modules
COPY --from=build /app/build        ./build
COPY --from=build /app/package.json ./package.json

# Shared ground-truth question set. Baked into the image (not bind-mounted) so
# neither party can redefine what "correct retrieval" means for their own run.
COPY --from=build /app/eval-dist/seed/questions.json ./seed/questions.json
RUN mkdir -p /app/data

# Drop any leftover dev artifacts and verify no .ts / .map remain
RUN find . -name '*.ts' -not -path './node_modules/*' -delete \
 && find . -name '*.map' -not -path './node_modules/*' -delete \
 && find . -name 'tsconfig*.json' -not -path './node_modules/*' -delete \
 && find . -name 'svelte.config*' -not -path './node_modules/*' -delete

# Fail the build — not the first request — if the native SQLite binary or the
# question set did not survive the strip step above.
RUN node -e "require('better-sqlite3'); console.log('better-sqlite3 OK')" \
 && node -e "const q=require('./seed/questions.json'); if(!q.version||!Array.isArray(q.queries)) throw new Error('bad questions.json'); console.log('questions.json OK:', q.queries.length, 'queries, version', q.version)"

EXPOSE 3000
CMD ["node", "build/index.js"]
