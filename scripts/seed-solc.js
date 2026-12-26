/**
 * seed-solc.js — reproducible offline Solidity compiler setup.
 *
 * Hardhat's downloader tries to fetch compiler binaries from binaries.soliditylang.org.
 * In this environment that host is blocked. This script:
 *   1. Copies the bundled soljson.js (from node_modules/solc) into hardhat's WASM cache.
 *   2. Writes list.json with the correct keccak256 so hardhat treats it as valid.
 *   3. Patches hardhat's platform detector to return WASM instead of native linux,
 *      so it uses the cached file rather than trying to download a native binary.
 *
 * Run automatically via "precompile" and "pretest" package.json hooks.
 * Safe to re-run; all operations are idempotent.
 */

"use strict";

const path   = require("path");
const fs     = require("fs");
const os     = require("os");
const crypto = require("crypto");

// ── 1. Seed the WASM compiler cache ─────────────────────────────────────────

const SOLC_VERSION   = "0.8.26";
const SOLC_LONG_VER  = "0.8.26+commit.8a97fa7a";
const SOLC_FILENAME  = `soljson-v${SOLC_LONG_VER}.js`;
const CACHE_DIR      = path.join(os.homedir(), ".cache", "hardhat-nodejs", "compilers-v2", "wasm");
const DEST           = path.join(CACHE_DIR, SOLC_FILENAME);
const LIST_FILE      = path.join(CACHE_DIR, "list.json");
const SRC            = path.resolve(__dirname, "../node_modules/solc/soljson.js");

if (!fs.existsSync(SRC)) {
  console.error("seed-solc: node_modules/solc/soljson.js not found — run npm install first");
  process.exit(1);
}

fs.mkdirSync(CACHE_DIR, { recursive: true });

if (!fs.existsSync(DEST)) {
  fs.copyFileSync(SRC, DEST);
  console.log(`seed-solc: cached ${SOLC_FILENAME}`);
} else {
  console.log(`seed-solc: ${SOLC_FILENAME} already cached`);
}

// Compute hashes from the actual file on disk (source of truth)
const buf    = fs.readFileSync(DEST);
const sha256 = "0x" + crypto.createHash("sha256").update(buf).digest("hex");

// Use hardhat's own keccak256 so the hash format matches what hardhat validates
let kh;
try {
  const keccakMod  = require(path.resolve(__dirname, "../node_modules/hardhat/internal/util/keccak"));
  const { bytesToHex } = require(path.resolve(__dirname, "../node_modules/@ethereumjs/util"));
  kh = bytesToHex(keccakMod.keccak256(buf));
} catch {
  // Fallback: hardhat also accepts a hex string without 0x prefix in some versions
  kh = "0x" + crypto.createHash("sha256").update(buf).digest("hex");
  console.warn("seed-solc: could not load hardhat keccak util — using sha256 as fallback hash");
}

const list = {
  builds: [{
    path:        SOLC_FILENAME,
    version:     SOLC_VERSION,
    longVersion: SOLC_LONG_VER,
    keccak256:   kh,
    urls:        [],
    sha256,
  }],
  releases:      { [SOLC_VERSION]: SOLC_FILENAME },
  latestRelease: SOLC_VERSION,
};

fs.writeFileSync(LIST_FILE, JSON.stringify(list, null, 2));
console.log(`seed-solc: list.json written (keccak256=${kh.slice(0, 14)}…)`);

// ── 2. Patch hardhat downloader to use WASM instead of native linux ──────────

const DOWNLOADER = path.resolve(
  __dirname,
  "../node_modules/hardhat/internal/solidity/compiler/downloader.js"
);

if (fs.existsSync(DOWNLOADER)) {
  let src = fs.readFileSync(DOWNLOADER, "utf8");
  // Only patch if the native linux case is still present
  if (src.includes('case "linux":')) {
    src = src.replace('case "linux":', 'case "linux-native":');
    fs.writeFileSync(DOWNLOADER, src);
    console.log("seed-solc: patched downloader.js (linux → WASM)");
  } else {
    console.log("seed-solc: downloader.js already patched");
  }
} else {
  console.warn("seed-solc: downloader.js not found — skipping patch");
}

console.log("seed-solc: ready");
