// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title OldPaymentImpl
 * @notice Stripped version of Q402PaymentImplementationBASE without ERC-1271.
 *         Used only in fork-comparison tests to represent the pre-ERC-1271 implementation.
 *         Matches the storage layout of the new impl (slot 0 = usedNonces).
 */
contract OldPaymentImpl {
    // Same storage layout as Q402PaymentImplementationBASE
    mapping(address => mapping(uint256 => bool)) public usedNonces;

    // isValidSignature intentionally absent -- this is the "before" impl
}
