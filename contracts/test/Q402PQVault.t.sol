// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import "forge-std/Test.sol";
import "../pqvault/Q402PQVault.sol";

// ── mock tokens ──────────────────────────────────────────────────────────────
contract StdToken {
    mapping(address => uint256) public balanceOf;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function transfer(address to, uint256 a) external returns (bool) {
        require(balanceOf[msg.sender] >= a, "bal");
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }
}

/// USDT on Ethereum style: no return value.
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function transfer(address to, uint256 a) external {
        require(balanceOf[msg.sender] >= a, "bal");
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
    }
}

contract FalseToken {
    function transfer(address, uint256) external pure returns (bool) { return false; }
}

/// Re-enters withdraw during transfer.
contract ReentrantToken {
    Q402PQVault public vault;
    bytes public ecdsaSig;
    bytes32[67] public wots;
    bytes32[10] public path;
    uint64 public leaf;
    bool public attempted;
    bool public reentryBlocked;
    function arm(Q402PQVault v, bytes calldata e, bytes32[67] calldata w, bytes32[10] calldata p, uint64 l) external {
        vault = v; ecdsaSig = e; wots = w; path = p; leaf = l;
    }
    function transfer(address, uint256) external returns (bool) {
        if (!attempted) {
            attempted = true;
            try vault.withdraw(address(this), address(1), 1, leaf + 1, type(uint256).max, ecdsaSig, wots, path) {
            } catch (bytes memory err) {
                reentryBlocked = bytes4(err) == Q402PQVault.Reentrancy.selector;
            }
        }
        return true;
    }
}

contract Q402PQVaultTest is Test {
    uint256 constant SIGNER_PK = 0xA11CE;
    uint256 constant OTHER_PK = 0xB0B;
    bytes32 constant SK_SEED = keccak256("test sk seed - never used on mainnet");

    address signer;
    bytes32 pkSeed;
    Q402PQVaultFactory factory;
    Q402PQVault vault;
    StdToken token;

    bytes32[] leaves; // 1024-leaf tree; real one-time keys only at REAL indices
    uint64[6] REAL = [uint64(0), 1, 2, 5, 1016, 1017];

    // ── WOTS reference implementation (mirrors scripts/pqvault/wots.mjs) ──────
    function _F(uint64 epoch, uint64 leaf, uint8 i, uint8 s, bytes32 x) internal view returns (bytes32) {
        return keccak256(abi.encodePacked(bytes1(0x00), pkSeed, epoch, leaf, i, s, x));
    }
    function _sk(uint64 epoch, uint64 leaf, uint8 i) internal view returns (bytes32) {
        return keccak256(abi.encodePacked(bytes1(0x03), SK_SEED, pkSeed, uint64(block.chainid), epoch, leaf, i));
    }
    function _digits(bytes32 m) internal pure returns (uint8[67] memory d) {
        uint256 v = uint256(m);
        uint256 csum;
        for (uint256 i = 0; i < 64; i++) {
            d[i] = uint8((v >> (252 - 4 * i)) & 0xF);
            csum += 15 - d[i];
        }
        d[64] = uint8((csum >> 8) & 0xF);
        d[65] = uint8((csum >> 4) & 0xF);
        d[66] = uint8(csum & 0xF);
    }
    function _leafHash(uint64 epoch, uint64 leaf) internal view returns (bytes32) {
        bytes32[67] memory pk;
        for (uint8 i = 0; i < 67; i++) {
            bytes32 x = _sk(epoch, leaf, i);
            for (uint8 s = 0; s < 15; s++) x = _F(epoch, leaf, i, s, x);
            pk[i] = x;
        }
        return keccak256(abi.encodePacked(bytes1(0x01), pkSeed, epoch, leaf, pk));
    }
    function _wotsSign(bytes32 m, uint64 epoch, uint64 leaf) internal view returns (bytes32[67] memory sig) {
        uint8[67] memory d = _digits(m);
        for (uint8 i = 0; i < 67; i++) {
            bytes32 x = _sk(epoch, leaf, i);
            for (uint8 s = 0; s < d[i]; s++) x = _F(epoch, leaf, i, s, x);
            sig[i] = x;
        }
    }
    function _buildLeaves(uint64 epoch) internal {
        delete leaves;
        for (uint256 j = 0; j < 1024; j++) leaves.push(keccak256(abi.encode("dummy", epoch, j)));
        for (uint256 r = 0; r < REAL.length; r++) leaves[REAL[r]] = _leafHash(epoch, REAL[r]);
    }
    function _root() internal view returns (bytes32) {
        bytes32[] memory lvl = leaves;
        for (uint256 h = 0; h < 10; h++) {
            bytes32[] memory nxt = new bytes32[](lvl.length / 2);
            for (uint256 j = 0; j < nxt.length; j++) nxt[j] = keccak256(abi.encodePacked(bytes1(0x02), lvl[2 * j], lvl[2 * j + 1]));
            lvl = nxt;
        }
        return lvl[0];
    }
    function _path(uint256 leaf) internal view returns (bytes32[10] memory p) {
        bytes32[] memory lvl = leaves;
        uint256 idx = leaf;
        for (uint256 h = 0; h < 10; h++) {
            p[h] = lvl[idx ^ 1];
            bytes32[] memory nxt = new bytes32[](lvl.length / 2);
            for (uint256 j = 0; j < nxt.length; j++) nxt[j] = keccak256(abi.encodePacked(bytes1(0x02), lvl[2 * j], lvl[2 * j + 1]));
            lvl = nxt;
            idx >>= 1;
        }
    }
    function _ecdsa(uint256 pk, bytes32 m) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", m)));
        return abi.encodePacked(r, s, v);
    }

    struct Signed { bytes ecdsaSig; bytes32[67] wots; bytes32[10] path; uint64 leaf; uint256 deadline; }

    function _signW(Q402PQVault v, address tok, address to, uint256 amt, uint64 leaf) internal view returns (Signed memory s) {
        s.deadline = block.timestamp + 1 hours;
        s.leaf = leaf;
        bytes32 m = v.operationHash(v.OP_WITHDRAW(), tok, to, amt, bytes32(0), v.epoch(), leaf, s.deadline);
        s.ecdsaSig = _ecdsa(SIGNER_PK, m);
        s.wots = _wotsSign(m, v.epoch(), leaf);
        s.path = _path(leaf);
    }

    function _w(Q402PQVault v, address tok, address to, uint256 amt, Signed memory s) internal {
        v.withdraw(tok, to, amt, s.leaf, s.deadline, s.ecdsaSig, s.wots, s.path);
    }

    function _signR(bytes32 newRoot, uint64 leaf) internal view returns (Signed memory s) {
        s.deadline = block.timestamp + 1 hours;
        s.leaf = leaf;
        bytes32 m = vault.operationHash(vault.OP_ROTATE(), address(0), address(0), 0, newRoot, vault.epoch(), leaf, s.deadline);
        s.ecdsaSig = _ecdsa(SIGNER_PK, m);
        s.wots = _wotsSign(m, vault.epoch(), leaf);
        s.path = _path(leaf);
    }

    function setUp() public {
        signer = vm.addr(SIGNER_PK);
        pkSeed = keccak256("random per-vault public seed");
        _buildLeaves(0);
        factory = new Q402PQVaultFactory();
        address predicted = factory.predict(signer, pkSeed, _root(), bytes32("salt"));
        vault = Q402PQVault(payable(factory.createVault(signer, pkSeed, _root(), bytes32("salt"))));
        assertEq(address(vault), predicted, "predict");
        token = new StdToken();
        token.mint(address(vault), 1_000e18);
        vm.deal(address(vault), 10 ether);
    }

    // ── happy paths ──────────────────────────────────────────────────────────

    function test_withdrawErc20() public {
        _w(vault, address(token), address(0xBEEF), 100e18, _signW(vault, address(token), address(0xBEEF), 100e18, 0));
        assertEq(token.balanceOf(address(0xBEEF)), 100e18);
        assertEq(vault.nextLeaf(), 1);
    }

    function test_withdrawNative() public {
        _w(vault, address(0), address(0xBEEF), 1 ether, _signW(vault, address(0), address(0xBEEF), 1 ether, 0));
        assertEq(address(0xBEEF).balance, 1 ether);
    }

    function test_sequentialLeaves() public {
        for (uint64 l = 0; l < 3; l++) {
            _w(vault, address(token), address(0xBEEF), 1e18, _signW(vault, address(token), address(0xBEEF), 1e18, l));
        }
        assertEq(vault.nextLeaf(), 3);
        assertEq(token.balanceOf(address(0xBEEF)), 3e18);
    }

    function test_noReturnToken() public {
        NoReturnToken t = new NoReturnToken();
        t.mint(address(vault), 5e18);
        _w(vault, address(t), address(0xBEEF), 5e18, _signW(vault, address(t), address(0xBEEF), 5e18, 0));
        assertEq(t.balanceOf(address(0xBEEF)), 5e18);
    }

    // ── one-time key discipline ──────────────────────────────────────────────

    /// An exposed-but-unused leaf is abandoned by moving to a higher leaf; it can never be used afterwards.
    function test_skipAheadBurnsLowerLeaves() public {
        Signed memory exposed = _signW(vault, address(token), address(0xBEEF), 1e18, 1); // e.g. withheld by a submitter
        _w(vault, address(token), address(0xCAFE), 2e18, _signW(vault, address(token), address(0xCAFE), 2e18, 5));
        assertEq(vault.nextLeaf(), 6);
        vm.expectRevert(Q402PQVault.LeafAlreadyUsed.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, exposed);
    }

    function test_replaySameSignatureFails() public {
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
        vm.expectRevert(Q402PQVault.LeafAlreadyUsed.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    function test_failedTransferDoesNotConsumeLeafAndSignerMovesOn() public {
        FalseToken f = new FalseToken();
        Signed memory s = _signW(vault, address(f), address(0xBEEF), 1, 0);
        vm.expectRevert(Q402PQVault.TransferFailed.selector);
        _w(vault, address(f), address(0xBEEF), 1, s);
        assertEq(vault.nextLeaf(), 0);
        // The signer never re-signs leaf 0; it uses leaf 1 for the next operation, which burns leaf 0.
        _w(vault, address(token), address(0xBEEF), 1e18, _signW(vault, address(token), address(0xBEEF), 1e18, 1));
        assertEq(vault.nextLeaf(), 2);
    }

    function test_reservedLeavesOnlyForRotation() public {
        uint64 firstReserved = uint64(vault.LEAVES() - vault.ROTATION_RESERVE());
        assertEq(firstReserved, 1008);
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, firstReserved);
        vm.expectRevert(Q402PQVault.LeafReservedForRotation.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    // ── forgery and replay ───────────────────────────────────────────────────

    function test_wrongEcdsaSignerFails() public {
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        bytes32 m = vault.operationHash(vault.OP_WITHDRAW(), address(token), address(0xBEEF), 1e18, bytes32(0), 0, 0, s.deadline);
        s.ecdsaSig = _ecdsa(OTHER_PK, m);
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    /// Simulates "ECDSA is broken": a valid ECDSA signature alone must not move funds.
    function test_validEcdsaButForgedPqFails() public {
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        s.wots[0] = keccak256("forged");
        vm.expectRevert(Q402PQVault.BadPqSignature.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    /// A valid PQ signature alone must not move funds either.
    function test_validPqButMissingEcdsaFails() public {
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        s.ecdsaSig = hex"";
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    function test_highSMalleableEcdsaRejected() public {
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        bytes memory e = s.ecdsaSig;
        bytes32 r; bytes32 sv; uint8 v;
        assembly { r := mload(add(e, 32)) sv := mload(add(e, 64)) v := byte(0, mload(add(e, 96))) }
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        s.ecdsaSig = abi.encodePacked(r, bytes32(n - uint256(sv)), v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    function test_changedAmountRecipientOrLeafFails() public {
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        _w(vault, address(token), address(0xBEEF), 2e18, s);
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        _w(vault, address(token), address(0xDEAD), 1e18, s);
        s.leaf = 1; // same signatures presented for another leaf
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    function test_wrongAuthPathFails() public {
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        s.path[3] = bytes32(uint256(1));
        vm.expectRevert(Q402PQVault.BadPqSignature.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    function test_crossVaultReplayFails() public {
        Q402PQVault twin = Q402PQVault(payable(factory.createVault(signer, pkSeed, _root(), bytes32("twin"))));
        token.mint(address(twin), 10e18);
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        _w(twin, address(token), address(0xBEEF), 1e18, s);
    }

    function test_crossChainReplayFails() public {
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        vm.chainId(1);
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    function test_expiredFails() public {
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        vm.warp(s.deadline + 1);
        vm.expectRevert(Q402PQVault.Expired.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    // ── rotation ─────────────────────────────────────────────────────────────

    function test_rotationWithReservedLeaf_exposedAttemptThenNext() public {
        // Jump to the reserved range (slot 1 packs epoch (u64) | nextLeaf (u64) << 64).
        vm.store(address(vault), bytes32(uint256(1)), bytes32(uint256(1008) << 64));

        bytes32[] memory oldLeaves = leaves;
        _buildLeaves(1);
        bytes32 newRoot = _root();
        leaves = oldLeaves;

        // A rotation signed with leaf 1016 is exposed but never lands; the signer moves to 1017.
        Signed memory exposed = _signR(newRoot, 1016);
        Signed memory r = _signR(newRoot, 1017);
        vault.rotateRoot(newRoot, r.leaf, r.deadline, r.ecdsaSig, r.wots, r.path);
        assertEq(vault.epoch(), 1);
        assertEq(vault.nextLeaf(), 0);
        assertEq(vault.pqRoot(), newRoot);
        // The exposed epoch-0 signature is useless now (it commits to epoch 0; the vault is at epoch 1).
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        vault.rotateRoot(newRoot, exposed.leaf, exposed.deadline, exposed.ecdsaSig, exposed.wots, exposed.path);

        // New tree works
        _buildLeaves(1);
        _w(vault, address(token), address(0xBEEF), 1e18, _signW(vault, address(token), address(0xBEEF), 1e18, 0));
        assertEq(token.balanceOf(address(0xBEEF)), 1e18);
    }

    function test_rotationWithBadPqFails() public {
        Signed memory r = _signR(keccak256("r"), 0);
        r.wots[66] = bytes32(0);
        vm.expectRevert(Q402PQVault.BadPqSignature.selector);
        vault.rotateRoot(keccak256("r"), r.leaf, r.deadline, r.ecdsaSig, r.wots, r.path);
    }

    function test_rotationLeafOutOfRange() public {
        Signed memory r = _signR(keccak256("r"), 0);
        vm.expectRevert(Q402PQVault.LeafOutOfRange.selector);
        vault.rotateRoot(keccak256("r"), 1024, r.deadline, r.ecdsaSig, r.wots, r.path);
    }

    // ── token edge cases ─────────────────────────────────────────────────────

    function test_nonContractTokenReverts() public {
        Signed memory s = _signW(vault, address(0x1234), address(0xBEEF), 1, 0);
        vm.expectRevert(Q402PQVault.TransferFailed.selector);
        _w(vault, address(0x1234), address(0xBEEF), 1, s);
    }

    function test_reentrancyBlocked() public {
        ReentrantToken rt = new ReentrantToken();
        Signed memory s = _signW(vault, address(rt), address(0xBEEF), 1, 0);
        rt.arm(vault, s.ecdsaSig, s.wots, s.path, s.leaf);
        _w(vault, address(rt), address(0xBEEF), 1, s);
        assertTrue(rt.attempted());
        assertTrue(rt.reentryBlocked());
        assertEq(vault.nextLeaf(), 1);
    }

    function test_constructorRejectsZero() public {
        vm.expectRevert(Q402PQVault.ZeroValue.selector);
        new Q402PQVault(address(0), pkSeed, bytes32(uint256(1)));
        vm.expectRevert(Q402PQVault.ZeroValue.selector);
        new Q402PQVault(signer, bytes32(0), bytes32(uint256(1)));
        vm.expectRevert(Q402PQVault.ZeroValue.selector);
        new Q402PQVault(signer, pkSeed, bytes32(0));
    }

    // ── fuzz ─────────────────────────────────────────────────────────────────

    /// Flipping any single bit of any WOTS element breaks verification.
    function testFuzz_anyWotsBitFlipFails(uint8 element, uint8 bit) public {
        element = uint8(bound(element, 0, 66));
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        s.wots[element] = s.wots[element] ^ bytes32(uint256(1) << bit);
        vm.expectRevert(Q402PQVault.BadPqSignature.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    /// Any change to the amount breaks the binding.
    function testFuzz_anyOtherAmountFails(uint256 amt) public {
        vm.assume(amt != 1e18 && amt != 0);
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        _w(vault, address(token), address(0xBEEF), amt, s);
    }

    /// A signature for one leaf never verifies for any other leaf.
    function testFuzz_signatureBoundToLeaf(uint64 otherLeaf) public {
        otherLeaf = uint64(bound(otherLeaf, 1, 1007));
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        s.leaf = otherLeaf;
        vm.expectRevert(Q402PQVault.BadEcdsa.selector);
        _w(vault, address(token), address(0xBEEF), 1e18, s);
    }

    function test_gasWithdraw() public {
        Signed memory s = _signW(vault, address(token), address(0xBEEF), 1e18, 0);
        uint256 g = gasleft();
        _w(vault, address(token), address(0xBEEF), 1e18, s);
        emit log_named_uint("withdraw gas (excl. calldata)", g - gasleft());
    }
}
