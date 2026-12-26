# MECCA.DAO Engineering State

**Date:** 2026-12-26 (increment 2)
**Branch:** `feat/matriarchal-authorization`
**Draft PR:** https://github.com/Moor-Essential-Community/Moor-Essential-Community/pull/2
**Maintainer:** Zayin Bey (founder), open for Chateesha independent review

---

## Repository Map

| Repo | Purpose | Visibility |
|------|---------|-----------|
| `Moor-Essential-Community/Moor-Essential-Community` | Smart contract library (THIS repo) | Public |
| `Moor-Essential-Community/mecca.dao` | Next.js web app + Amoy deployed contracts | Private |

These are complementary, not duplicates. Contracts live here; the web app imports ABIs from this repo.

---

## Token Supply — Ratified Model

| Token | Symbol | Supply | Purpose |
|-------|--------|--------|---------|
| MECToken | MEC | 144,000,000 | Governance voting (sacred numerology) |
| MECCAToken | MECCA | 9,000,000,000 | Ecosystem utility / settlement |

Commit `ec8db0c` already ratified this split. No migration needed. The `mecca.dao` repo `MECCA_Amoy.sol` / `MEC_Amoy.sol` confirm the same values on-chain.

---

## Staking Economic Policy — Requires Founder Ratification

`MECCAStaking.sol` uses a per-second emission rate (`rewardRate`) set by the owner (DAO Timelock). There is no hardcoded APY cap or emission ceiling in the contract.

**Decision required from Zayin Bey before mainnet:**
- Maximum emission rate (tokens/second)
- Total reward allocation as a % of MECCA supply
- Minimum staking lock period (currently 0 — unstake anytime)

---

## Compiler Setup — Reproducible (no manual steps)

The network proxy blocks `binaries.soliditylang.org`. Fixed by:
- `scripts/seed-solc.js`: seeds WASM cache from bundled `node_modules/solc/soljson.js` and patches `hardhat/internal/solidity/compiler/downloader.js` to use WASM instead of the native linux binary.
- `precompile` and `pretest` hooks in `package.json` run `seed-solc.js` automatically.
- CI workflow (`ci.yml`) runs `npm run compile` which triggers `precompile` automatically.

No manual setup needed on a fresh `npm ci`.

---

## Exact Test Commands

```bash
npm install                        # installs deps
npm run compile                    # seeds solc + compiles
npm test                           # seeds solc + runs all tests
npx hardhat test test/<file>.test.js  # single file

# Archive fork tests (requires Alchemy key)
FORK_RPC=https://polygon-amoy.g.alchemy.com/v2/<KEY> npx hardhat test

# Gas report
REPORT_GAS=true npx hardhat test
```

---

## Test Results (2026-12-26 increment 2)

```
85 passing (2s)
0 failing

Breakdown:
  MECCAGovernor                           2/2
  MECCANFTMembership                      6/6
  MECCAPhilanthropyVault                  6/6
  MECCAStaking                            6/6
  MECCAToken                              7/7
  MECCATreasury                           5/5
  MECToken                                6/6
  MatriarchalAuthorization               21/21
  SwapCalldataValidator                  19/19
  MatriarchalEnforcement (integration)   7/7
```

---

## Contract Changes — Increment 2

| File | Change |
|------|--------|
| `contracts/SwapCalldataValidator.sol` | **NEW** — fail-closed swap calldata validation per non-USD policy |
| `scripts/seed-solc.js` | **NEW** — reproducible offline solc setup (seeds cache + patches downloader) |
| `hardhat.config.js` | Added `polygonAmoy` network (chain 80002), `FORK_RPC` fork support |
| `package.json` | Added `precompile`/`pretest` hooks invoking `seed-solc.js` |
| `test/SwapCalldataValidator.test.js` | **NEW** — 19 tests covering all policy dimensions |
| `test/MatriarchalEnforcement.integration.test.js` | **NEW** — 7 integration tests: ERC-20/ETH/swap paths, cross-operation replay, governance bypass |

---

## Safe on Polygon Amoy — Canonical Addresses

Safe is deployed deterministically via the singleton factory on all EVM chains.

| Contract | Version | Address |
|----------|---------|---------|
| Safe Singleton | v1.4.1 | `0x41675C099F32341bf84BFc5382aF534df5C7461a` |
| Safe ProxyFactory | v1.4.1 | `0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67` |
| CompatibilityFallbackHandler | v1.4.1 | `0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99` |
| Safe Singleton | v1.3.0 | `0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552` |

**Guard interface (IGuard — Safe v1.3+):**
```solidity
function checkTransaction(address to, uint256 value, bytes memory data, Enum.Operation operation,
    uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken,
    address payable refundReceiver, bytes memory signatures, address msgSender) external;
function checkAfterExecution(bytes32 txHash, bool success) external;
```

**MatriarchalAuthorization as Safe Guard — integration path (requires founder authorization):**
1. Deploy `MatriarchalAuthorization` on Amoy
2. Call `Safe.setGuard(address(ma))` via Safe transaction
3. `checkTransaction()` will call `ma.verifyAuthorization()` for protected calls
4. Protected calls without maternal signature will revert at the Safe guard layer

**Live RPC verification** of Safe deployment on Amoy requires `FORK_RPC` (Alchemy Amoy archive key). See blockers.

---

## SwapCalldataValidator — Policy Summary

Implements the ratified non-USD currency policy:
- Settlement currency MUST be MECCA
- USD stablecoins (USDC, USDT, DAI) are explicitly blocked as settlement
- Every router must be explicitly allowlisted
- Every intermediate token must be explicitly allowlisted
- Recipient must match expected caller (no calldata hijacking)
- `amountOutMinimum > 0` (prevents dust attacks)
- Fail-closed: any unlisted parameter reverts

Policy admin (DAO Timelock) can add/remove routers and intermediates. Only DEFAULT_ADMIN_ROLE can change the settlement token.

---

## Outstanding Blockers

| # | Blocker | Severity | Owner |
|---|---------|----------|-------|
| 1 | `FORK_RPC` Alchemy Amoy archive key not in `.env` — fork-dependent tests cannot run | High | Zayin Bey |
| 2 | Safe deployed at canonical Amoy addresses not yet RPC-verified (blocked by #1) | Medium | Chateesha after #1 |
| 3 | `MatriarchalAuthorization` as Safe Guard — `checkTransaction()` wrapper not yet implemented | Medium | After Safe version confirmed |
| 4 | Staking emission rate / APY cap / lock period — requires founder policy ratification | High | Zayin Bey |
| 5 | Sale vault fork tests (from `mecca.dao` repo) — requires `FORK_RPC` | Medium | After #1 |
| 6 | Native wallet Amoy E2E (branch `wallet/native-lifecycle-beta`) — Expo SDK 58, needs throwaway deployer funded on Amoy | Medium | Zayin Bey |

---

## Decisions Required from Founder (Zayin Bey)

1. **Staking policy:** max emission rate, total reward allocation, minimum lock period
2. **Alchemy Amoy key:** provide `FORK_RPC` = `https://polygon-amoy.g.alchemy.com/v2/<KEY>` in `.env` for fork tests
3. **Safe guard activation:** approve the transaction that calls `Safe.setGuard(address(ma))` on Amoy
4. **SwapCalldataValidator routers:** confirm which routers are approved for Amoy (QuickSwap, Uniswap V3)
5. **Merge authorization:** explicit approval before merging `feat/matriarchal-authorization` → `main`

---

## Next Tasks

| Task | Prerequisite | Owner |
|------|-------------|-------|
| `MatriarchalAuthorization` as Safe Guard wrapper (`checkTransaction`) | Safe version confirmed | Engineering |
| Alchemy fork tests for sale vault | `FORK_RPC` key | Engineering after key |
| SwapCalldataValidator Amoy router allowlist population | Founder decision #4 | Engineering |
| Staking policy enforcement (emission cap) | Founder decision #1 | Engineering |
| Wallet Amoy E2E transaction test | Funded deployer | Zayin Bey |

---

## Task Ownership

| Task | Owner | Status |
|------|-------|--------|
| MatriarchalAuthorization contract + 21 tests | Claude | Done ✓ |
| SwapCalldataValidator contract + 19 tests | Claude | Done ✓ |
| MatriarchalEnforcement integration (7 tests) | Claude | Done ✓ |
| Reproducible compiler setup (seed-solc.js) | Claude | Done ✓ |
| polygonAmoy network + fork config | Claude | Done ✓ |
| CI pipeline | Claude | Done ✓ |
| Repository reconciliation (mecca.dao vs this repo) | Claude | Done ✓ — separate repos, complementary |
| Token supply reconciliation | Claude | Done ✓ — MEC 144M, MECCA 9B |
| Independent security review | Chateesha | Pending — PR #2 |
| Safe guard wiring | TBD | Blocked on Safe version + fork RPC |
| Staking policy ratification | Zayin Bey | Pending decision |

---

## Standing Rules (non-negotiable)

- MECCA = utility token (9B); MEC = governance token (144M)
- Mikumwakàn = mother, faith and purpose of the ecosystem
- Founding beta under Zayin Bey's direction with synthetic governance participants
- Permanent governance requires mandatory maternal autographs for protected decisions
- Synthetic credentials and testnet (Amoy) assets only
- No production deployment, mainnet transaction, or migration without founder authorization
- Preserve treasury `0xA143d0E8Ec9B12738fE83d682AA8DD0A8B012E0b`
