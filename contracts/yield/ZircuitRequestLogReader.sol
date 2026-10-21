// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

/**
 * @title ZircuitRequestLogReader
 * @notice Off-chain helper, never deployed. Q402 runs it at an Agent Wallet's address
 *         through an eth_call state override (code only, so the call sees the wallet's
 *         REAL storage) to read the request log Q402PaymentImplementationBASEZircuit
 *         keeps there, a page per call, whatever impl the wallet is delegated to at
 *         the time. The runtime bytecode is embedded in app/lib/yield/zircuit.ts
 *         (ZIRCUIT_LOG_READER_RUNTIME, pinned by the drift test).
 */
contract ZircuitRequestLogReader {
    // Q402PaymentImplementationBASEZircuit.ZIRCUIT_REQUESTS_SLOT (ERC-7201 "q402.zircuit.requests")
    bytes32 private constant SLOT = 0x7d40f453dc13f44d97e9b17ba69e79984fd064f37a81123239ddd99368848b00;

    /// @return length the full log length
    /// @return ids    the logged request ids at positions [from, min(from + limit, length))
    function read(uint256 from, uint256 limit) external view returns (uint256 length, uint256[] memory ids) {
        bytes32 slot = SLOT;
        assembly { length := sload(slot) }
        if (from > length) from = length;
        uint256 end = length - from > limit ? from + limit : length;
        ids = new uint256[](end - from);
        uint256 base = uint256(keccak256(abi.encode(slot)));
        for (uint256 i = from; i < end; ++i) {
            uint256 v;
            assembly { v := sload(add(base, i)) }
            ids[i - from] = v;
        }
    }
}
