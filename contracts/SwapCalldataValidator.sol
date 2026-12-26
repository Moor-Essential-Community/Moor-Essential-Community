// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "@openzeppelin/contracts/access/AccessControl.sol";

/**
 * @title SwapCalldataValidator
 * @notice Fail-closed validation of ERC-20 swap calldata against the ratified
 *         non-USD currency policy.
 *
 * Policy (as ratified):
 *   - Settlement currency must be MECCA (the ecosystem utility token).
 *   - Intermediate assets must be on the approved list (e.g., WMATIC/POL, WETH).
 *   - Permitted routers are explicitly allowlisted (Uniswap V3, QuickSwap on Amoy).
 *   - Recipient must be the caller or an explicitly approved recipient — never an
 *     arbitrary address supplied in calldata.
 *   - USD-denominated stablecoins (USDC, USDT, DAI) are NOT permitted as
 *     settlement currency per the non-USD currency policy.
 *
 * Fail-closed design: any parameter not explicitly whitelisted REVERTS.
 * Admin (DAO Timelock) can add/remove routers and intermediate assets.
 */
contract SwapCalldataValidator is AccessControl {

    bytes32 public constant POLICY_ADMIN_ROLE = keccak256("POLICY_ADMIN_ROLE");

    // ── Policy state ──────────────────────────────────────────────────────────

    // The only permitted settlement token (output of a swap)
    address public settlementToken; // MECCA

    // Tokens allowed as intermediate steps (never as settlement)
    mapping(address => bool) public allowedIntermediates;
    address[] private _intermediateList;

    // Routers allowed to receive swap calldata
    mapping(address => bool) public allowedRouters;
    address[] private _routerList;

    // USD-denominated stablecoins explicitly blocked as settlement (belt-and-suspenders)
    mapping(address => bool) public blockedSettlementTokens;

    // ── Events ────────────────────────────────────────────────────────────────

    event RouterAdded(address indexed router);
    event RouterRemoved(address indexed router);
    event IntermediateAdded(address indexed token);
    event IntermediateRemoved(address indexed token);
    event SettlementTokenUpdated(address indexed previous, address indexed next);
    event StablecoinBlocked(address indexed token);
    event SwapValidated(address indexed router, address indexed recipient, uint256 amountOut);

    // ── Constructor ───────────────────────────────────────────────────────────

    /**
     * @param _settlementToken  Address of MECCA (the ratified settlement token).
     * @param _admin            DAO Timelock address.
     */
    constructor(address _settlementToken, address _admin) {
        require(_settlementToken != address(0), "SCV: zero settlement token");
        require(_admin            != address(0), "SCV: zero admin");
        settlementToken = _settlementToken;
        _grantRole(DEFAULT_ADMIN_ROLE, _admin);
        _grantRole(POLICY_ADMIN_ROLE,  _admin);
    }

    // ── Validation ────────────────────────────────────────────────────────────

    /**
     * @notice Validates a proposed swap operation.
     *
     * Checks (all must pass — fail-closed):
     *   1. router is on the allowlist
     *   2. tokenOut is the settlement token (MECCA)
     *   3. tokenOut is not a blocked stablecoin
     *   4. every intermediate token (if any) is on the allowlist
     *   5. recipient is the expected caller (no calldata recipient hijacking)
     *   6. amountOutMinimum > 0 (prevents dust / zero-value swaps)
     *
     * @param router            Contract that will execute the swap.
     * @param tokenOut          Token the swap produces (must be MECCA).
     * @param intermediates     Intermediate tokens used in the route (may be empty).
     * @param recipient         Address that receives tokenOut.
     * @param expectedRecipient The address that should receive tokenOut (usually msg.sender).
     * @param amountOutMinimum  Slippage floor (must be > 0).
     */
    function validate(
        address   router,
        address   tokenOut,
        address[] calldata intermediates,
        address   recipient,
        address   expectedRecipient,
        uint256   amountOutMinimum
    ) external view {
        require(allowedRouters[router],                    "SCV: router not allowed");
        require(tokenOut == settlementToken,               "SCV: tokenOut must be settlement token");
        require(!blockedSettlementTokens[tokenOut],        "SCV: tokenOut is a blocked stablecoin");
        require(recipient == expectedRecipient,            "SCV: recipient mismatch");
        require(amountOutMinimum > 0,                      "SCV: zero minimum output");

        for (uint256 i = 0; i < intermediates.length; i++) {
            require(allowedIntermediates[intermediates[i]], "SCV: intermediate token not allowed");
        }
    }

    /**
     * @notice Stateful version: validates then emits a SwapValidated event for
     *         off-chain audit trails.  Call from MatriarchalAuthorization executors.
     */
    function validateAndRecord(
        address   router,
        address   tokenOut,
        address[] calldata intermediates,
        address   recipient,
        address   expectedRecipient,
        uint256   amountOutMinimum,
        uint256   amountOut
    ) external {
        // validate() reverts on any policy violation
        this.validate(router, tokenOut, intermediates, recipient, expectedRecipient, amountOutMinimum);
        emit SwapValidated(router, recipient, amountOut);
    }

    // ── Policy management (admin only) ────────────────────────────────────────

    function addRouter(address router) external onlyRole(POLICY_ADMIN_ROLE) {
        require(router != address(0), "SCV: zero router");
        require(!allowedRouters[router], "SCV: already added");
        allowedRouters[router] = true;
        _routerList.push(router);
        emit RouterAdded(router);
    }

    function removeRouter(address router) external onlyRole(POLICY_ADMIN_ROLE) {
        require(allowedRouters[router], "SCV: not in list");
        allowedRouters[router] = false;
        emit RouterRemoved(router);
    }

    function addIntermediate(address token) external onlyRole(POLICY_ADMIN_ROLE) {
        require(token != address(0),          "SCV: zero token");
        require(token != settlementToken,     "SCV: settlement token cannot be intermediate");
        require(!allowedIntermediates[token], "SCV: already added");
        allowedIntermediates[token] = true;
        _intermediateList.push(token);
        emit IntermediateAdded(token);
    }

    function removeIntermediate(address token) external onlyRole(POLICY_ADMIN_ROLE) {
        require(allowedIntermediates[token], "SCV: not in list");
        allowedIntermediates[token] = false;
        emit IntermediateRemoved(token);
    }

    function updateSettlementToken(address token) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(token != address(0),              "SCV: zero token");
        require(!blockedSettlementTokens[token],  "SCV: token is a blocked stablecoin");
        address prev = settlementToken;
        settlementToken = token;
        emit SettlementTokenUpdated(prev, token);
    }

    function blockStablecoin(address token) external onlyRole(POLICY_ADMIN_ROLE) {
        require(token != settlementToken, "SCV: cannot block current settlement token");
        blockedSettlementTokens[token] = true;
        emit StablecoinBlocked(token);
    }

    // ── View helpers ──────────────────────────────────────────────────────────

    function allowedRouterList() external view returns (address[] memory out) {
        uint256 count;
        for (uint256 i = 0; i < _routerList.length; i++) {
            if (allowedRouters[_routerList[i]]) count++;
        }
        out = new address[](count);
        uint256 j;
        for (uint256 i = 0; i < _routerList.length; i++) {
            if (allowedRouters[_routerList[i]]) out[j++] = _routerList[i];
        }
    }

    function allowedIntermediateList() external view returns (address[] memory out) {
        uint256 count;
        for (uint256 i = 0; i < _intermediateList.length; i++) {
            if (allowedIntermediates[_intermediateList[i]]) count++;
        }
        out = new address[](count);
        uint256 j;
        for (uint256 i = 0; i < _intermediateList.length; i++) {
            if (allowedIntermediates[_intermediateList[i]]) out[j++] = _intermediateList[i];
        }
    }
}
