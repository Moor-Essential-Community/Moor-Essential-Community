const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("MECCAStaking", () => {
  let token, staking, owner, alice;

  // Ratified policy: 1% of 9B MECCA/yr = ~2.851 tok/sec (MAX_REWARD_RATE)
  const MAX_REWARD_RATE = ethers.parseEther("2.851");
  const LOCK_PERIOD     = 9 * 24 * 3600; // 9 days in seconds

  beforeEach(async () => {
    [owner, alice] = await ethers.getSigners();

    const MECCAToken = await ethers.getContractFactory("MECCAToken");
    token = await MECCAToken.deploy(owner.address);

    const MECCAStaking = await ethers.getContractFactory("MECCAStaking");
    staking = await MECCAStaking.deploy(await token.getAddress(), owner.address);

    // Fund 3M MECCA rewards (9 days × 2.851 tok/sec ≈ 2.22M needed)
    await token.mint(alice.address,  ethers.parseEther("10000"));
    await token.mint(owner.address,  ethers.parseEther("3000000"));
    await token.approve(await staking.getAddress(), ethers.parseEther("3000000"));
    await staking.fundRewards(ethers.parseEther("3000000"));
    await staking.setRewardRate(MAX_REWARD_RATE);
  });

  it("alice can stake tokens", async () => {
    await token.connect(alice).approve(await staking.getAddress(), ethers.parseEther("1000"));
    await staking.connect(alice).stake(ethers.parseEther("1000"));
    const info = await staking.stakes(alice.address);
    expect(info.amount).to.equal(ethers.parseEther("1000"));
  });

  it("reverts if below minimum stake", async () => {
    await token.connect(alice).approve(await staking.getAddress(), ethers.parseEther("1"));
    await expect(staking.connect(alice).stake(ethers.parseEther("1")))
      .to.be.revertedWith("MECCAStaking: below minimum stake");
  });

  it("alice earns rewards over time", async () => {
    await token.connect(alice).approve(await staking.getAddress(), ethers.parseEther("1000"));
    await staking.connect(alice).stake(ethers.parseEther("1000"));
    await time.increase(100);
    const earned = await staking.earned(alice.address);
    expect(earned).to.be.gt(0);
  });

  it("alice can claim rewards after lock period", async () => {
    await token.connect(alice).approve(await staking.getAddress(), ethers.parseEther("1000"));
    await staking.connect(alice).stake(ethers.parseEther("1000"));
    await time.increase(LOCK_PERIOD + 1);

    const balBefore = await token.balanceOf(alice.address);
    await staking.connect(alice).claimReward();
    const balAfter = await token.balanceOf(alice.address);
    expect(balAfter).to.be.gt(balBefore);
  });

  it("alice cannot unstake during lock period", async () => {
    await token.connect(alice).approve(await staking.getAddress(), ethers.parseEther("1000"));
    await staking.connect(alice).stake(ethers.parseEther("1000"));
    await expect(staking.connect(alice).unstake(ethers.parseEther("1000")))
      .to.be.revertedWith("MECCAStaking: lock period active");
  });

  it("alice can unstake after lock period", async () => {
    await token.connect(alice).approve(await staking.getAddress(), ethers.parseEther("1000"));
    await staking.connect(alice).stake(ethers.parseEther("1000"));
    await time.increase(LOCK_PERIOD + 1);
    await staking.connect(alice).unstake(ethers.parseEther("1000"));
    const info = await staking.stakes(alice.address);
    expect(info.amount).to.equal(0);
  });

  // ── Ratified policy enforcement ───────────────────────────────────────────

  it("MAX_REWARD_RATE constant matches ratified 1%/yr policy", async () => {
    const onChainMax = await staking.MAX_REWARD_RATE();
    // 90M MECCA / 31,557,600 sec = 2.851… tok/sec
    // Allow ±0.01 tok/sec tolerance for integer truncation
    const lower = ethers.parseEther("2.84");
    const upper = ethers.parseEther("2.86");
    expect(onChainMax).to.be.gte(lower);
    expect(onChainMax).to.be.lte(upper);
  });

  it("LOCK_PERIOD constant is 9 days", async () => {
    const onChainLock = await staking.LOCK_PERIOD();
    expect(onChainLock).to.equal(LOCK_PERIOD);
  });

  it("owner cannot set reward rate above policy cap", async () => {
    const overCap = ethers.parseEther("3"); // above 2.851
    await expect(staking.setRewardRate(overCap))
      .to.be.revertedWith("MECCAStaking: rate exceeds policy cap");
  });

  it("owner can set reward rate at exactly the cap", async () => {
    const onChainMax = await staking.MAX_REWARD_RATE();
    await expect(staking.setRewardRate(onChainMax)).not.to.be.reverted;
  });
});
