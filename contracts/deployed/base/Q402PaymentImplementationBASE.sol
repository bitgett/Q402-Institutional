// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title Q402PaymentImplementationBASE
 * @notice EIP-7702 Delegated Gasless Payment Implementation -- Base Mainnet
 * @dev Implements the Q402 protocol: sign-to-pay gasless ERC-20 transfers.
 *      Extends the canonical payment impl (byte-identical to BNB except NAME)
 *      with ERC-1271 isValidSignature so that Base USDC (FiatTokenV2_2)
 *      EIP-3009 settlement succeeds for EIP-7702-delegated EOAs.
 *
 *  Under EIP-7702 delegation, FiatTokenV2_2.transferWithAuthorization
 *  checks eth_getCode(from) and -- when non-zero -- calls
 *  isValidSignature(digest, sig) on the "contract" (actually the EOA
 *  running this implementation). Without ERC-1271 the call reverts /
 *  returns the wrong selector and the transfer is rejected.
 *
 *  Architecture (EIP-7702 flow):
 *  +----------+  sign EIP-712   +-----------------------------+
 *  |  User    | --------------> |  Q402PaymentImplementation  |
 *  |  (EOA)   |                 |  (deployed implementation)  |
 *  +----------+                 +-----------------------------+
 *       |                                    |
 *       |  EIP-7702 delegation               | verifies sig
 *       v                                    | transfers token
 *  +----------+  Type-0x04 tx   +------------v----------------+
 *  |Facilitator| ------------> |   User EOA (delegated code) |
 *  |(gas sponsor)|              |   IERC20.transfer(...)      |
 *  +----------+                 +-----------------------------+
 *
 *  EIP-712 domain name : "Q402 Base"
 *  Witness type        : TransferAuthorization
 *  Chain ID            : 8453 (Base Mainnet)
 *  Gas token           : ETH
 *
 *  Storage layout (slot 0 = usedNonces, identical to deployed payment impl
 *  0x2fb2B2D110b6c5664e701666B3741240242bf350 -- safe to re-delegate).
 */
contract Q402PaymentImplementationBASE {

    // --- EIP-712 Type Hashes -----------------------------------------------

    bytes32 public constant DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );

    bytes32 public constant TRANSFER_AUTHORIZATION_TYPEHASH = keccak256(
        "TransferAuthorization("
            "address owner,"
            "address facilitator,"
            "address token,"
            "address recipient,"
            "uint256 amount,"
            "uint256 nonce,"
            "uint256 deadline"
        ")"
    );

    string public constant NAME    = "Q402 Base";
    string public constant VERSION = "1";

    // --- State (stored in user EOA storage under EIP-7702 delegation) ------

    /// @notice Tracks used nonces per owner -- prevents replay attacks on the Q402 transfer path
    mapping(address => mapping(uint256 => bool)) public usedNonces;

    // --- Events ------------------------------------------------------------

    event TransferExecuted(
        address indexed owner,
        address indexed facilitator,
        address indexed token,
        address          recipient,
        uint256          amount,
        uint256          nonce
    );

    // --- Errors ------------------------------------------------------------

    error SignatureExpired();
    error InvalidSignature();
    error NonceAlreadyUsed();
    error TransferFailed();
    error InvalidSignatureLength();
    error OwnerMismatch();
    error InvalidOwner();
    error UnauthorizedFacilitator();

    // --- Core Function -----------------------------------------------------

    /**
     * @notice Execute a gasless ERC-20 transfer via EIP-7702 delegation.
     *
     * @dev Called by the Facilitator (who pays ETH gas) after setting the
     *      EIP-7702 delegation on the user's EOA.
     *      Under EIP-7702: `address(this)` == user's EOA, so IERC20.transfer()
     *      sends tokens directly from the user's balance without allowance.
     *
     * @param owner            Token owner -- the user whose EOA is delegated.
     * @param facilitator      Gas sponsor address (the caller).
     * @param token            ERC-20 token contract address.
     * @param recipient        Address that receives the tokens.
     * @param amount           Token amount in smallest units (e.g. 50000 for 0.05 USDC).
     * @param nonce            Unique per-owner nonce for replay protection.
     * @param deadline         Unix timestamp after which the signature is invalid.
     * @param witnessSignature EIP-712 signature produced by the user's wallet.
     */
    function transferWithAuthorization(
        address owner,
        address facilitator,
        address token,
        address recipient,
        uint256 amount,
        uint256 nonce,
        uint256 deadline,
        bytes calldata witnessSignature
    ) external {
        // 0. Facilitator check -- only the designated facilitator may execute
        if (msg.sender != facilitator) revert UnauthorizedFacilitator();

        // 0b. Owner binding -- under EIP-7702, address(this) must equal the signing owner
        if (owner == address(0)) revert InvalidOwner();
        if (owner != address(this)) revert OwnerMismatch();

        // 1. Time check
        if (block.timestamp > deadline) revert SignatureExpired();

        // 2. Replay protection
        if (usedNonces[owner][nonce]) revert NonceAlreadyUsed();

        // 3. Build EIP-712 digest
        bytes32 structHash = keccak256(abi.encode(
            TRANSFER_AUTHORIZATION_TYPEHASH,
            owner,
            facilitator,
            token,
            recipient,
            amount,
            nonce,
            deadline
        ));

        bytes32 digest = keccak256(abi.encodePacked(
            "\x19\x01",
            _domainSeparator(),
            structHash
        ));

        // 4. Recover signer and verify
        address recovered = _recoverSigner(digest, witnessSignature);
        if (recovered != owner) revert InvalidSignature();

        // 5. Mark nonce used
        usedNonces[owner][nonce] = true;

        // 6. Execute transfer
        //    In EIP-7702 context: address(this) == owner's EOA.
        //    msg.sender to USDC will be the user's EOA -> direct balance debit.
        bool success = IERC20(token).transfer(recipient, amount);
        if (!success) revert TransferFailed();

        emit TransferExecuted(owner, facilitator, token, recipient, amount, nonce);
    }

    /**
     * @notice Permit2-mode: gasless transfer using pre-approved allowance.
     * @dev Fallback for contexts without EIP-7702 support.
     *      User calls approve(thisContract, amount) once off-chain,
     *      then Facilitator calls this to execute the transfer.
     *      Domain verifyingContract = address(this) (the implementation contract).
     */
    function transferFromWithAuthorization(
        address owner,
        address facilitator,
        address token,
        address recipient,
        uint256 amount,
        uint256 nonce,
        uint256 deadline,
        bytes calldata witnessSignature
    ) external {
        // 0. Facilitator check -- only the designated facilitator may execute
        if (msg.sender != facilitator) revert UnauthorizedFacilitator();

        if (block.timestamp > deadline) revert SignatureExpired();
        if (usedNonces[owner][nonce]) revert NonceAlreadyUsed();

        bytes32 structHash = keccak256(abi.encode(
            TRANSFER_AUTHORIZATION_TYPEHASH,
            owner,
            facilitator,
            token,
            recipient,
            amount,
            nonce,
            deadline
        ));

        bytes32 digest = keccak256(abi.encodePacked(
            "\x19\x01",
            _domainSeparator(),
            structHash
        ));

        address recovered = _recoverSigner(digest, witnessSignature);
        if (recovered != owner) revert InvalidSignature();

        usedNonces[owner][nonce] = true;

        bool success = IERC20(token).transferFrom(owner, recipient, amount);
        if (!success) revert TransferFailed();

        emit TransferExecuted(owner, facilitator, token, recipient, amount, nonce);
    }

    // --- ERC-1271 ----------------------------------------------------------

    /**
     * @notice ERC-1271 signature validation.
     *
     * @dev Enables Base USDC (FiatTokenV2_2) EIP-3009 settlement for
     *      EIP-7702-delegated EOAs. When an EOA delegates to this impl,
     *      USDC detects a non-empty code at the from address and calls
     *      isValidSignature(digest, sig) instead of using ecrecover directly.
     *
     *      Under EIP-7702, address(this) == the user EOA, so recovering
     *      the signer from the USDC EIP-3009 digest and comparing to
     *      address(this) is equivalent to verifying the EOA's own signature.
     *
     *      This function NEVER reverts on any input: invalid or malformed
     *      signatures return 0xffffffff rather than throwing.
     *
     * @param hash      Pre-computed EIP-712 digest (supplied by the caller,
     *                  e.g. USDC's transferWithAuthorization digest).
     * @param signature Raw 65-byte ECDSA signature (r || s || v).
     * @return          0x1626ba7e if the recovered signer equals address(this),
     *                  0xffffffff otherwise (including all malformed-input cases).
     */
    function isValidSignature(bytes32 hash, bytes calldata signature)
        external
        view
        returns (bytes4)
    {
        (bool ok, address signer) = _tryRecoverSigner(hash, signature);
        if (ok && signer == address(this)) return 0x1626ba7e;
        return 0xffffffff;
    }

    // --- View Helpers -------------------------------------------------------

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparator();
    }

    function hashTransferAuthorization(
        address owner,
        address facilitator,
        address token,
        address recipient,
        uint256 amount,
        uint256 nonce,
        uint256 deadline
    ) external view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(
            TRANSFER_AUTHORIZATION_TYPEHASH,
            owner,
            facilitator,
            token,
            recipient,
            amount,
            nonce,
            deadline
        ));
        return keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
    }

    // --- Internal ----------------------------------------------------------

    function _domainSeparator() internal view returns (bytes32) {
        return keccak256(abi.encode(
            DOMAIN_TYPEHASH,
            keccak256(bytes(NAME)),
            keccak256(bytes(VERSION)),
            block.chainid,
            address(this)
        ));
    }

    /**
     * @dev Strict signer recovery used for Q402 transfer authorization.
     *      Reverts on any invalid input (length, v range, high-s, zero address).
     *      DO NOT use this for ERC-1271: callers expect a return value, not a revert.
     */
    function _recoverSigner(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) revert InvalidSignatureLength();

        bytes32 r;
        bytes32 s;
        uint8   v;
        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        if (v < 27) v += 27;
        if (v != 27 && v != 28) revert InvalidSignature();

        // Reject high-s signatures to prevent ECDSA malleability
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0)
            revert InvalidSignature();

        address signer = ecrecover(digest, v, r, s);
        if (signer == address(0)) revert InvalidSignature();
        return signer;
    }

    /**
     * @dev Non-reverting signer recovery for ERC-1271 use only.
     *      Returns (false, address(0)) for any invalid input instead of reverting.
     *      Covers: wrong length, invalid v, high-s malleability, ecrecover zero result.
     *      ecrecover itself does not revert; it returns address(0) on failure.
     */
    function _tryRecoverSigner(bytes32 digest, bytes calldata sig)
        internal
        pure
        returns (bool ok, address signer)
    {
        if (sig.length != 65) return (false, address(0));

        bytes32 r;
        bytes32 s;
        uint8   v;
        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        if (v < 27) v += 27;
        if (v != 27 && v != 28) return (false, address(0));

        // Reject high-s (same secp256k1 half-order bound as _recoverSigner)
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0)
            return (false, address(0));

        signer = ecrecover(digest, v, r, s);
        if (signer == address(0)) return (false, address(0));

        return (true, signer);
    }
}

// --- Minimal ERC-20 Interface -----------------------------------------------

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function decimals() external view returns (uint8);
}
