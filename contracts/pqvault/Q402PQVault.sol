// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

/**
 * @title Q402PQVault
 * @notice Treasury vault that moves funds only with TWO independent signatures
 *         over the same operation:
 *
 *           1. ECDSA (secp256k1) from `ecdsaSigner`, as every Ethereum wallet uses today
 *           2. A hash-based one-time signature (WOTS, w = 16) whose public key is a leaf
 *              of the Merkle tree committed in `pqRoot`
 *
 *         The WOTS layer relies only on keccak256 preimage resistance, which is
 *         believed to hold against quantum computers. If ECDSA is ever broken, an
 *         attacker who recovers the ECDSA key still cannot move funds without the
 *         hash-based key, and vice versa.
 *
 *         One-time keys are consumed in increasing order: an operation may use any
 *         leaf at or above `nextLeaf`, and every lower leaf is then dead for good.
 *         If a signature was exposed but never landed (failed or withheld
 *         submission), the signer simply moves on to a higher leaf; it never signs
 *         a second message with the same leaf. The top ROTATION_RESERVE leaves of
 *         each tree can only be used by `rotateRoot`, so moving to a fresh tree
 *         stays possible even if a rotation attempt is exposed and fails.
 *
 *         No owner, no admin, no upgrade path, no pause: the two signatures are the
 *         only authority. Anyone may submit a correctly signed operation and pay
 *         the gas (the Q402 relayer does this).
 *
 * WOTS parameters: n = 32 bytes, w = 16, len1 = 64, len2 = 3, len = 67.
 * Tweakable hash, domain separated by pkSeed (a fresh random value per vault),
 * tree epoch, leaf, chain and step. Off-chain, the secret chain starts must be
 * derived per vault and per chain too (see scripts/pqvault/wots.mjs):
 *   F(x)  = keccak256(0x00 || pkSeed || epoch || leaf || chain || step || x)
 *   leaf  = keccak256(0x01 || pkSeed || epoch || leaf || pk[0..66])
 *   node  = keccak256(0x02 || left || right)
 */
contract Q402PQVault {
    // ── constants ────────────────────────────────────────────────────────────
    uint256 public constant TREE_HEIGHT = 10;
    uint256 public constant LEAVES = 1 << TREE_HEIGHT; // 1024 one-time keys per tree
    uint256 public constant ROTATION_RESERVE = 16; // top leaves usable only by rotateRoot
    uint256 internal constant WOTS_LEN = 67;
    uint256 internal constant WOTS_W_MAX = 15;

    bytes32 public constant OP_WITHDRAW = keccak256("Q402PQVault.withdraw.v1");
    bytes32 public constant OP_ROTATE = keccak256("Q402PQVault.rotateRoot.v1");

    uint256 internal constant SECP256K1_HALF_N =
        0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    // ── immutable identity ───────────────────────────────────────────────────
    address public immutable ecdsaSigner;
    bytes32 public immutable pkSeed;

    // ── state ────────────────────────────────────────────────────────────────
    bytes32 public pqRoot;
    uint64 public epoch;
    uint64 public nextLeaf;
    uint256 private _lock = 1;

    // ── events / errors ──────────────────────────────────────────────────────
    event Withdrawn(address indexed token, address indexed to, uint256 amount, uint64 epoch, uint64 leaf);
    event RootRotated(uint64 indexed newEpoch, bytes32 newRoot, uint64 usedLeaf);

    error Expired();
    error BadEcdsa();
    error BadPqSignature();
    error LeafReservedForRotation();
    error LeafAlreadyUsed();
    error LeafOutOfRange();
    error ZeroValue();
    error TransferFailed();
    error Reentrancy();

    constructor(address ecdsaSigner_, bytes32 pkSeed_, bytes32 pqRoot_) {
        if (ecdsaSigner_ == address(0) || pqRoot_ == bytes32(0) || pkSeed_ == bytes32(0)) revert ZeroValue();
        ecdsaSigner = ecdsaSigner_;
        pkSeed = pkSeed_;
        pqRoot = pqRoot_;
    }

    receive() external payable {}

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    // ── operations ───────────────────────────────────────────────────────────

    /// @notice Move `amount` of `token` (address(0) = native BNB) to `to`.
    function withdraw(
        address token,
        address to,
        uint256 amount,
        uint64 leaf,
        uint256 deadline,
        bytes calldata ecdsaSig,
        bytes32[67] calldata wotsSig,
        bytes32[10] calldata authPath
    ) external nonReentrant {
        if (to == address(0) || amount == 0) revert ZeroValue();
        if (leaf < nextLeaf) revert LeafAlreadyUsed();
        if (leaf >= LEAVES - ROTATION_RESERVE) revert LeafReservedForRotation();
        bytes32 m = operationHash(OP_WITHDRAW, token, to, amount, bytes32(0), epoch, leaf, deadline);
        _authorize(m, leaf, deadline, ecdsaSig, wotsSig, authPath);

        nextLeaf = leaf + 1;
        emit Withdrawn(token, to, amount, epoch, leaf);
        _send(token, to, amount);
    }

    /// @notice Commit a fresh tree of one-time keys. Usable with any unused leaf, including the reserved ones.
    function rotateRoot(
        bytes32 newRoot,
        uint64 leaf,
        uint256 deadline,
        bytes calldata ecdsaSig,
        bytes32[67] calldata wotsSig,
        bytes32[10] calldata authPath
    ) external nonReentrant {
        if (newRoot == bytes32(0)) revert ZeroValue();
        if (leaf < nextLeaf) revert LeafAlreadyUsed();
        if (leaf >= LEAVES) revert LeafOutOfRange();
        bytes32 m = operationHash(OP_ROTATE, address(0), address(0), 0, newRoot, epoch, leaf, deadline);
        _authorize(m, leaf, deadline, ecdsaSig, wotsSig, authPath);

        epoch += 1;
        nextLeaf = 0;
        pqRoot = newRoot;
        emit RootRotated(epoch, newRoot, leaf);
    }

    // ── views ────────────────────────────────────────────────────────────────

    /// @notice The 32-byte message both signatures commit to.
    function operationHash(
        bytes32 op,
        address token,
        address to,
        uint256 amount,
        bytes32 newRoot,
        uint64 epoch_,
        uint64 leaf,
        uint256 deadline
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(op, block.chainid, address(this), token, to, amount, newRoot, epoch_, leaf, deadline)
        );
    }

    /// @notice Recompute the WOTS leaf for a signature over `m` (used by tests and off-chain tooling).
    function wotsLeaf(bytes32 m, uint64 epoch_, uint64 leaf, bytes32[67] calldata wotsSig) public view returns (bytes32) {
        return _wotsLeaf(m, epoch_, leaf, wotsSig);
    }

    // ── internals ────────────────────────────────────────────────────────────

    function _authorize(
        bytes32 m,
        uint64 leaf,
        uint256 deadline,
        bytes calldata ecdsaSig,
        bytes32[67] calldata wotsSig,
        bytes32[10] calldata authPath
    ) internal view {
        if (block.timestamp > deadline) revert Expired();
        if (_recover(_ethSigned(m), ecdsaSig) != ecdsaSigner) revert BadEcdsa();

        bytes32 node = _wotsLeaf(m, epoch, leaf, wotsSig);
        uint256 idx = leaf;
        for (uint256 h = 0; h < TREE_HEIGHT; h++) {
            node = (idx & 1) == 0
                ? keccak256(abi.encodePacked(bytes1(0x02), node, authPath[h]))
                : keccak256(abi.encodePacked(bytes1(0x02), authPath[h], node));
            idx >>= 1;
        }
        if (node != pqRoot) revert BadPqSignature();
    }

    function _wotsLeaf(bytes32 m, uint64 epoch_, uint64 leaf, bytes32[67] calldata wotsSig)
        internal
        view
        returns (bytes32)
    {
        uint8[67] memory d = _digits(m);
        bytes32[67] memory pk;
        bytes32 seed = pkSeed;
        for (uint256 i = 0; i < WOTS_LEN; i++) {
            bytes32 x = wotsSig[i];
            for (uint256 s = d[i]; s < WOTS_W_MAX; s++) {
                x = keccak256(abi.encodePacked(bytes1(0x00), seed, epoch_, leaf, uint8(i), uint8(s), x));
            }
            pk[i] = x;
        }
        return keccak256(abi.encodePacked(bytes1(0x01), seed, epoch_, leaf, pk));
    }

    /// @dev 64 base-16 digits of m (most significant first) + 3 checksum digits.
    function _digits(bytes32 m) internal pure returns (uint8[67] memory d) {
        uint256 v = uint256(m);
        uint256 csum;
        for (uint256 i = 0; i < 64; i++) {
            uint8 digit = uint8((v >> (252 - 4 * i)) & 0xF);
            d[i] = digit;
            csum += WOTS_W_MAX - digit;
        }
        d[64] = uint8((csum >> 8) & 0xF);
        d[65] = uint8((csum >> 4) & 0xF);
        d[66] = uint8(csum & 0xF);
    }

    function _ethSigned(bytes32 m) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", m));
    }

    function _recover(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (uint256(s) > SECP256K1_HALF_N) return address(0);
        if (v != 27 && v != 28) return address(0);
        return ecrecover(digest, v, r, s);
    }

    function _send(address token, address to, uint256 amount) internal {
        if (token == address(0)) {
            (bool ok, ) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(0xa9059cbb, to, amount));
            if (!ok || (ret.length != 0 && !abi.decode(ret, (bool))) || token.code.length == 0) revert TransferFailed();
        }
    }
}

/**
 * @title Q402PQVaultFactory
 * @notice Deploys vaults at deterministic addresses. Permissionless: the vault's
 *         authority is entirely its own two signing keys, not the factory.
 */
contract Q402PQVaultFactory {
    event VaultCreated(address indexed vault, address indexed ecdsaSigner, bytes32 pkSeed, bytes32 pqRoot);

    function createVault(address ecdsaSigner, bytes32 pkSeed, bytes32 pqRoot, bytes32 salt)
        external
        returns (address vault)
    {
        vault = address(new Q402PQVault{salt: salt}(ecdsaSigner, pkSeed, pqRoot));
        emit VaultCreated(vault, ecdsaSigner, pkSeed, pqRoot);
    }

    function predict(address ecdsaSigner, bytes32 pkSeed, bytes32 pqRoot, bytes32 salt)
        external
        view
        returns (address)
    {
        bytes32 h = keccak256(
            abi.encodePacked(
                bytes1(0xff),
                address(this),
                salt,
                keccak256(abi.encodePacked(type(Q402PQVault).creationCode, abi.encode(ecdsaSigner, pkSeed, pqRoot)))
            )
        );
        return address(uint160(uint256(h)));
    }
}
