// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title Q402PaymentImplementationBASEZircuit
 * @notice EIP-7702 delegated impl for Base mainnet (chainId 8453) — gasless ERC-20
 *         transfers (v1, preserved) PLUS gasless Zircuit Finance (OVault) USDC deposit,
 *         queued redeem request and redeem cancel. This is the Zircuit sibling of the
 *         Morpho-based Base yield impl (Q402PaymentImplementationBASEv2): same EIP-7702
 *         witness scheme and the same "Q402 Base" domain, composer path instead of a
 *         direct ERC-4626 call.
 *
 * @dev Why a composer and not ERC-4626: the Zircuit vault (0x0306…4CAE) restricts
 *      deposit/mint/withdraw/redeem to its VaultComposer (CallerNotVaultComposer), and
 *      its asset() is the UnderlyingOFT wrapper, not USDC. The composer wraps USDC into
 *      the OFT, deposits, and transfers the minted shares to `sendParam.to`. Source =
 *      destination = hub (Base, LayerZero eid 30184), so no LayerZero message is sent
 *      and msg.value MUST be 0 (the composer reverts FeeNonZero / NoMsgValueExpected).
 *
 *      Withdrawals are ASYNC. redeemAndSend only pulls the shares and enqueues a request;
 *      a Zircuit keeper later calls processWithdrawals, which redeems at the THEN-current
 *      share price, checks it against the stored sendParam.minAmountLD, and transfers USDC
 *      to `sendParam.to`. Zircuit (2026-10-21): most requests within 24 hours, at most 14
 *      days on Base. Until then the request can be canceled by its initiator (this
 *      wallet), which returns the shares.
 *
 *  FUND-SAFETY INVARIANTS (enforced here, not trusted from the signer):
 *    - composer / vault / asset are immutable constants (allowlist). A compromised or
 *      prompt-injected agent signer cannot point the approval at another contract.
 *    - sendParam.to is ALWAYS the owner EOA and dstEid is ALWAYS the hub. The composer
 *      accepts any `to`; leaving it to the signer would let a bad witness send the
 *      shares (deposit) or the redeemed USDC (withdraw) to a third party.
 *    - refundAddress is the owner. Approvals are exact-amount and reset to 0 after.
 *    - Share deltas are measured on-chain (deposit: minted >= minSharesOut; redeem:
 *      exactly `shares` left the wallet; cancel: exactly the queued shares came back).
 *
 *  receive(): cancelWithdrawal refunds the prepaid fee with
 *    `payable(initiator).call{value: fee + txFee}("")` even when the fee is 0. Under 7702
 *    that call executes THIS code on the owner EOA; without receive() it reverts and the
 *    whole cancel fails (RefundFailed). The Morpho impl has no receive(), so a cancel MUST
 *    go through this impl.
 *
 *  STORAGE COMPATIBILITY (CRITICAL — re-delegation safety):
 *    `usedNonces` MUST remain slot 0 (same declaration as the deployed Base payment impl
 *    and Q402PaymentImplementationBASEv2) so a wallet re-delegating between them carries
 *    its used-nonce set forward. `_reentrancyStatus` is slot 1 with the same semantics as
 *    BASEv2 (the payment impl uses slot 0 only). Never insert before `usedNonces`. Diff
 *    `forge inspect storage-layout` before shipping. The request log lives in its own
 *    ERC-7201 slot (ZIRCUIT_REQUESTS_SLOT), outside the sequential layout, so no other
 *    impl's variables can overlap it.
 *
 *  PAYMENT SURFACE vs the deployed Base payment impl (contracts/deployed/base):
 *    transferWithAuthorization, isValidSignature (ERC-1271, so Base USDC EIP-3009 /
 *    permit flows verify while a wallet sits on this impl), hashTransferAuthorization and
 *    domainSeparator are carried over. The legacy approve-based
 *    transferFromWithAuthorization is intentionally omitted (7702-only impl, matching
 *    the v2 yield line).
 *
 *  BEFORE DEPLOY (do NOT skip — this is a mainnet, fund-moving contract):
 *    - Reconcile transferWithAuthorization + the domain ("Q402 Base") byte-for-byte
 *      against the deployed Base payment impl (AGENTIC_CHAINS.base.impl) and BASEv2.
 *    - Independent adversarial audit (composer path, async queue, receive()).
 *    - Fork-test deposit -> request -> cancel and deposit -> request -> keeper process
 *      against the live composer, and confirm with Zircuit that the referral code in
 *      oftCmd is attributed to Q402 (ReferralInfo event).
 *    - Confirm ZIRCUIT_USDC_* here EQUAL the off-chain constants in app/lib/yield/zircuit.ts
 *      (drift guard: __tests__/yield-base-zircuit-drift.test.ts).
 *    - Register the deployed address + codehash in app/lib/eip7702.ts
 *      (Q402_IMPL_CODEHASHES / clearable list) so wallets left on it are recognized.
 *    - Confirm with Zircuit who holds UPGRADE_MANAGER / PAUSE_MANAGER on the composer and
 *      vault (multisig? timelock?): queued shares sit in composer custody for up to 14 days.
 *
 *  EIP-712 domain name : "Q402 Base"   |  version "1"
 *  Witnesses           : TransferAuthorization, ZircuitSupplyAuthorization,
 *                        ZircuitRedeemRequestAuthorization, ZircuitRedeemCancelAuthorization
 *                        (distinct typehashes block cross-action replay).
 *  Under EIP-7702 delegation `address(this)` == the owner EOA.
 */
contract Q402PaymentImplementationBASEZircuit {

    // ─── EIP-712 type hashes ────────────────────────────────────────────────

    bytes32 public constant DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );

    bytes32 public constant TRANSFER_AUTHORIZATION_TYPEHASH = keccak256(
        "TransferAuthorization(address owner,address facilitator,address token,address recipient,uint256 amount,uint256 nonce,uint256 deadline)"
    );

    bytes32 public constant ZIRCUIT_SUPPLY_AUTHORIZATION_TYPEHASH = keccak256(
        "ZircuitSupplyAuthorization(address owner,address facilitator,address composer,address vault,address asset,uint256 amount,uint256 minSharesOut,bytes32 referralCode,uint256 nonce,uint256 deadline)"
    );

    bytes32 public constant ZIRCUIT_REDEEM_REQUEST_AUTHORIZATION_TYPEHASH = keccak256(
        "ZircuitRedeemRequestAuthorization(address owner,address facilitator,address composer,address vault,address asset,uint256 shares,uint256 minAssetsOut,uint256 nonce,uint256 deadline)"
    );

    bytes32 public constant ZIRCUIT_REDEEM_CANCEL_AUTHORIZATION_TYPEHASH = keccak256(
        "ZircuitRedeemCancelAuthorization(address owner,address facilitator,address composer,uint256 requestId,uint256 nonce,uint256 deadline)"
    );

    string public constant NAME    = "Q402 Base";
    string public constant VERSION = "1";

    /// @notice Impl version tag — lets the SDK detect this build and prompt re-delegation.
    string public constant IMPL_VERSION = "5-yield-base-zircuit-ovault";

    // ─── Zircuit Finance allowlist (Base hub, immutable) ─────────────────────
    // From the Zircuit OVault SDK registry (@zircuit/ovault-evm CLUSTERS.usdc.chains.base)
    // and verified on Base: vault/composer are UUPS proxies with Sourcify-verified impls
    // (Vault / VaultComposer), vault.asset() == ZIRCUIT_USDC_OFT. USDT is NOT allowlisted:
    // the Zircuit USDT cluster's Base underlying is its own zUSDT OFT, not Base USDT.

    address internal constant ZIRCUIT_USDC_COMPOSER = 0xBb801ED781dF31F660cC743bEf7Bb9D04B030923;
    address internal constant ZIRCUIT_USDC_VAULT    = 0x03067bbD0d41E3Fe4A0bb6ca67c99e7352Da4CAE;
    address internal constant ZIRCUIT_USDC_OFT      = 0xd7aBC360dfcF1B6dD0a03138235e12A2bc1c1C8B;
    address internal constant USDC                  = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913; // native Circle USDC, 6dp
    uint32  internal constant HUB_EID               = 30184; // LayerZero V2 eid for Base

    function isAllowedComposer(address composer) public pure returns (bool) { return composer == ZIRCUIT_USDC_COMPOSER; }
    function isAllowedVault(address vault) public pure returns (bool) { return vault == ZIRCUIT_USDC_VAULT; }
    function isAllowedAsset(address asset) public pure returns (bool) { return asset == USDC; }

    // ─── State ──────────────────────────────────────────────────────────────
    // slot 0 — preserved (same declaration as the deployed Base payment impl).
    mapping(address => mapping(uint256 => bool)) public usedNonces;
    // slot 1 — same as BASEv2. 7702 leaves this 0 (no constructor runs on the EOA), so
    // the guard treats any value != _ENTERED as "not entered".
    uint256 private _reentrancyStatus;
    uint256 private constant _ENTERED = 2;

    modifier nonReentrant() {
        require(_reentrancyStatus != _ENTERED, "Q402: reentrant");
        _reentrancyStatus = _ENTERED;
        _;
        _reentrancyStatus = 1;
    }

    // Request log — every withdraw request id this wallet filed, append-only, in an
    // ERC-7201 namespaced slot so no other Q402 impl the wallet re-delegates to can
    // collide with it. Q402 finds the wallet's requests by reading this with
    // eth_getStorageAt (works whatever impl the wallet is delegated to at the time),
    // never by scanning the shared composer queue, which anyone can grow.
    // Layout: length at ZIRCUIT_REQUESTS_SLOT, ids at keccak256(slot) + i.
    /// @custom:storage-location erc7201:q402.zircuit.requests
    struct ZircuitRequestLog { uint256[] ids; }
    // keccak256(abi.encode(uint256(keccak256("q402.zircuit.requests")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 internal constant ZIRCUIT_REQUESTS_SLOT = 0x7d40f453dc13f44d97e9b17ba69e79984fd064f37a81123239ddd99368848b00;

    function _requestLog() private pure returns (ZircuitRequestLog storage $) {
        assembly { $.slot := ZIRCUIT_REQUESTS_SLOT }
    }

    /// @notice Every withdraw request id this wallet filed (oldest first).
    function zircuitRequestIds() external view returns (uint256[] memory) {
        return _requestLog().ids;
    }

    // ─── Events ───────────────────────────────────────────────────────────────

    event TransferExecuted(
        address indexed owner, address indexed facilitator, address indexed token,
        address recipient, uint256 amount, uint256 nonce
    );
    event ZircuitSupplied(
        address indexed owner, address indexed vault, address indexed asset,
        uint256 assets, uint256 shares, bytes32 referralCode, uint256 nonce
    );
    event ZircuitRedeemRequested(
        address indexed owner, address indexed vault, uint256 indexed requestId,
        uint256 shares, uint256 minAssetsOut, uint256 nonce
    );
    event ZircuitRedeemCanceled(
        address indexed owner, address indexed vault, uint256 indexed requestId,
        uint256 shares, uint256 nonce
    );

    // ─── Errors ─────────────────────────────────────────────────────────────

    error SignatureExpired();
    error InvalidSignature();
    error NonceAlreadyUsed();
    error TransferFailed();
    error InvalidSignatureLength();
    error UnauthorizedFacilitator();
    error OwnerMismatch();
    error InvalidOwner();
    error BadAmount();
    error ComposerNotAllowed();
    error VaultNotAllowed();
    error AssetNotAllowed();
    error AssetVaultMismatch();
    error ApproveFailed();
    error SlippageExceeded();
    error ShareDeltaMismatch();
    error RequestNotOwned();
    error QueueEntryMismatch();

    // ─── v1: gasless ERC-20 transfer (preserved, payments) ───────────────────

    function transferWithAuthorization(
        address owner, address facilitator, address token, address recipient,
        uint256 amount, uint256 nonce, uint256 deadline, bytes calldata witnessSignature
    ) external {
        // RECONCILE byte-for-byte with the deployed Base payment impl before deploy.
        if (msg.sender != facilitator) revert UnauthorizedFacilitator();
        if (owner == address(0)) revert InvalidOwner();
        if (owner != address(this)) revert OwnerMismatch();
        if (block.timestamp > deadline) revert SignatureExpired();
        if (usedNonces[owner][nonce]) revert NonceAlreadyUsed();

        bytes32 structHash = keccak256(abi.encode(
            TRANSFER_AUTHORIZATION_TYPEHASH,
            owner, facilitator, token, recipient, amount, nonce, deadline
        ));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
        if (_recoverSigner(digest, witnessSignature) != owner) revert InvalidSignature();

        usedNonces[owner][nonce] = true;

        if (!IERC20(token).transfer(recipient, amount)) revert TransferFailed();
        emit TransferExecuted(owner, facilitator, token, recipient, amount, nonce);
    }

    // ─── Zircuit: gasless deposit ─────────────────────────────────────────────

    /**
     * @notice Deposit USDC from the owner EOA into the Zircuit USDC vault, gasless.
     * @dev Approves exactly `amount` USDC to the composer and calls
     *      depositAndSend(amount, {dstEid: hub, to: owner, minAmountLD: minSharesOut,
     *      oftCmd: referralCode}, owner). The composer emits ReferralInfo(owner, code,
     *      shares) when oftCmd is 32 bytes; a zero code sends an empty oftCmd.
     */
    function supplyToZircuit(
        address owner, address facilitator, address composer, address vault, address asset,
        uint256 amount, uint256 minSharesOut, bytes32 referralCode,
        uint256 nonce, uint256 deadline, bytes calldata witnessSignature
    ) external nonReentrant returns (uint256 shares) {
        if (msg.sender != facilitator)                  revert UnauthorizedFacilitator();
        if (owner != address(this))                     revert OwnerMismatch();
        if (block.timestamp > deadline)                 revert SignatureExpired();
        if (amount == 0 || amount == type(uint256).max) revert BadAmount();
        if (minSharesOut == 0)                          revert BadAmount();   // a zero floor would accept "no shares"
        if (!isAllowedComposer(composer))               revert ComposerNotAllowed();
        if (!isAllowedVault(vault))                     revert VaultNotAllowed();
        if (!isAllowedAsset(asset))                     revert AssetNotAllowed();
        if (usedNonces[owner][nonce])                   revert NonceAlreadyUsed();

        {
            bytes32 structHash = keccak256(abi.encode(
                ZIRCUIT_SUPPLY_AUTHORIZATION_TYPEHASH,
                owner, facilitator, composer, vault, asset, amount, minSharesOut, referralCode, nonce, deadline
            ));
            bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
            if (_recoverSigner(digest, witnessSignature) != owner) revert InvalidSignature();
        }

        // Defense in depth: the vault's underlying MUST be the allowlisted USDC OFT wrapper.
        if (IERC4626(vault).asset() != ZIRCUIT_USDC_OFT) revert AssetVaultMismatch();

        usedNonces[owner][nonce] = true;            // CEI: effects before interactions

        shares = _deposit(owner, composer, vault, asset, amount, minSharesOut, referralCode);
        emit ZircuitSupplied(owner, vault, asset, amount, shares, referralCode, nonce);
    }

    /// @dev Body of supplyToZircuit after the witness checks (split out for the stack limit).
    function _deposit(
        address owner, address composer, address vault, address asset,
        uint256 amount, uint256 minSharesOut, bytes32 referralCode
    ) internal returns (uint256 shares) {
        uint256 sharesBefore = IERC20(vault).balanceOf(owner);
        _setApproval(asset, composer, amount);      // exact-amount, reset-to-zero safe
        IVaultComposer(composer).depositAndSend(amount, _hubSendParam(owner, minSharesOut, referralCode), owner);
        _setApproval(asset, composer, 0);           // zero any residual allowance

        // Slippage floor on the OBSERVED share delta (the composer also checks its own
        // minted amount against minAmountLD; this binds what actually reached the owner).
        shares = IERC20(vault).balanceOf(owner) - sharesBefore;
        if (shares < minSharesOut) revert SlippageExceeded();
    }

    // ─── Zircuit: gasless redeem request (async) ─────────────────────────────

    /**
     * @notice Queue a redeem of exactly `shares` vault shares. USDC arrives at the owner
     *         later, when the Zircuit keeper processes the request.
     * @dev `minAssetsOut` is stored by the composer as sendParam.minAmountLD and enforced
     *      when the keeper processes the request (at the then-current share price); a
     *      breach reverts the keeper's whole processWithdrawals batch. So the floor must
     *      be satisfiable when filed: it is checked against previewRedeem(shares) here,
     *      and there is no "max" sentinel (a floor signed for one balance must never be
     *      applied to a different queued amount). A request whose floor a later NAV drop
     *      breaches cannot be processed and must be canceled and re-filed.
     */
    function requestZircuitRedeem(
        address owner, address facilitator, address composer, address vault, address asset,
        uint256 shares, uint256 minAssetsOut, uint256 nonce, uint256 deadline, bytes calldata witnessSignature
    ) external nonReentrant returns (uint256 requestId) {
        if (msg.sender != facilitator)    revert UnauthorizedFacilitator();
        if (owner != address(this))       revert OwnerMismatch();
        if (block.timestamp > deadline)   revert SignatureExpired();
        if (shares == 0 || shares == type(uint256).max) revert BadAmount();   // exact amount, no sentinel
        if (minAssetsOut == 0)            revert BadAmount();
        if (!isAllowedComposer(composer)) revert ComposerNotAllowed();
        if (!isAllowedVault(vault))       revert VaultNotAllowed();
        if (!isAllowedAsset(asset))       revert AssetNotAllowed();
        if (usedNonces[owner][nonce])     revert NonceAlreadyUsed();

        {
            bytes32 structHash = keccak256(abi.encode(
                ZIRCUIT_REDEEM_REQUEST_AUTHORIZATION_TYPEHASH,
                owner, facilitator, composer, vault, asset, shares, minAssetsOut, nonce, deadline
            ));
            bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
            if (_recoverSigner(digest, witnessSignature) != owner) revert InvalidSignature();
        }

        if (IERC4626(vault).asset() != ZIRCUIT_USDC_OFT) revert AssetVaultMismatch();

        usedNonces[owner][nonce] = true;

        requestId = _queueRedeem(owner, composer, vault, shares, minAssetsOut);
        emit ZircuitRedeemRequested(owner, vault, requestId, shares, minAssetsOut, nonce);
    }

    /// @dev Body of requestZircuitRedeem after the witness checks (split out to keep the
    ///      external frame under the legacy-codegen stack limit, no via-IR needed).
    function _queueRedeem(address owner, address composer, address vault, uint256 shares, uint256 minAssetsOut)
        internal returns (uint256 requestId)
    {
        // Never file a request the keeper could not process at today's price.
        if (IERC4626(vault).previewRedeem(shares) < minAssetsOut) revert SlippageExceeded();

        uint256 shareBefore = IERC20(vault).balanceOf(owner);

        // The composer pushes the entry at index == current queue length.
        requestId = IVaultComposer(composer).getWithdrawalQueueLength();

        _setApproval(vault, composer, shares);      // shares are pulled by the composer
        IVaultComposer(composer).redeemAndSend(shares, _hubSendParam(owner, minAssetsOut, bytes32(0)), owner);
        _setApproval(vault, composer, 0);

        if (shareBefore - IERC20(vault).balanceOf(owner) != shares) revert ShareDeltaMismatch();
        _checkQueued(composer, requestId, owner, shares, minAssetsOut);
        _requestLog().ids.push(requestId);
    }

    /// @dev Read the queued entry back and require it to be exactly what was filed: this
    ///      wallet, these shares, paid to the owner on the hub, this floor, owner refunds,
    ///      still pending. Defense in depth against a changed composer.
    function _checkQueued(address composer, uint256 requestId, address owner, uint256 shares, uint256 minAssetsOut)
        internal view
    {
        ComposerWithdrawalQueueEntry memory e = IVaultComposer(composer).getWithdrawalQueueEntry(requestId);
        if (e.initiator != owner) revert RequestNotOwned();
        if (
            e.shareAmount != shares ||
            e.sendParam.to != bytes32(uint256(uint160(owner))) ||
            e.sendParam.dstEid != HUB_EID ||
            e.sendParam.minAmountLD != minAssetsOut ||
            e.refundAddress != owner ||
            e.fulfilled || e.canceled
        ) revert QueueEntryMismatch();
    }

    // ─── Zircuit: gasless redeem cancel ──────────────────────────────────────

    /**
     * @notice Cancel a pending redeem request; the queued shares return to the owner.
     * @dev The composer refunds its prepaid fee (0 on the hub route) with a plain call to
     *      the owner, which lands in receive() below.
     */
    function cancelZircuitRedeem(
        address owner, address facilitator, address composer, uint256 requestId,
        uint256 nonce, uint256 deadline, bytes calldata witnessSignature
    ) external nonReentrant {
        if (msg.sender != facilitator)    revert UnauthorizedFacilitator();
        if (owner != address(this))       revert OwnerMismatch();
        if (block.timestamp > deadline)   revert SignatureExpired();
        if (!isAllowedComposer(composer)) revert ComposerNotAllowed();
        if (usedNonces[owner][nonce])     revert NonceAlreadyUsed();

        {
            bytes32 structHash = keccak256(abi.encode(
                ZIRCUIT_REDEEM_CANCEL_AUTHORIZATION_TYPEHASH,
                owner, facilitator, composer, requestId, nonce, deadline
            ));
            bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
            if (_recoverSigner(digest, witnessSignature) != owner) revert InvalidSignature();
        }

        ComposerWithdrawalQueueEntry memory entry = IVaultComposer(composer).getWithdrawalQueueEntry(requestId);
        if (entry.initiator != owner) revert RequestNotOwned();

        usedNonces[owner][nonce] = true;

        uint256 shareBefore = IERC20(ZIRCUIT_USDC_VAULT).balanceOf(owner);
        IVaultComposer(composer).cancelWithdrawal(requestId); // reverts AlreadyFulfilled / AlreadyCanceled
        if (IERC20(ZIRCUIT_USDC_VAULT).balanceOf(owner) - shareBefore != entry.shareAmount) revert ShareDeltaMismatch();

        emit ZircuitRedeemCanceled(owner, ZIRCUIT_USDC_VAULT, requestId, entry.shareAmount, nonce);
    }

    /// @notice Accepts the composer's cancel-time fee refund (a plain call, value 0 on the
    ///         hub route). Without it cancelWithdrawal reverts RefundFailed under 7702.
    receive() external payable {}

    // ─── ERC-1271 (carried over from the deployed Base payment impl) ──────────

    /**
     * @notice ERC-1271 signature validation, so Base USDC (FiatTokenV2_2) EIP-3009 /
     *         permit signatures from the owner still verify while the EOA is delegated
     *         here (USDC calls isValidSignature when `from` has code). Under 7702
     *         address(this) == the owner EOA, so this is the EOA's own signature check.
     *         Never reverts: malformed input returns 0xffffffff.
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

    // ─── View helpers ─────────────────────────────────────────────────────────

    function domainSeparator() external view returns (bytes32) { return _domainSeparator(); }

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

    // ─── Internal ─────────────────────────────────────────────────────────────

    /// @dev Hub-local SendParam: dstEid = Base, to = owner (never signer-supplied).
    ///      amountLD is overwritten by the composer. extraOptions mirrors the SDK's
    ///      empty type-3 options (0x0003); it is unused on the hub-local path.
    function _hubSendParam(address owner, uint256 minAmountLD, bytes32 referralCode)
        internal pure returns (SendParam memory p)
    {
        p.dstEid = HUB_EID;
        p.to = bytes32(uint256(uint160(owner)));
        p.amountLD = 0;
        p.minAmountLD = minAmountLD;
        p.extraOptions = hex"0003";
        p.composeMsg = "";
        p.oftCmd = referralCode == bytes32(0) ? bytes("") : abi.encode(referralCode);
    }

    /**
     * @dev Exact-amount approval, tolerant of tokens that revert on approve-to-
     *      nonzero-while-nonzero (reset to 0 first) and that return no boolean.
     *      Never sets an unlimited allowance.
     */
    function _setApproval(address token, address spender, uint256 target) internal {
        uint256 cur = IERC20(token).allowance(address(this), spender);
        if (cur == target) return;
        if (cur != 0) _safeApprove(token, spender, 0);
        if (target != 0) _safeApprove(token, spender, target);
    }

    function _safeApprove(address token, address spender, uint256 value) internal {
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20.approve.selector, spender, value)
        );
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert ApproveFailed();
    }

    function _domainSeparator() internal view returns (bytes32) {
        return keccak256(abi.encode(
            DOMAIN_TYPEHASH, keccak256(bytes(NAME)), keccak256(bytes(VERSION)),
            block.chainid, address(this)
        ));
    }

    function _recoverSigner(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) revert InvalidSignatureLength();
        bytes32 r; bytes32 s; uint8 v;
        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        if (v < 27) v += 27;
        if (v != 27 && v != 28) revert InvalidSignature();
        // reject high-s malleable signatures (same bound as the deployed impls)
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) revert InvalidSignature();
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

// ─── Interfaces (Zircuit VaultComposer, Sourcify-verified impl 0xfea5…b65c) ───

struct SendParam {
    uint32 dstEid;
    bytes32 to;
    uint256 amountLD;
    uint256 minAmountLD;
    bytes extraOptions;
    bytes composeMsg;
    bytes oftCmd;
}

struct MessagingFee {
    uint256 nativeFee;
    uint256 lzTokenFee;
}

struct MessagingReceipt {
    bytes32 guid;
    uint64 nonce;
    MessagingFee fee;
}

struct OFTReceipt {
    uint256 amountSentLD;
    uint256 amountReceivedLD;
}

struct ComposerWithdrawalQueueEntry {
    address initiator;
    uint256 shareAmount;
    SendParam sendParam;
    uint256 fee;
    uint256 txFee;
    address refundAddress;
    bool fulfilled;
    bool canceled;
}

interface IVaultComposer {
    function depositAndSend(uint256 underlyingAmount, SendParam memory sendParam, address refundAddress)
        external payable returns (MessagingReceipt memory receipt, OFTReceipt memory oftReceipt);
    function redeemAndSend(uint256 shareAmount, SendParam memory sendParam, address refundAddress) external payable;
    function cancelWithdrawal(uint256 id) external;
    function getWithdrawalQueueLength() external view returns (uint256);
    function getWithdrawalQueueEntry(uint256 index) external view returns (ComposerWithdrawalQueueEntry memory);
}

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function allowance(address owner, address spender) external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
}

interface IERC4626 {
    function asset() external view returns (address);
    function previewRedeem(uint256 shares) external view returns (uint256);
}
