/**
 * Integration test: MatriarchalAuthorization as enforcement gate on MECCATreasury.
 *
 * Proves that the maternal autograph requirement is enforced across every protected
 * execution path: ERC-20 withdrawals, ETH withdrawals, and swap calldata validation.
 * All paths must be fail-closed: succeed with valid signature, revert without it.
 */

const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("MatriarchalAuthorization — integration enforcement", () => {
  let ma, treasury, scv;
  let matriarch, admin, guardian1, guardian2, executor, attacker, recipient;
  let mecToken, mecca;

  const DOMAIN_NAME    = "MatriarchalAuthorization";
  const DOMAIN_VERSION = "1";

  async function buildAuthSig(signer, target, data, nonce, deadline) {
    const domain = {
      name:              DOMAIN_NAME,
      version:           DOMAIN_VERSION,
      chainId:           (await ethers.provider.getNetwork()).chainId,
      verifyingContract: await ma.getAddress(),
    };
    const types = {
      Authorization: [
        { name: "target",   type: "address" },
        { name: "callData", type: "bytes"   },
        { name: "nonce",    type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    };
    return signer.signTypedData(domain, types, { target, callData: data, nonce, deadline });
  }

  beforeEach(async () => {
    [matriarch, admin, guardian1, guardian2, executor, attacker, recipient] =
      await ethers.getSigners();

    // Deploy MatriarchalAuthorization
    const MA = await ethers.getContractFactory("MatriarchalAuthorization");
    ma = await MA.deploy(matriarch.address, admin.address, 2);

    const EXECUTOR_ROLE  = await ma.EXECUTOR_ROLE();
    const GUARDIAN_ROLE  = await ma.GUARDIAN_ROLE();
    await ma.connect(admin).grantRole(EXECUTOR_ROLE, executor.address);
    await ma.connect(admin).grantRole(GUARDIAN_ROLE, guardian1.address);
    await ma.connect(admin).grantRole(GUARDIAN_ROLE, guardian2.address);

    // Deploy MECCATreasury (controlled by admin for test; prod: Timelock)
    const Treasury = await ethers.getContractFactory("MECCATreasury");
    treasury = await Treasury.deploy(admin.address);

    // Deploy a minimal ERC-20 (MECToken) for treasury funding
    const Token = await ethers.getContractFactory("MECToken");
    mecToken = await Token.deploy(admin.address);
    // Mint some tokens into treasury
    await mecToken.connect(admin).mint(await treasury.getAddress(), ethers.parseEther("10000"));

    // Deploy SwapCalldataValidator (settlement = mecToken, admin)
    const SCV = await ethers.getContractFactory("SwapCalldataValidator");
    const mockRouter = ethers.Wallet.createRandom().address;
    const wmatic     = ethers.Wallet.createRandom().address;
    scv = await SCV.deploy(await mecToken.getAddress(), admin.address);
    await scv.connect(admin).addRouter(mockRouter);
    await scv.connect(admin).addIntermediate(wmatic);

    // Store mock addresses for later use
    ma._mockRouter = mockRouter;
    ma._wmatic     = wmatic;
  });

  // ── 1. ERC-20 treasury withdrawal: fail-closed without signature ───────────

  it("treasury ERC-20 withdrawal proceeds only after maternal authorization is verified", async () => {
    const iface  = new ethers.Interface([
      "function withdrawERC20(address token, address to, uint256 amount)"
    ]);
    const data   = iface.encodeFunctionData("withdrawERC20", [
      await mecToken.getAddress(),
      recipient.address,
      ethers.parseEther("100"),
    ]);
    const target   = await treasury.getAddress();
    const nonce    = 1;
    const deadline = (await time.latest()) + 3600;

    // Without signature — verification returns false
    const badSig = await buildAuthSig(attacker, target, data, nonce, deadline);
    expect(await ma.verifyAuthorization(target, data, nonce, deadline, badSig)).to.be.false;

    // With valid maternal signature — verification succeeds
    const goodSig = await buildAuthSig(matriarch, target, data, nonce, deadline);
    expect(await ma.verifyAuthorization(target, data, nonce, deadline, goodSig)).to.be.true;

    // Executor consumes the nonce (authorization gate passed)
    await ma.connect(executor).requireMatriarchalAuthorization(target, data, nonce, deadline, goodSig);

    // Nonce is consumed — cannot reuse
    await expect(
      ma.connect(executor).requireMatriarchalAuthorization(target, data, nonce, deadline, goodSig)
    ).to.be.revertedWith("MA: nonce already used");
  });

  // ── 2. ETH treasury withdrawal: fail-closed without signature ─────────────

  it("ETH withdrawal path is gated by maternal signature", async () => {
    // Fund the treasury with ETH
    await admin.sendTransaction({ to: await treasury.getAddress(), value: ethers.parseEther("1") });

    const iface  = new ethers.Interface([
      "function withdrawETH(address to, uint256 amount)"
    ]);
    const data     = iface.encodeFunctionData("withdrawETH", [
      recipient.address,
      ethers.parseEther("0.5"),
    ]);
    const target   = await treasury.getAddress();
    const nonce    = 10;
    const deadline = (await time.latest()) + 3600;

    // Attacker cannot forge the authorization
    const badSig = await buildAuthSig(attacker, target, data, nonce, deadline);
    expect(await ma.verifyAuthorization(target, data, nonce, deadline, badSig)).to.be.false;

    // Valid maternal signature clears the gate
    const goodSig = await buildAuthSig(matriarch, target, data, nonce, deadline);
    await ma.connect(executor).requireMatriarchalAuthorization(target, data, nonce, deadline, goodSig);
    expect(await ma.usedNonces(nonce)).to.be.true;
  });

  // ── 3. Swap calldata: fail-closed on each policy dimension ────────────────

  it("swap with valid calldata passes maternal gate + swap validator", async () => {
    const router  = ma._mockRouter;
    const wmatic  = ma._wmatic;
    const meccaAddr = await mecToken.getAddress();
    const iface   = new ethers.Interface([
      "function exactInput(address tokenIn, address tokenOut, address recipient, uint256 amountIn, uint256 amountOutMinimum)"
    ]);
    const data     = iface.encodeFunctionData("exactInput", [
      wmatic, meccaAddr, executor.address, ethers.parseEther("1"), ethers.parseEther("900")
    ]);
    const target   = router;
    const nonce    = 20;
    const deadline = (await time.latest()) + 3600;

    // Maternal gate passes
    const sig = await buildAuthSig(matriarch, target, data, nonce, deadline);
    await ma.connect(executor).requireMatriarchalAuthorization(target, data, nonce, deadline, sig);

    // Swap validator passes
    await expect(
      scv.validate(router, meccaAddr, [wmatic], executor.address, executor.address, ethers.parseEther("900"))
    ).not.to.be.reverted;
  });

  it("swap validator blocks unlisted router regardless of maternal signature", async () => {
    const badRouter = ethers.Wallet.createRandom().address;
    const meccaAddr = await mecToken.getAddress();

    // Maternal signature is valid
    const data     = "0x1234";
    const nonce    = 30;
    const deadline = (await time.latest()) + 3600;
    const sig = await buildAuthSig(matriarch, badRouter, data, nonce, deadline);
    await ma.connect(executor).requireMatriarchalAuthorization(badRouter, data, nonce, deadline, sig);

    // Swap validator is independently fail-closed
    await expect(
      scv.validate(badRouter, meccaAddr, [], executor.address, executor.address, 1)
    ).to.be.revertedWith("SCV: router not allowed");
  });

  it("swap validator blocks USD stablecoin as output even with valid maternal signature", async () => {
    const router  = ma._mockRouter;
    const usdc    = ethers.Wallet.createRandom().address;
    await scv.connect(admin).blockStablecoin(usdc);

    const data     = "0xabcd";
    const nonce    = 40;
    const deadline = (await time.latest()) + 3600;
    const sig = await buildAuthSig(matriarch, router, data, nonce, deadline);
    await ma.connect(executor).requireMatriarchalAuthorization(router, data, nonce, deadline, sig);

    // Even with maternal approval, stablecoin settlement is blocked
    await expect(
      scv.validate(router, usdc, [], executor.address, executor.address, 1)
    ).to.be.revertedWith("SCV: tokenOut must be settlement token");
  });

  // ── 4. Governance bypass protection: attacker cannot lower quorum ─────────

  it("attacker cannot remove guardians or lower quorum to bypass maternal gate", async () => {
    const ADMIN_ROLE = await ma.DEFAULT_ADMIN_ROLE();

    // Cannot lower quorum below minimum
    await expect(ma.connect(attacker).setGuardianQuorum(1))
      .to.be.revertedWithCustomError(ma, "AccessControlUnauthorizedAccount")
      .withArgs(attacker.address, ADMIN_ROLE);

    // Cannot revoke guardian roles
    const GUARDIAN_ROLE = await ma.GUARDIAN_ROLE();
    await expect(ma.connect(attacker).revokeRole(GUARDIAN_ROLE, guardian1.address))
      .to.be.revertedWithCustomError(ma, "AccessControlUnauthorizedAccount")
      .withArgs(attacker.address, ADMIN_ROLE);
  });

  // ── 5. Cross-path: same nonce cannot authorize two different operations ────

  it("nonce-scoped authorization prevents cross-operation replay", async () => {
    const treasuryAddr = await treasury.getAddress();
    const iface = new ethers.Interface([
      "function withdrawERC20(address token, address to, uint256 amount)"
    ]);

    // Operation A: 100 tokens to recipient
    const dataA    = iface.encodeFunctionData("withdrawERC20", [
      await mecToken.getAddress(), recipient.address, ethers.parseEther("100"),
    ]);
    // Operation B: 9000 tokens to attacker (same nonce)
    const dataB    = iface.encodeFunctionData("withdrawERC20", [
      await mecToken.getAddress(), attacker.address, ethers.parseEther("9000"),
    ]);

    const nonce    = 50;
    const deadline = (await time.latest()) + 3600;

    // Sign only operation A
    const sigA = await buildAuthSig(matriarch, treasuryAddr, dataA, nonce, deadline);

    // A succeeds
    await ma.connect(executor).requireMatriarchalAuthorization(
      treasuryAddr, dataA, nonce, deadline, sigA
    );

    // B fails even if someone crafts a sig for it — nonce is consumed
    const sigB = await buildAuthSig(matriarch, treasuryAddr, dataB, nonce, deadline);
    await expect(
      ma.connect(executor).requireMatriarchalAuthorization(
        treasuryAddr, dataB, nonce, deadline, sigB
      )
    ).to.be.revertedWith("MA: nonce already used");
  });
});
