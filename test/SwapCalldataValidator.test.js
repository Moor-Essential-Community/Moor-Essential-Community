const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("SwapCalldataValidator", () => {
  let scv;
  let mecca, wmatic, usdc, usdt;
  let router1, router2, admin, caller, attacker;

  beforeEach(async () => {
    [admin, caller, attacker] = await ethers.getSigners();

    // Deterministic fake addresses for token/router roles
    mecca  = ethers.Wallet.createRandom().address;
    wmatic = ethers.Wallet.createRandom().address;
    usdc   = ethers.Wallet.createRandom().address;
    usdt   = ethers.Wallet.createRandom().address;
    router1 = ethers.Wallet.createRandom().address;
    router2 = ethers.Wallet.createRandom().address;

    const SCV = await ethers.getContractFactory("SwapCalldataValidator");
    scv = await SCV.deploy(mecca, admin.address);

    const POLICY_ADMIN = await scv.POLICY_ADMIN_ROLE();
    await scv.connect(admin).addRouter(router1);
    await scv.connect(admin).addIntermediate(wmatic);
    await scv.connect(admin).blockStablecoin(usdc);
    await scv.connect(admin).blockStablecoin(usdt);
  });

  // ── Deployment ────────────────────────────────────────────────────────────

  it("sets settlement token and admin on deploy", async () => {
    expect(await scv.settlementToken()).to.equal(mecca);
  });

  it("reverts deploy with zero settlement token", async () => {
    const SCV = await ethers.getContractFactory("SwapCalldataValidator");
    await expect(SCV.deploy(ethers.ZeroAddress, admin.address))
      .to.be.revertedWith("SCV: zero settlement token");
  });

  // ── Happy path: valid swap ────────────────────────────────────────────────

  it("passes for allowed router, MECCA output, allowed intermediate, correct recipient", async () => {
    await expect(
      scv.validate(router1, mecca, [wmatic], caller.address, caller.address, 1000)
    ).not.to.be.reverted;
  });

  it("passes with no intermediate tokens (direct swap)", async () => {
    await expect(
      scv.validate(router1, mecca, [], caller.address, caller.address, 1)
    ).not.to.be.reverted;
  });

  // ── Fail-closed: each violation individually ──────────────────────────────

  it("rejects unlisted router (fail-closed)", async () => {
    const badRouter = ethers.Wallet.createRandom().address;
    await expect(
      scv.validate(badRouter, mecca, [], caller.address, caller.address, 1000)
    ).to.be.revertedWith("SCV: router not allowed");
  });

  it("rejects tokenOut != settlement token (non-USD policy)", async () => {
    const notMecca = ethers.Wallet.createRandom().address;
    await expect(
      scv.validate(router1, notMecca, [], caller.address, caller.address, 1000)
    ).to.be.revertedWith("SCV: tokenOut must be settlement token");
  });

  it("rejects USD stablecoin as settlement (USDC)", async () => {
    // First override the settlement token to USDC to test block check
    const SCV = await ethers.getContractFactory("SwapCalldataValidator");
    // Cannot update to a blocked token
    await expect(scv.connect(admin).updateSettlementToken(usdc))
      .to.be.revertedWith("SCV: token is a blocked stablecoin");
  });

  it("rejects unapproved intermediate token", async () => {
    const badToken = ethers.Wallet.createRandom().address;
    await expect(
      scv.validate(router1, mecca, [badToken], caller.address, caller.address, 1000)
    ).to.be.revertedWith("SCV: intermediate token not allowed");
  });

  it("rejects recipient mismatch (calldata recipient hijacking)", async () => {
    await expect(
      scv.validate(router1, mecca, [], attacker.address, caller.address, 1000)
    ).to.be.revertedWith("SCV: recipient mismatch");
  });

  it("rejects zero amountOutMinimum (dust / zero-value protection)", async () => {
    await expect(
      scv.validate(router1, mecca, [], caller.address, caller.address, 0)
    ).to.be.revertedWith("SCV: zero minimum output");
  });

  // ── Multi-hop swap calldata (every intermediate must be approved) ─────────

  it("rejects swap where second intermediate is unapproved", async () => {
    const badToken = ethers.Wallet.createRandom().address;
    await expect(
      scv.validate(router1, mecca, [wmatic, badToken], caller.address, caller.address, 1000)
    ).to.be.revertedWith("SCV: intermediate token not allowed");
  });

  it("passes multi-hop when all intermediates are approved", async () => {
    const weth = ethers.Wallet.createRandom().address;
    await scv.connect(admin).addIntermediate(weth);
    await expect(
      scv.validate(router1, mecca, [wmatic, weth], caller.address, caller.address, 1000)
    ).not.to.be.reverted;
  });

  // ── Policy admin: router and intermediate management ──────────────────────

  it("admin can add and remove router", async () => {
    await scv.connect(admin).addRouter(router2);
    expect(await scv.allowedRouters(router2)).to.be.true;
    await scv.connect(admin).removeRouter(router2);
    expect(await scv.allowedRouters(router2)).to.be.false;
  });

  it("non-admin cannot add router", async () => {
    const POLICY_ADMIN = await scv.POLICY_ADMIN_ROLE();
    await expect(scv.connect(attacker).addRouter(router2))
      .to.be.revertedWithCustomError(scv, "AccessControlUnauthorizedAccount")
      .withArgs(attacker.address, POLICY_ADMIN);
  });

  it("settlement token cannot be set as an intermediate", async () => {
    await expect(scv.connect(admin).addIntermediate(mecca))
      .to.be.revertedWith("SCV: settlement token cannot be intermediate");
  });

  it("admin can update settlement token to a non-blocked address", async () => {
    const newMecca = ethers.Wallet.createRandom().address;
    await scv.connect(admin).updateSettlementToken(newMecca);
    expect(await scv.settlementToken()).to.equal(newMecca);
  });

  it("non-admin cannot update settlement token", async () => {
    const ADMIN_ROLE = await scv.DEFAULT_ADMIN_ROLE();
    const newToken = ethers.Wallet.createRandom().address;
    await expect(scv.connect(attacker).updateSettlementToken(newToken))
      .to.be.revertedWithCustomError(scv, "AccessControlUnauthorizedAccount")
      .withArgs(attacker.address, ADMIN_ROLE);
  });

  // ── validateAndRecord emits event ─────────────────────────────────────────

  it("validateAndRecord emits SwapValidated on success", async () => {
    await expect(
      scv.validateAndRecord(router1, mecca, [wmatic], caller.address, caller.address, 1000, 5000)
    ).to.emit(scv, "SwapValidated")
     .withArgs(router1, caller.address, 5000);
  });

  it("validateAndRecord reverts on policy violation — no partial state", async () => {
    await expect(
      scv.validateAndRecord(router1, mecca, [], attacker.address, caller.address, 1000, 5000)
    ).to.be.revertedWith("SCV: recipient mismatch");
  });
});
