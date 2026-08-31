// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @notice Reference implementation: lockFromAuthorization to add to Q402EscrowVault.
 *
 * THIS FILE BELONGS IN q402-avalanche/src/Q402EscrowVault.sol as an additive
 * method. It is included here for review only — the actual contract PR is in
 * the q402-avalanche repository. The superset vault (lockFrom + lockFromAuthorization)
 * is the canonical Base vault; the eventual mainnet deploy targets this version.
 *
 * Context: AC-8 Path 1a DIRECT — any standard x402 v2 client (including
 * mcp.base.org) can act as BUYER by signing a standard EIP-3009
 * transferWithAuthorization. No Q402-proprietary signing required.
 *
 * Design:
 *   - Recovers payer from the EIP-3009 authorization using the token's EIP-712 domain.
 *   - Requires recovered == buyer (client tamper-guard before transferWithAuthorization).
 *   - Calls token.transferWithAuthorization(buyer, address(this), ...) to pull
 *     funds buyer→vault in one transaction. No EIP-7702 delegation needed.
 *   - Derives escrowId from keccak256(buyer, salt) — same formula as lockFrom —
 *     so downstream release/refund/dispute/resolve semantics are identical.
 *   - buyer stored as buyer (not msg.sender), so a facilitator/relayer can submit.
 *
 * EIP-3009 TransferWithAuthorization typehash (per Circle USDC and ERC-3009):
 *   keccak256("TransferWithAuthorization(address from,address to,uint256 value,
 *   uint256 validAfter,uint256 validBefore,bytes32 nonce)")
 */

// ─── Interfaces ──────────────────────────────────────────────────────────────

interface IERC3009 {
    /**
     * @dev Execute a transfer with a signed authorization.
     * @param from    Payer's address (authorizer)
     * @param to      Payee's address
     * @param value   Amount to be transferred
     * @param validAfter   Unix time after which the authorization is valid
     * @param validBefore  Unix time before which the authorization is valid
     * @param nonce        Unique nonce (32 bytes)
     * @param v            ECDSA recovery id
     * @param r            ECDSA signature r
     * @param s            ECDSA signature s
     */
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;

    /**
     * @dev Returns the EIP-712 domain separator for this token.
     * Used to reconstruct the typehash for signature recovery.
     */
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

// ─── Snippet to add to Q402EscrowVault ───────────────────────────────────────

/**
 * @notice Add this constant alongside the existing LOCK_TYPEHASH in
 *         Q402EscrowVault. The value must match the EIP-3009 spec exactly.
 */
// bytes32 public constant TRANSFER_WITH_AUTHORIZATION_TYPEHASH =
//     keccak256(
//         "TransferWithAuthorization(address from,address to,uint256 value,"
//         "uint256 validAfter,uint256 validBefore,bytes32 nonce)"
//     );

/**
 * @notice Add this function to Q402EscrowVault alongside the existing lockFrom.
 *
 * Differences from lockFrom:
 *   - No EIP-7702 authorizationList needed (no delegate call to lockImpl).
 *   - Buyer recovered off the EIP-3009 sig; msg.sender is the relayer/facilitator.
 *   - escrowId still derived from buyer (not msg.sender) via _deriveEscrowId.
 *   - All downstream release/refund/dispute/resolve semantics unchanged.
 *
 * @param salt            Unique salt (from the escrow record, prevents replay across escrows).
 * @param buyer           Expected payer address; verified against EIP-3009 recovered signer.
 * @param seller          Escrow beneficiary.
 * @param token           ERC-20 token implementing EIP-3009 (transferWithAuthorization).
 * @param amount          Token amount in atomic units.
 * @param releaseDeadline Unix timestamp: after this, the escrow can be refunded.
 * @param arbiter         Dispute arbiter (address(0) = no dispute path).
 * @param validAfter      EIP-3009 authorization validAfter.
 * @param validBefore     EIP-3009 authorization validBefore.
 * @param nonce           EIP-3009 authorization nonce (32 bytes, must be unused).
 * @param v               ECDSA recovery id from the buyer's authorization signature.
 * @param r               ECDSA signature r.
 * @param s               ECDSA signature s.
 */
/*
function lockFromAuthorization(
    bytes32 salt,
    address buyer,
    address seller,
    address token,
    uint256 amount,
    uint256 releaseDeadline,
    address arbiter,
    uint256 validAfter,
    uint256 validBefore,
    bytes32 nonce,
    uint8 v,
    bytes32 r,
    bytes32 s
) external nonReentrant {
    // ── 1. Verify the authorization was signed by buyer ───────────────────
    // Reconstruct the EIP-712 digest using the token's own DOMAIN_SEPARATOR.
    bytes32 structHash = keccak256(
        abi.encode(
            TRANSFER_WITH_AUTHORIZATION_TYPEHASH,
            buyer,
            address(this), // to = vault
            amount,
            validAfter,
            validBefore,
            nonce
        )
    );
    bytes32 digest = keccak256(
        abi.encodePacked("\x19\x01", IERC3009(token).DOMAIN_SEPARATOR(), structHash)
    );
    address recovered = ecrecover(digest, v, r, s);
    require(recovered != address(0) && recovered == buyer, "Q402EscrowVault: invalid authorization signer");

    // ── 2. Derive escrowId from buyer + salt (same formula as lockFrom) ───
    bytes32 escrowId = _deriveEscrowId(buyer, salt);
    require(escrows[escrowId].state == EscrowState.None, "Q402EscrowVault: EscrowExists");

    // ── 3. Pull funds buyer → vault via EIP-3009 (one tx, no prior approval) ─
    IERC3009(token).transferWithAuthorization(
        buyer, address(this), amount, validAfter, validBefore, nonce, v, r, s
    );

    // ── 4. Record the escrow (identical struct layout to lockFrom) ────────
    escrows[escrowId] = Escrow({
        buyer: buyer,
        seller: seller,
        token: token,
        amount: amount,
        releaseDeadline: releaseDeadline,
        arbiter: arbiter,
        state: EscrowState.Open
    });

    emit EscrowLocked(escrowId, buyer, seller, token, amount, releaseDeadline, arbiter);
}
*/

// ─── Deploy notes for q402-avalanche ─────────────────────────────────────────
//
// 1. Add TRANSFER_WITH_AUTHORIZATION_TYPEHASH constant and lockFromAuthorization
//    function (snippet above) to contracts/src/Q402EscrowVault.sol.
// 2. This is the SUPERSET vault (both lockFrom and lockFromAuthorization).
//    Do NOT remove lockFrom — the existing EIP-7702 path must remain intact.
// 3. Run: forge test --match-path "test/Q402EscrowVault.t.sol" -vv
//    (add lockFromAuthorization test cases — see __tests__/escrow-x402-lock.test.ts
//    for the server-side coverage; Solidity tests cover:
//      a. lockFromAuthorization → release
//      b. lockFromAuthorization → refund after expiry
//      c. lockFromAuthorization → dispute → resolve-to-buyer)
// 4. Deploy to Base Sepolia with ESCROW_TESTNET_KEY:
//      forge script scripts/deploy-smoke-base-sepolia.ts \
//        --rpc-url $BASE_SEPOLIA_RPC_URL \
//        --private-key $ESCROW_TESTNET_KEY \
//        --broadcast
//    Update app/lib/escrow-contracts.ts "base-sepolia" with the output addresses:
//      BASE_SEPOLIA_ESCROW_VAULT, BASE_SEPOLIA_ESCROW_LOCK_IMPL,
//      BASE_SEPOLIA_ESCROW_USDC, BASE_SEPOLIA_ESCROW_USDT
// 5. Set ESCROW_ENABLED_CHAINS=base-sepolia in Vercel to activate the chain.
