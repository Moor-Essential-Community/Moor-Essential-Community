const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("MatriarchalAuthorization", () => {
  let ma;
  let matriarch, admin, guardian1, guardian2, guardian3, executor, attacker;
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

  async function buildRotationSig(signer, newMatriarch, nonce, deadline) {
    const domain = {
      name:              DOMAIN_NAME,
      version:           DOMAIN_VERSION,
      chainId:           (await ethers.provider.getNetwork()).chainId,
      verifyingContract: await ma.getAddress(),
    };
    const types = {
      KeyRotation: [
        { name: "newMatriarch", type: "address" },
        { name: "nonce",        type: "uint256" },
        { name: "deadline",     type: "uint256" },
      ],
    };
    return signer.signTypedData(domain, types, { newMatriarch, nonce, deadline });
  }

  beforeEach(async () => {
    [matriarch, admin, guardian1, guardian2, guardian3, executor, attacker] =
      await ethers.getSigners();

    const MA = await ethers.getContractFactory("MatriarchalAuthorization");
    ma = await MA.deploy(matriarch.address, admin.address, 2);

    // Grant EXECUTOR_ROLE to executor
    const EXECUTOR_ROLE = await ma.EXECUTOR_ROLE();
    await ma.connect(admin).grantRole(EXECUTOR_ROLE, executor.address);

    // Grant GUARDIAN_ROLE to guardians (admin already has it)
    const GUARDIAN_ROLE = await ma.GUARDIAN_ROLE();
    await ma.connect(admin).grantRole(GUARDIAN_ROLE, guardian1.address);
    await ma.connect(admin).grantRole(GUARDIAN_ROLE, guardian2.address);
    await ma.connect(admin).grantRole(GUARDIAN_ROLE, guardian3.address);
  });

  // ── Deployment state ─────────────────────────────────────────────────────────

  it("sets matriarch and admin on deploy", async () => {
    expect(await ma.matriarch()).to.equal(matriarch.address);
    expect(await ma.guardianQuorum()).to.equal(2);
  });

  it("reverts deploy with zero matriarch", async () => {
    const MA = await ethers.getContractFactory("MatriarchalAuthorization");
    await expect(MA.deploy(ethers.ZeroAddress, admin.address, 2))
      .to.be.revertedWith("MA: zero matriarch");
  });

  it("reverts deploy with quorum below minimum", async () => {
    const MA = await ethers.getContractFactory("MatriarchalAuthorization");
    await expect(MA.deploy(matriarch.address, admin.address, 1))
      .to.be.revertedWith("MA: quorum below minimum");
  });

  // ── Authorization verification ────────────────────────────────────────────────

  it("verifies a valid maternal authorization signature", async () => {
    const target   = ethers.Wallet.createRandom().address;
    const data     = "0xdeadbeef";
    const nonce    = 1;
    const deadline = (await time.latest()) + 3600;
    const sig      = await buildAuthSig(matriarch, target, data, nonce, deadline);

    expect(await ma.verifyAuthorization(target, data, nonce, deadline, sig)).to.be.true;
  });

  it("rejects signature from wrong signer (replay/impersonation attack)", async () => {
    const target   = ethers.Wallet.createRandom().address;
    const data     = "0xdeadbeef";
    const nonce    = 1;
    const deadline = (await time.latest()) + 3600;
    const sig      = await buildAuthSig(attacker, target, data, nonce, deadline);

    expect(await ma.verifyAuthorization(target, data, nonce, deadline, sig)).to.be.false;
  });

  it("rejects expired signature", async () => {
    const target   = ethers.Wallet.createRandom().address;
    const data     = "0xdeadbeef";
    const nonce    = 1;
    const deadline = (await time.latest()) - 1;
    const sig      = await buildAuthSig(matriarch, target, data, nonce, deadline);

    await expect(ma.verifyAuthorization(target, data, nonce, deadline, sig))
      .to.be.revertedWith("MA: signature expired");
  });

  // ── requireMatriarchalAuthorization (state-changing) ─────────────────────────

  it("executor can consume a valid authorization (nonce is marked used)", async () => {
    const target   = ethers.Wallet.createRandom().address;
    const data     = "0x1234";
    const nonce    = 42;
    const deadline = (await time.latest()) + 3600;
    const sig      = await buildAuthSig(matriarch, target, data, nonce, deadline);

    await ma.connect(executor).requireMatriarchalAuthorization(target, data, nonce, deadline, sig);
    expect(await ma.usedNonces(nonce)).to.be.true;
  });

  it("replay protection: reused nonce is rejected", async () => {
    const target   = ethers.Wallet.createRandom().address;
    const data     = "0x1234";
    const nonce    = 42;
    const deadline = (await time.latest()) + 3600;
    const sig      = await buildAuthSig(matriarch, target, data, nonce, deadline);

    await ma.connect(executor).requireMatriarchalAuthorization(target, data, nonce, deadline, sig);

    await expect(
      ma.connect(executor).requireMatriarchalAuthorization(target, data, nonce, deadline, sig)
    ).to.be.revertedWith("MA: nonce already used");
  });

  it("non-executor cannot call requireMatriarchalAuthorization", async () => {
    const target   = ethers.Wallet.createRandom().address;
    const data     = "0x1234";
    const nonce    = 1;
    const deadline = (await time.latest()) + 3600;
    const sig      = await buildAuthSig(matriarch, target, data, nonce, deadline);

    const EXECUTOR_ROLE = await ma.EXECUTOR_ROLE();
    await expect(
      ma.connect(attacker).requireMatriarchalAuthorization(target, data, nonce, deadline, sig)
    ).to.be.revertedWithCustomError(ma, "AccessControlUnauthorizedAccount")
     .withArgs(attacker.address, EXECUTOR_ROLE);
  });

  // ── Direct key rotation (signed by matriarch) ────────────────────────────────

  it("matriarch can rotate her own key", async () => {
    const newKey   = ethers.Wallet.createRandom().address;
    const nonce    = 1;
    const deadline = (await time.latest()) + 3600;
    const sig      = await buildRotationSig(matriarch, newKey, nonce, deadline);

    await ma.connect(attacker).rotateMatriarchDirect(newKey, nonce, deadline, sig);
    expect(await ma.matriarch()).to.equal(newKey);
  });

  it("wrong signer cannot rotate matriarch key directly", async () => {
    const newKey   = ethers.Wallet.createRandom().address;
    const nonce    = 1;
    const deadline = (await time.latest()) + 3600;
    const sig      = await buildRotationSig(attacker, newKey, nonce, deadline);

    await expect(
      ma.connect(attacker).rotateMatriarchDirect(newKey, nonce, deadline, sig)
    ).to.be.revertedWith("MA: not matriarch");
  });

  it("replay protection: direct rotation nonce cannot be reused", async () => {
    const newKey   = ethers.Wallet.createRandom().address;
    const nonce    = 5;
    const deadline = (await time.latest()) + 3600;
    const sig      = await buildRotationSig(matriarch, newKey, nonce, deadline);

    await ma.rotateMatriarchDirect(newKey, nonce, deadline, sig);

    // Even with a new signature from the new key, the nonce is used
    const sig2 = await buildRotationSig(matriarch, admin.address, nonce, deadline);
    await expect(
      ma.rotateMatriarchDirect(admin.address, nonce, deadline, sig2)
    ).to.be.revertedWith("MA: nonce already used");
  });

  // ── Guardian recovery path ───────────────────────────────────────────────────

  it("guardian can propose a rotation", async () => {
    await ma.connect(guardian1).proposeMatriarchRotation(guardian3.address);
    const status = await ma.getRotationStatus();
    expect(status.proposed).to.equal(guardian3.address);
    expect(status.confirmations).to.equal(1);
  });

  it("two guardians can confirm and execute rotation after timelock", async () => {
    const newKey = ethers.Wallet.createRandom().address;

    await ma.connect(guardian1).proposeMatriarchRotation(newKey);
    await ma.connect(guardian2).confirmMatriarchRotation();

    // Timelock not elapsed yet
    await expect(ma.connect(guardian1).executeMatriarchRotation())
      .to.be.revertedWith("MA: timelock not elapsed");

    // Advance 3 days
    await time.increase(3 * 24 * 3600 + 1);

    await ma.connect(guardian1).executeMatriarchRotation();
    expect(await ma.matriarch()).to.equal(newKey);
  });

  it("rotation with insufficient confirmations is rejected", async () => {
    const newKey = ethers.Wallet.createRandom().address;
    await ma.connect(guardian1).proposeMatriarchRotation(newKey);

    await time.increase(3 * 24 * 3600 + 1);

    await expect(ma.connect(guardian1).executeMatriarchRotation())
      .to.be.revertedWith("MA: insufficient confirmations");
  });

  it("guardian cannot confirm twice", async () => {
    await ma.connect(guardian1).proposeMatriarchRotation(guardian3.address);
    await expect(ma.connect(guardian1).confirmMatriarchRotation())
      .to.be.revertedWith("MA: already confirmed");
  });

  it("non-guardian cannot propose rotation (governance bypass protection)", async () => {
    const GUARDIAN_ROLE = await ma.GUARDIAN_ROLE();
    await expect(ma.connect(attacker).proposeMatriarchRotation(attacker.address))
      .to.be.revertedWithCustomError(ma, "AccessControlUnauthorizedAccount")
      .withArgs(attacker.address, GUARDIAN_ROLE);
  });

  it("allows fresh confirmations after a completed recovery", async () => {
    await ma.connect(guardian1).proposeMatriarchRotation(guardian3.address);
    await ma.connect(guardian2).confirmMatriarchRotation();
    await time.increase(3 * 24 * 3600 + 1);
    await ma.connect(guardian1).executeMatriarchRotation();
    await ma.connect(guardian1).proposeMatriarchRotation(matriarch.address);
    await ma.connect(guardian2).confirmMatriarchRotation();
    expect((await ma.getRotationStatus()).confirmations).to.equal(2);
  });

  it("does not carry confirmations into a replacement proposal", async () => {
    await ma.connect(guardian1).proposeMatriarchRotation(guardian3.address);
    await ma.connect(guardian2).confirmMatriarchRotation();
    await ma.connect(guardian1).proposeMatriarchRotation(matriarch.address);
    expect((await ma.getRotationStatus()).confirmations).to.equal(1);
    await ma.connect(guardian2).confirmMatriarchRotation();
    expect((await ma.getRotationStatus()).confirmations).to.equal(2);
    await expect(ma.connect(guardian2).confirmMatriarchRotation()).to.be.revertedWith("MA: already confirmed");
  });

  it("invalidates pending recovery when the maternal key rotates directly", async () => {
    await ma.connect(guardian1).proposeMatriarchRotation(attacker.address);
    await ma.connect(guardian2).confirmMatriarchRotation();
    const deadline = (await time.latest()) + 3600;
    const sig = await buildRotationSig(matriarch, guardian3.address, 101, deadline);
    await ma.rotateMatriarchDirect(guardian3.address, 101, deadline, sig);
    expect(await ma.pendingMatriarch()).to.equal(ethers.ZeroAddress);
    await time.increase(3 * 24 * 3600 + 1);
    await expect(ma.connect(guardian1).executeMatriarchRotation()).to.be.revertedWith("MA: no active proposal");
  });

  // ── Quorum governance bypass protection ───────────────────────────────────────

  it("admin can raise guardian quorum", async () => {
    await ma.connect(admin).setGuardianQuorum(3);
    expect(await ma.guardianQuorum()).to.equal(3);
  });

  it("admin cannot lower quorum below minimum", async () => {
    await expect(ma.connect(admin).setGuardianQuorum(1))
      .to.be.revertedWith("MA: quorum below minimum");
  });

  it("non-admin cannot change quorum (bypass protection)", async () => {
    const ADMIN_ROLE = await ma.DEFAULT_ADMIN_ROLE();
    await expect(ma.connect(attacker).setGuardianQuorum(2))
      .to.be.revertedWithCustomError(ma, "AccessControlUnauthorizedAccount")
      .withArgs(attacker.address, ADMIN_ROLE);
  });

  // ── ERC-20 / module execution signing ─────────────────────────────────────────

  it("authorizes ERC-20 transfer calldata correctly", async () => {
    // Simulate authorizing a treasury ERC-20 withdrawal call
    const iface    = new ethers.Interface(["function transfer(address to, uint256 amount)"]);
    const data     = iface.encodeFunctionData("transfer", [guardian1.address, ethers.parseEther("500")]);
    const target   = ethers.Wallet.createRandom().address;
    const nonce    = 100;
    const deadline = (await time.latest()) + 3600;
    const sig      = await buildAuthSig(matriarch, target, data, nonce, deadline);

    expect(await ma.verifyAuthorization(target, data, nonce, deadline, sig)).to.be.true;

    // Different calldata with same nonce should fail
    const otherData = iface.encodeFunctionData("transfer", [attacker.address, ethers.parseEther("9999")]);
    expect(await ma.verifyAuthorization(target, otherData, nonce, deadline, sig)).to.be.false;
  });
});
