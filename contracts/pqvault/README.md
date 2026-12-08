# Q402PQVault

A treasury vault that moves funds only when **two independent signatures** over the same operation are both valid:

1. **ECDSA (secp256k1)** from the vault's `ecdsaSigner`, the signature every Ethereum wallet uses today
2. **A hash-based one-time signature** (Winternitz, w = 16) whose public key is a leaf of a 1,024-leaf Merkle tree committed on chain as `pqRoot`

The hash-based layer relies only on keccak256 preimage resistance. If ECDSA is broken (for example by a large quantum computer), an attacker who recovers the ECDSA key still cannot move funds without the hash-based key, and the reverse also holds.

There is no owner, admin, upgrade path or pause. Anyone may submit a correctly signed operation and pay the gas; the Q402 relayer does this.

## Contract rules

- Each operation names the one-time key (`leaf`) it uses. The leaf must be `>= nextLeaf`, and `nextLeaf` becomes `leaf + 1`, so every lower leaf is dead for good. A signature that was exposed but never landed is abandoned by moving to a higher leaf.
- The top 16 leaves of each tree (`ROTATION_RESERVE`) can only be used by `rotateRoot`, which commits a fresh tree and increments `epoch`. A failed rotation attempt can be retried with another reserved leaf.
- The signed message binds operation type, chain id, vault address, token, recipient, amount, new root, epoch, leaf and deadline.
- ECDSA signatures must be 65 bytes, low-s, with v = 27 or 28.

## Signer rules (off chain, `scripts/pqvault/`)

One-time signatures are stateful. Breaking these rules weakens the hash-based layer:

- **Never sign two different messages with the same `(vault, epoch, leaf)`.** `openLedger()` reserves a leaf and flushes it to disk under an exclusive lock *before* any signature exists.
- **Use a fresh random `pkSeed` for every vault** (`newPkSeed()`); secret chain starts are derived from `skSeed`, `pkSeed`, chain id, epoch, leaf and chain index.
- Keep `skSeed` and the ECDSA key outside this public repository.
- Verify the vault's code and on-chain parameters before funding or signing; simulate before broadcasting.

## Verification

- `forge test --match-path contracts/test/Q402PQVault.t.sol`: forgery, replay, cross-vault and cross-chain replay, skipped and reused leaves, rotation reserve, reentrancy, non-standard tokens, and fuzzing
- `node scripts/pqvault/e2e-local.mjs` against `anvil`: the JS signer and the contract agree on real transactions
- `node scripts/pqvault/mainnet-demo.mjs <secretsDir> ...`: opt-in, step-by-step mainnet demo with a 0.01 BNB total cap

Gas on BNB Chain: create vault about 1.07M, withdraw about 0.39M to 0.44M.

## Deployments

BNB Chain (chain id 56), compiled with solc 0.8.20, optimizer 200 runs, evm london. Source verified on Sourcify (exact match).

| Contract | Address |
|---|---|
| Q402PQVaultFactory | [0x15e020bBca351CAe96229C218A406fB3DA453Efb](https://bscscan.com/address/0x15e020bBca351CAe96229C218A406fB3DA453Efb) |
| Demo vault | [0xD300F7feeD8d25fa44130829Ee775bD40845A93d](https://bscscan.com/address/0xD300F7feeD8d25fa44130829Ee775bD40845A93d) |

First hybrid (ECDSA + hash-based) withdrawal, one-time key #0: [0x00de72a7…23f1d9](https://bscscan.com/tx/0x00de72a786fec3369d19fa844333f640f099b810496978f30f3228190623f1d9)
