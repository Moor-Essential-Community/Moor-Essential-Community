// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title MatriarchalAuthorization
 * @notice Mandatory maternal autograph gate for protected MECCA.DAO decisions.
 *
 * Mikumwakàn is the mother, faith and purpose of the ecosystem.
 * Permanent governance decisions require her explicit off-chain signature,
 * validated on-chain before any protected action may execute.
 *
 * Architecture:
 *   - EIP-712 typed-data signatures prevent replay across chains/contracts.
 *   - Each (target, calldata, nonce) triple can only be authorized once.
 *   - The maternal autograph key is replaceable only by the existing key + governance.
 *   - Recovery path: a threshold of GUARDIAN_ROLE holders can rotate the key
 *     if the maternal key is lost, subject to timelock delay.
 *   - Governance bypass protection: the guardian quorum requirement cannot be
 *     lowered below MIN_GUARDIAN_QUORUM without a maternal signature.
 *
 * Integration:
 *   Other contracts call `requiresMatriarchalAuthorization(target, data, sig)`
 *   before executing protected actions, or inherit and use the modifier.
 */
contract MatriarchalAuthorization is EIP712, AccessControl, ReentrancyGuard {
    using ECDSA for bytes32;

    // ── Roles ──────────────────────────────────────────────────────────────────
    bytes32 public constant GUARDIAN_ROLE   = keccak256("GUARDIAN_ROLE");
    bytes32 public constant EXECUTOR_ROLE   = keccak256("EXECUTOR_ROLE");

    // ── EIP-712 type hashes ────────────────────────────────────────────────────
    bytes32 public constant AUTHORIZATION_TYPEHASH = keccak256(
        "Authorization(address target,bytes callData,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant KEY_ROTATION_TYPEHASH = keccak256(
        "KeyRotation(address newMatriarch,uint256 nonce,uint256 deadline)"
    );

    // ── State ──────────────────────────────────────────────────────────────────
    address public matriarch;
    uint256 public nonce;

    uint8  public constant MIN_GUARDIAN_QUORUM = 2;
    uint8  public guardianQuorum;

    // Recovery: guardian votes for key rotation (initiated by guardians when key lost)
    struct RotationProposal {
        address proposed;
        uint8   confirmations;
        uint256 initiatedAt;
        mapping(address => uint256) confirmedProposal;
    }

    uint256 public constant ROTATION_DELAY = 3 days;
    RotationProposal private _rotation;
    uint256 private _rotationId;
    address public pendingMatriarch;

    // Replay protection: each nonce is consumed on use
    mapping(uint256 => bool) public usedNonces;

    // ── Events ─────────────────────────────────────────────────────────────────
    event AuthorizationVerified(address indexed target, uint256 nonce, address indexed executor);
    event MatriarchRotated(address indexed previous, address indexed next);
    event RotationProposed(address indexed proposed, address indexed guardian, uint256 timelockEnd);
    event RotationConfirmed(address indexed guardian, uint256 confirmations);
    event RotationExecuted(address indexed previous, address indexed next);
    event GuardianQuorumUpdated(uint8 previous, uint8 next);

    // ── Constructor ────────────────────────────────────────────────────────────
    /**
     * @param _matriarch    Address holding the maternal signing key.
     * @param _admin        Initial DEFAULT_ADMIN (governance timelock after handoff).
     * @param _quorum       Guardian quorum for emergency key rotation.
     */
    constructor(address _matriarch, address _admin, uint8 _quorum)
        EIP712("MatriarchalAuthorization", "1")
    {
        require(_matriarch != address(0), "MA: zero matriarch");
        require(_admin     != address(0), "MA: zero admin");
        require(_quorum >= MIN_GUARDIAN_QUORUM, "MA: quorum below minimum");

        matriarch     = _matriarch;
        guardianQuorum = _quorum;

        _grantRole(DEFAULT_ADMIN_ROLE, _admin);
        _grantRole(GUARDIAN_ROLE,      _admin); // admin is first guardian
    }

    // ── Core: verify maternal signature ───────────────────────────────────────

    /**
     * @notice Verify a maternal autograph for a protected action.
     * @param target   Contract to call.
     * @param data     Calldata of the protected action.
     * @param _nonce   Unique nonce (must not have been used).
     * @param deadline Unix timestamp after which the sig is invalid.
     * @param sig      EIP-712 ECDSA signature by the matriarch.
     */
    function verifyAuthorization(
        address target,
        bytes calldata data,
        uint256 _nonce,
        uint256 deadline,
        bytes calldata sig
    ) public view returns (bool) {
        require(block.timestamp <= deadline, "MA: signature expired");
        require(!usedNonces[_nonce],         "MA: nonce already used");

        bytes32 structHash = keccak256(abi.encode(
            AUTHORIZATION_TYPEHASH,
            target,
            keccak256(data),
            _nonce,
            deadline
        ));
        bytes32 digest = _hashTypedDataV4(structHash);
        address signer = ECDSA.recover(digest, sig);
        return signer == matriarch;
    }

    /**
     * @notice Consume a maternal authorization. Reverts if invalid.
     * @dev    Call this before executing any protected action.
     */
    function requireMatriarchalAuthorization(
        address target,
        bytes calldata data,
        uint256 _nonce,
        uint256 deadline,
        bytes calldata sig
    ) external nonReentrant onlyRole(EXECUTOR_ROLE) {
        require(verifyAuthorization(target, data, _nonce, deadline, sig), "MA: invalid signature");
        usedNonces[_nonce] = true;
        emit AuthorizationVerified(target, _nonce, msg.sender);
    }

    // ── Key rotation: direct (matriarch signs) ────────────────────────────────

    /**
     * @notice Replace the matriarch key. Must be signed by the current matriarch.
     */
    function rotateMatriarchDirect(
        address newMatriarch,
        uint256 _nonce,
        uint256 deadline,
        bytes calldata sig
    ) external nonReentrant {
        require(newMatriarch != address(0), "MA: zero address");
        require(block.timestamp <= deadline, "MA: signature expired");
        require(!usedNonces[_nonce],         "MA: nonce already used");

        bytes32 structHash = keccak256(abi.encode(
            KEY_ROTATION_TYPEHASH,
            newMatriarch,
            _nonce,
            deadline
        ));
        bytes32 digest = _hashTypedDataV4(structHash);
        require(ECDSA.recover(digest, sig) == matriarch, "MA: not matriarch");

        usedNonces[_nonce] = true;
        address previous = matriarch;
        matriarch = newMatriarch;
        // A recovery proposed under the previous key must never survive direct rotation.
        _clearRotation();
        emit MatriarchRotated(previous, newMatriarch);
    }

    // ── Key rotation: recovery path (guardian quorum, timelocked) ─────────────

    /**
     * @notice A guardian proposes a new matriarch address (emergency recovery).
     */
    function proposeMatriarchRotation(address proposed) external onlyRole(GUARDIAN_ROLE) {
        require(proposed != address(0), "MA: zero address");

        // Every proposal has a fresh confirmation namespace, including replacements.
        ++_rotationId;
        delete _rotation.confirmations;
        _rotation.proposed    = proposed;
        _rotation.initiatedAt = block.timestamp;

        _rotation.confirmedProposal[msg.sender] = _rotationId;
        _rotation.confirmations = 1;

        pendingMatriarch = proposed;

        emit RotationProposed(proposed, msg.sender, block.timestamp + ROTATION_DELAY);
    }

    /**
     * @notice Additional guardians confirm the rotation proposal.
     */
    function confirmMatriarchRotation() external onlyRole(GUARDIAN_ROLE) {
        require(_rotation.proposed != address(0), "MA: no active proposal");
        require(_rotation.confirmedProposal[msg.sender] != _rotationId,  "MA: already confirmed");

        _rotation.confirmedProposal[msg.sender] = _rotationId;
        _rotation.confirmations++;

        emit RotationConfirmed(msg.sender, _rotation.confirmations);
    }

    /**
     * @notice Execute the guardian rotation after timelock and quorum are met.
     */
    function executeMatriarchRotation() external nonReentrant onlyRole(GUARDIAN_ROLE) {
        require(_rotation.proposed != address(0),                            "MA: no active proposal");
        require(_rotation.confirmations >= guardianQuorum,                   "MA: insufficient confirmations");
        require(block.timestamp >= _rotation.initiatedAt + ROTATION_DELAY,  "MA: timelock not elapsed");

        address previous = matriarch;
        matriarch = _rotation.proposed;

        _clearRotation();

        emit RotationExecuted(previous, matriarch);
    }

    function _clearRotation() private {
        delete _rotation.proposed;
        delete _rotation.confirmations;
        delete _rotation.initiatedAt;
        pendingMatriarch = address(0);
    }

    // ── Guardian quorum management ─────────────────────────────────────────────

    /**
     * @notice Update guardian quorum. Cannot go below MIN_GUARDIAN_QUORUM.
     *         Requires DEFAULT_ADMIN_ROLE (governance timelock).
     */
    function setGuardianQuorum(uint8 newQuorum) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(newQuorum >= MIN_GUARDIAN_QUORUM, "MA: quorum below minimum");
        uint8 previous = guardianQuorum;
        guardianQuorum = newQuorum;
        emit GuardianQuorumUpdated(previous, newQuorum);
    }

    // ── Utilities ──────────────────────────────────────────────────────────────

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function getRotationStatus() external view returns (
        address proposed,
        uint8 confirmations,
        uint256 initiatedAt,
        uint256 timelockEnd
    ) {
        proposed      = _rotation.proposed;
        confirmations = _rotation.confirmations;
        initiatedAt   = _rotation.initiatedAt;
        timelockEnd   = _rotation.initiatedAt > 0 ? _rotation.initiatedAt + ROTATION_DELAY : 0;
    }
}
