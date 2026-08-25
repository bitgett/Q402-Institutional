// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../deployed/base/Q402PaymentImplementationBASE.sol";
import "./helpers/OldImpl.sol";

/**
 * @title ERC1271ForkCompareTest
 * @notice Base mainnet fork test: before/after comparison for ERC-1271 integration with USDC.
 *
 * FIX-AC-2: Demonstrates that, when an EOA's code slot is non-empty (simulating EIP-7702
 * delegation), Base USDC (FiatTokenV2_2) routes signature verification through ERC-1271.
 * - "Before" (old impl, no isValidSignature): transferWithAuthorization fails.
 * - "After"  (new impl, with isValidSignature): transferWithAuthorization succeeds.
 *
 * FIX-AC-3: If both before and after succeed (USDC does not call isValidSignature at all),
 * the first test will fail with an explicit message and no further work should be done.
 *
 * Run: forge test --match-path contracts/test/ERC1271ForkCompare.t.sol --fork-url https://mainnet.base.org -v
 */
contract ERC1271ForkCompareTest is Test {

    // Base USDC (FiatTokenV2_2 proxy)
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    // EIP-3009 typehash -- verified on-chain from USDC.TRANSFER_WITH_AUTHORIZATION_TYPEHASH()
    bytes32 constant TRANSFER_WITH_AUTH_TYPEHASH =
        0x7c7c6cdb67a18743f49ec6fa9b35f50d52ed05cbed4cc592e13b44501c1a2267;

    // Test key (deterministic, never used on mainnet)
    uint256 constant SIGNER_PK = 0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318;

    address signerAddr;
    address recipient;

    bytes newImplCode;
    bytes oldImplCode;

    function setUp() public {
        signerAddr = vm.addr(SIGNER_PK);
        recipient  = makeAddr("recipient");

        // Compile both impl versions (deploy to temp addresses, read runtime code)
        Q402PaymentImplementationBASE newImpl = new Q402PaymentImplementationBASE();
        OldPaymentImpl oldImpl = new OldPaymentImpl();
        newImplCode = address(newImpl).code;
        oldImplCode = address(oldImpl).code;
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function _makeTransferSig(
        uint256 value,
        bytes32 nonce
    ) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 domainSep = IFiatToken(USDC).DOMAIN_SEPARATOR();
        bytes32 structHash = keccak256(abi.encode(
            TRANSFER_WITH_AUTH_TYPEHASH,
            signerAddr, recipient, value,
            uint256(0),             // validAfter
            type(uint256).max,      // validBefore
            nonce
        ));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSep, structHash));
        (v, r, s) = vm.sign(SIGNER_PK, digest);
    }

    // ------------------------------------------------------------------
    // FIX-AC-2: Before -- old impl (no isValidSignature) must FAIL
    //
    // FIX-AC-3 guard: if this test FAILS (meaning transferWithAuthorization
    // SUCCEEDED despite the old impl having no isValidSignature), it proves
    // USDC does not use ERC-1271 for contract signers in this path.
    // In that case DO NOT proceed; report to the parent issue immediately.
    // ------------------------------------------------------------------

    function test_ForkBefore_OldImplCausesTransferToFail() public {
        uint256 amount = 1_000_000; // 1 USDC (6 decimals)
        bytes32 nonce = keccak256("before-test-nonce");

        // Give the signer USDC
        deal(USDC, signerAddr, amount);

        // Etch OLD impl (no isValidSignature) at signerAddr
        // This simulates EIP-7702 delegation to a pre-ERC-1271 implementation.
        vm.etch(signerAddr, oldImplCode);

        // Produce a valid ECDSA signature for the USDC transfer
        (uint8 v, bytes32 r, bytes32 s) = _makeTransferSig(amount, nonce);

        // USDC sees code at `from` and calls isValidSignature -> no such function -> REVERT
        //
        // FIX-AC-3: if no revert occurs here, USDC did not use ERC-1271 for this path.
        // Report to the parent issue; do not proceed.
        vm.expectRevert();
        IFiatToken(USDC).transferWithAuthorization(
            signerAddr, recipient, amount,
            0, type(uint256).max, nonce,
            v, r, s
        );
    }

    // ------------------------------------------------------------------
    // FIX-AC-2: After -- new impl (with isValidSignature) must SUCCEED
    // ------------------------------------------------------------------

    function test_ForkAfter_NewImplMakesTransferSucceed() public {
        uint256 amount = 1_000_000; // 1 USDC
        bytes32 nonce = keccak256("after-test-nonce");

        // Give the signer USDC
        deal(USDC, signerAddr, amount);

        // Etch NEW impl (with isValidSignature) at signerAddr
        vm.etch(signerAddr, newImplCode);

        // Produce a valid ECDSA signature for the USDC transfer
        (uint8 v, bytes32 r, bytes32 s) = _makeTransferSig(amount, nonce);

        uint256 recipientBefore = IFiatToken(USDC).balanceOf(recipient);

        // USDC sees code at `from`, calls isValidSignature -> returns 0x1626ba7e -> SUCCESS
        IFiatToken(USDC).transferWithAuthorization(
            signerAddr, recipient, amount,
            0, type(uint256).max, nonce,
            v, r, s
        );

        uint256 recipientAfter = IFiatToken(USDC).balanceOf(recipient);
        assertEq(
            recipientAfter - recipientBefore,
            amount,
            "recipient USDC balance must increase by amount"
        );
    }
}

// Minimal interface for Base USDC (FiatTokenV2_2)
interface IFiatToken {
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

    function balanceOf(address account) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}
