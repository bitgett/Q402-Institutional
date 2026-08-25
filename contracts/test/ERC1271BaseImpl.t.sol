// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../deployed/base/Q402PaymentImplementationBASE.sol";

/**
 * @title ERC1271BaseImplTest
 * @notice Real-EVM bytecode tests for Q402PaymentImplementationBASE.isValidSignature
 *
 * These tests execute the compiled Solidity contract in a live EVM (via Forge).
 * They complement the TypeScript cross-verification tests in __tests__/erc1271-base-impl.test.ts.
 *
 * Strategy: we need address(this) inside the contract to equal the signing key's address.
 * We achieve this with vm.etch: deploy the impl to a temp address, copy its runtime code,
 * then etch that code onto the address corresponding to SIGNER_PK so address(this) == signerAddr.
 */
contract ERC1271BaseImplTest is Test {

    bytes4 constant ERC1271_MAGIC   = 0x1626ba7e;
    bytes4 constant ERC1271_INVALID = 0xffffffff;

    // Deterministic test keys -- never used on mainnet
    uint256 constant SIGNER_PK = 0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318;
    uint256 constant OTHER_PK  = 0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef;

    address signerAddr;
    Q402PaymentImplementationBASE impl; // contract etch-ed at signerAddr

    bytes32 testHash;

    function setUp() public {
        signerAddr = vm.addr(SIGNER_PK);

        // Deploy a temporary instance just to get the runtime bytecode
        Q402PaymentImplementationBASE tmp = new Q402PaymentImplementationBASE();
        bytes memory runtimeCode = address(tmp).code;

        // Etch the runtime code at signerAddr so that address(this) == signerAddr
        // when isValidSignature executes inside the contract.
        vm.etch(signerAddr, runtimeCode);
        impl = Q402PaymentImplementationBASE(signerAddr);

        testHash = keccak256("test payload for isValidSignature");
    }

    // -----------------------------------------------------------------------
    // AC-1: valid-signature path
    // -----------------------------------------------------------------------

    function test_AC1_validSignerReturnsERC1271Magic() public view {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, testHash);
        bytes memory sig = abi.encodePacked(r, s, v);
        bytes4 result = impl.isValidSignature(testHash, sig);
        assertTrue(result == ERC1271_MAGIC, "valid sig from address(this) must return 0x1626ba7e");
    }

    function test_AC1_wrongSignerReturnsInvalid() public view {
        // Signed by OTHER_PK but address(this) == signerAddr -- mismatch
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OTHER_PK, testHash);
        bytes memory sig = abi.encodePacked(r, s, v);
        bytes4 result = impl.isValidSignature(testHash, sig);
        assertTrue(result == ERC1271_INVALID, "sig from wrong key must return 0xffffffff");
    }

    function test_AC1_wrongHashReturnsInvalid() public view {
        // Signature covers testHash but we pass a different hash
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, testHash);
        bytes memory sig = abi.encodePacked(r, s, v);
        bytes32 otherHash = keccak256("different digest");
        bytes4 result = impl.isValidSignature(otherHash, sig);
        assertTrue(result == ERC1271_INVALID, "sig over wrong hash must return 0xffffffff");
    }

    function test_AC1_differentValidHashSucceeds() public view {
        bytes32 hash2 = keccak256("another EIP-3009 digest");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, hash2);
        bytes memory sig = abi.encodePacked(r, s, v);
        bytes4 result = impl.isValidSignature(hash2, sig);
        assertTrue(result == ERC1271_MAGIC, "valid sig for second hash must return 0x1626ba7e");
    }

    // -----------------------------------------------------------------------
    // AC-2: malformed inputs -- never revert, always return 0xffffffff
    // -----------------------------------------------------------------------

    function test_AC2_emptyBytesReturnsInvalid() public view {
        bytes memory sig = new bytes(0);
        bytes4 result = impl.isValidSignature(testHash, sig);
        assertTrue(result == ERC1271_INVALID, "empty sig must return 0xffffffff");
    }

    function test_AC2_64ByteSigReturnsInvalid() public view {
        bytes memory sig = new bytes(64);
        bytes4 result = impl.isValidSignature(testHash, sig);
        assertTrue(result == ERC1271_INVALID, "64-byte sig must return 0xffffffff");
    }

    function test_AC2_66ByteSigReturnsInvalid() public view {
        bytes memory sig = new bytes(66);
        bytes4 result = impl.isValidSignature(testHash, sig);
        assertTrue(result == ERC1271_INVALID, "66-byte sig must return 0xffffffff");
    }

    function test_AC2_highSSigReturnsInvalid() public view {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, testHash);
        // Flip s to high-s: highS = secp256k1 order - s
        uint256 secp256k1Order = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        uint256 highS = secp256k1Order - uint256(s);
        bytes memory sig = abi.encodePacked(r, bytes32(highS), v);
        bytes4 result = impl.isValidSignature(testHash, sig);
        assertTrue(result == ERC1271_INVALID, "high-s sig must return 0xffffffff");
    }

    function test_AC2_invalidV2RawReturnsInvalid() public view {
        // v = 2 (raw) -> after +27 normalization = 29, which is not 27 or 28
        (, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, testHash);
        uint8 badV = 2;
        bytes memory sig = abi.encodePacked(r, s, badV);
        bytes4 result = impl.isValidSignature(testHash, sig);
        assertTrue(result == ERC1271_INVALID, "v=2 (raw, normalizes to 29) must return 0xffffffff");
    }

    function test_AC2_invalidV3RawReturnsInvalid() public view {
        // v = 3 (raw) -> after +27 normalization = 30, which is not 27 or 28
        (, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, testHash);
        uint8 badV = 3;
        bytes memory sig = abi.encodePacked(r, s, badV);
        bytes4 result = impl.isValidSignature(testHash, sig);
        assertTrue(result == ERC1271_INVALID, "v=3 (raw, normalizes to 30) must return 0xffffffff");
    }

    function test_AC2_allZero65BytesSigReturnsInvalid() public view {
        // All-zeros: r=0, s=0, v=0 (normalizes to 27 but ecrecover returns address(0))
        bytes memory sig = new bytes(65);
        bytes4 result = impl.isValidSignature(testHash, sig);
        assertTrue(result == ERC1271_INVALID, "all-zeros 65-byte sig must return 0xffffffff");
    }

    function testFuzz_AC2_neverRevertsOnAnyInput(bytes memory sig) public view {
        // Fuzz: isValidSignature must never revert for any input
        try impl.isValidSignature(testHash, sig) returns (bytes4 result) {
            // Any return is fine -- just must not revert
            assertTrue(
                result == ERC1271_MAGIC || result == ERC1271_INVALID,
                "return must be 0x1626ba7e or 0xffffffff"
            );
        } catch {
            revert("isValidSignature reverted -- must never revert");
        }
    }
}
