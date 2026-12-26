# MECCA.DAO Engineering State

**Date:** 2026-12-26  
**Maintainer:** Zayin Bey (founder), open for Chateesha independent review  

---

## Repository

`Moor-Essential-Community/Moor-Essential-Community`

## Active Branch

`feat/matriarchal-authorization`

## Base Commit (branch point)

`2a49a778e4bea4166bd6517cc019760632ddd791`  
_(chore: add GitHub Pages deployment workflow for frontend)_

---

## Build Setup

The environment's network proxy blocks `binaries.soliditylang.org`, so the solc compiler must be seeded from the bundled `node_modules/solc/soljson.js` before hardhat compiles.

**One-time setup (already done in this container):**

```bash
npm install

# Seed WASM solc cache
node -e "
const path=require('path'),fs=require('fs'),os=require('os'),crypto=require('crypto');
const keccakMod=require('./node_modules/hardhat/internal/util/keccak');
const {bytesToHex}=require('./node_modules/@ethereumjs/util');
const cacheDir=path.join(os.homedir(),'.cache','hardhat-nodejs','compilers-v2','wasm');
fs.mkdirSync(cacheDir,{recursive:true});
const dest=path.join(cacheDir,'soljson-v0.8.26+commit.8a97fa7a.js');
fs.copyFileSync('./node_modules/solc/soljson.js',dest);
const buf=fs.readFileSync(dest),kh=bytesToHex(keccakMod.keccak256(buf));
const sha256='0x'+crypto.createHash('sha256').update(buf).digest('hex');
const list={builds:[{path:'soljson-v0.8.26+commit.8a97fa7a.js',version:'0.8.26',
  longVersion:'0.8.26+commit.8a97fa7a',keccak256:kh,urls:[],sha256}],
  releases:{'0.8.26':'soljson-v0.8.26+commit.8a97fa7a.js'},latestRelease:'0.8.26'};
fs.writeFileSync(path.join(cacheDir,'list.json'),JSON.stringify(list));
"

# Patch hardhat to use WASM instead of native linux binary
sed -i 's/case "linux":/case "linux-native":/' \
  node_modules/hardhat/internal/solidity/compiler/downloader.js
```

---

## Exact Test Commands

```bash
# Compile
npx hardhat compile

# Full test suite
npx hardhat test

# Single file
npx hardhat test test/MatriarchalAuthorization.test.js

# Gas report
REPORT_GAS=true npx hardhat test
```

---

## Test Results (2026-12-26)

```
59 passing (2s)
0 failing

Breakdown:
  MECCAGovernor               2/2
  MECCANFTMembership          6/6
  MECCAPhilanthropyVault      6/6
  MECCAStaking                6/6
  MECCAToken                  7/7
  MECCATreasury               5/5
  MECToken                    6/6
  MatriarchalAuthorization   21/21
```

---

## Contract Changes on This Branch

| File | Change |
|------|--------|
| `contracts/MatriarchalAuthorization.sol` | **NEW** — EIP-712 maternal autograph gate |
| `hardhat.config.js` | Solc 0.8.24→0.8.26, evmVersion: cancun |
| `contracts/MECCANFTMembership.sol` | Fix: em-dash in string literal; `_update` override list |
| `test/MECCAToken.test.js` | Align name/supply with actual contract values |
| `test/MECCANFTMembership.test.js` | Align soulbound revert string |
| `test/MECCAStaking.test.js` | Fund 1M rewards (not 100k) to cover 7-day test |
| `test/MECCAGovernor.test.js` | Use `mine()` for block-number voting delay/period |
| `test/MatriarchalAuthorization.test.js` | **NEW** — 21 tests |
| `.github/workflows/ci.yml` | **NEW** — CI: compile + test + gas report |

---

## MatriarchalAuthorization — Design Summary

`contracts/MatriarchalAuthorization.sol`

### What it enforces
Protected governance actions require an EIP-712 typed-data signature from the designated maternal key (Mikumwakàn). No execution proceeds without this autograph.

### Security properties tested
- Valid signature: verified ✓  
- Wrong signer (impersonation/replay): rejected ✓  
- Expired signature: rejected ✓  
- Nonce replay protection: used nonce rejected on second call ✓  
- Non-executor cannot consume authorization: AccessControl revert ✓  
- Direct key rotation by matriarch: works ✓  
- Wrong signer cannot rotate key directly: rejected ✓  
- Rotation nonce reuse: rejected ✓  
- Guardian emergency recovery: propose → confirm → timelock → execute ✓  
- Insufficient guardian confirmations: rejected ✓  
- Double-confirmation by same guardian: rejected ✓  
- Non-guardian rotation attempt (bypass protection): AccessControl revert ✓  
- Guardian quorum raise: works ✓  
- Quorum below minimum (bypass protection): rejected ✓  
- Non-admin quorum change (bypass protection): AccessControl revert ✓  
- ERC-20 transfer calldata authorization: verified ✓  
- Different calldata with same nonce/sig: rejected ✓  

### Architecture decisions
- **EIP-712** (not raw `eth_sign`) — domain-separated, typed, human-readable in wallets
- **Per-nonce replay protection** — not sequential; callers choose nonces (monotonic or random)
- **3-day timelock on guardian recovery** — prevents rushed coordinated attack
- **MIN_GUARDIAN_QUORUM = 2** — hardcoded floor, cannot be lowered by any admin path
- **Governance bypass protection** — quorum lowering requires DEFAULT_ADMIN_ROLE (timelock)

---

## Outstanding Blockers

| # | Blocker | Severity | Owner |
|---|---------|----------|-------|
| 1 | `binaries.soliditylang.org` blocked by network proxy — requires manual solc seed on each fresh container | Medium | Infra |
| 2 | No Polygon Amoy testnet CI fixture (needs `FORK_RPC` archive key) | Low | Zayin Bey |
| 3 | Safe v1.3/v1.4 version on Amoy not confirmed — MatriarchalAuthorization as Safe module requires version check before wiring | Medium | Chateesha |
| 4 | Native wallet (mecca.dao/wallet) on separate branch `wallet/native-lifecycle-beta` — Expo SDK 58, 10/10 unit tests pass locally; pending Amoy end-to-end round-trip | Medium | Zayin Bey |

---

## Next Tasks

1. **Chateesha review** — independent audit of `MatriarchalAuthorization.sol` and tests  
2. **Safe version check** — confirm Safe version deployed on Amoy, then wire MatriarchalAuthorization as a Safe module or standalone guard  
3. **Sale vault fork tests** — requires archive RPC key for `FORK_RPC` env var  
4. **Non-USD currency policy verification** — ERC-20 signing against ratified swap calldata  
5. **Amoy wallet E2E** — fund throwaway deployer `0x1C77e37D7cb6b0F627e2b561f310449154cd4a14`, test send/receive through Send screen  

---

## Task Ownership

| Task | Owner | Status |
|------|-------|--------|
| MatriarchalAuthorization contract | Claude (this session) | Done — 21/21 tests ✓ |
| Existing test fixes (38 tests) | Claude (this session) | Done ✓ |
| CI pipeline | Claude (this session) | Done ✓ |
| Independent security review | Chateesha | Pending — see draft PR |
| Safe module wiring | TBD after Chateesha review | Blocked on Safe version |
| Wallet Amoy E2E | Zayin Bey | In progress |

---

## Standing Rules (non-negotiable)

- MECCA = utility token; MEC = governance token  
- Mikumwakàn = mother, faith and purpose of the ecosystem  
- Founding beta under Zayin Bey's direction  
- Permanent governance requires mandatory maternal autographs  
- Synthetic credentials and testnet assets only  
- No production deployment or mainnet transactions without founder authorization  
- Preserve existing treasury configuration (`0xA143d0E8Ec9B12738fE83d682AA8DD0A8B012E0b`)  
