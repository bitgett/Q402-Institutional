import { describe, it, expect, vi, beforeEach } from "vitest";

// In-memory KV stand-in (same subset the migration + createAgenticWallet touch).
const store = new Map<string, unknown>();
const listStore = new Map<string, unknown[]>();

const mockKv = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  lpush: vi.fn(),
  ltrim: vi.fn(),
  lrange: vi.fn(),
}));

vi.mock("@vercel/kv", () => ({ kv: mockKv }));

import {
  createAgenticWallet,
  migrateCustodialWalletsToEoa,
  getAgenticWallet,
  decryptPrivateKey,
} from "@/app/lib/agentic-wallet";
import { _resetMasterKeyCacheForTesting } from "@/app/lib/keystore";

const PSEUDO = "email:1234567890";
const EOA = "0x2222222222222222222222222222222222222222";

beforeEach(() => {
  store.clear();
  listStore.clear();
  vi.clearAllMocks();
  process.env.KEY_ENCRYPTION_KEY = "0".repeat(64);
  _resetMasterKeyCacheForTesting();

  mockKv.get.mockImplementation((key: string) => Promise.resolve(store.get(key) ?? null));
  mockKv.set.mockImplementation((key: string, value: unknown, opts?: { nx?: boolean }) => {
    if (opts?.nx && store.has(key)) return Promise.resolve(null);
    store.set(key, value);
    return Promise.resolve("OK");
  });
  mockKv.del.mockImplementation((key: string) => {
    const had = store.delete(key);
    listStore.delete(key);
    return Promise.resolve(had ? 1 : 0);
  });
  mockKv.lpush.mockImplementation((key: string, value: unknown) => {
    const list = listStore.get(key) ?? [];
    list.unshift(value);
    listStore.set(key, list);
    return Promise.resolve(list.length);
  });
  mockKv.ltrim.mockImplementation((key: string, start: number, end: number) => {
    const list = listStore.get(key);
    if (!list) return Promise.resolve("OK");
    const last = end < 0 ? list.length + end : end;
    listStore.set(key, list.slice(start, last + 1));
    return Promise.resolve("OK");
  });
  mockKv.lrange.mockImplementation((key: string) => Promise.resolve(listStore.get(key) ?? []));
});

describe("migrateCustodialWalletsToEoa", () => {
  it("re-keys a custodial wallet into the EOA namespace, key still decrypts to the same PK", async () => {
    const created = await createAgenticWallet(PSEUDO);
    const walletId = created.address.toLowerCase();
    // Original PK decrypts under the pseudo-owner AAD.
    const pkBefore = decryptPrivateKey(created);

    const res = await migrateCustodialWalletsToEoa(PSEUDO, EOA);
    expect(res.ok).toBe(true);
    expect(res.migrated).toBe(1);

    // Source namespace fully removed.
    expect(store.has(`aw:${PSEUDO}:${walletId}`)).toBe(false);
    expect(store.has(`aw:list:${PSEUDO}`)).toBe(false);
    expect(store.has(`aw:default:${PSEUDO}`)).toBe(false);

    // Destination present, indexed, default set.
    const dest = await getAgenticWallet(EOA, walletId);
    expect(dest).not.toBeNull();
    expect(dest!.ownerAddr).toBe(EOA.toLowerCase());
    expect(store.get(`aw:list:${EOA.toLowerCase()}`)).toContain(walletId);
    expect(store.get(`aw:default:${EOA.toLowerCase()}`)).toBe(walletId);

    // Critically: the re-encrypted blob opens under the NEW owner AAD to the
    // SAME private key. If the AAD rebinding were wrong this would throw/differ.
    const pkAfter = decryptPrivateKey(dest!);
    expect(pkAfter).toBe(pkBefore);
  });

  it("is idempotent on re-run (no duplicate list entry, no double count)", async () => {
    const created = await createAgenticWallet(PSEUDO);
    const walletId = created.address.toLowerCase();

    const first = await migrateCustodialWalletsToEoa(PSEUDO, EOA);
    expect(first.migrated).toBe(1);

    const second = await migrateCustodialWalletsToEoa(PSEUDO, EOA);
    expect(second.ok).toBe(true);
    expect(second.migrated).toBe(0); // source already drained

    expect(store.get(`aw:list:${EOA.toLowerCase()}`)).toEqual([walletId]);
  });

  it("merges into an EOA that already owns wallets without clobbering", async () => {
    const existing = await createAgenticWallet(EOA);
    const custodial = await createAgenticWallet(PSEUDO);

    const res = await migrateCustodialWalletsToEoa(PSEUDO, EOA);
    expect(res.migrated).toBe(1);

    const list = store.get(`aw:list:${EOA.toLowerCase()}`) as string[];
    expect(list).toContain(existing.address.toLowerCase());
    expect(list).toContain(custodial.address.toLowerCase());
    expect(list.length).toBe(2);
    // The EOA's pre-existing default is preserved (not overwritten).
    expect(store.get(`aw:default:${EOA.toLowerCase()}`)).toBe(existing.address.toLowerCase());
  });

  it("refuses a non-pseudo source owner or a non-hex destination", async () => {
    const notPseudo = await migrateCustodialWalletsToEoa(
      "0x1111111111111111111111111111111111111111",
      EOA,
    );
    expect(notPseudo.ok).toBe(false);
    expect(notPseudo.migrated).toBe(0);

    const badDest = await migrateCustodialWalletsToEoa(PSEUDO, "not-an-address");
    expect(badDest.ok).toBe(false);
    expect(badDest.migrated).toBe(0);
  });

  it("no-ops cleanly when the pseudo owner has no wallets", async () => {
    const res = await migrateCustodialWalletsToEoa(PSEUDO, EOA);
    expect(res.ok).toBe(true);
    expect(res.migrated).toBe(0);
  });

  it("persists dest list membership BEFORE deleting the source (crash-safety ordering)", async () => {
    const created = await createAgenticWallet(PSEUDO);
    const walletId = created.address.toLowerCase();
    const destListKey = `aw:list:${EOA.toLowerCase()}`;
    const sourceRecordKey = `aw:${PSEUDO}:${walletId}`;

    // Record the order of the two operations that must not be inverted: if the
    // source record is deleted before the dest is in the list, a crash strands
    // the key (present but unreachable via list-membership checks).
    const order: string[] = [];
    const realSet = mockKv.set.getMockImplementation()!;
    const realDel = mockKv.del.getMockImplementation()!;
    mockKv.set.mockImplementation((key: string, value: unknown, opts?: { nx?: boolean }) => {
      if (key === destListKey) order.push("dest-list-set");
      return realSet(key, value, opts);
    });
    mockKv.del.mockImplementation((key: string) => {
      if (key === sourceRecordKey) order.push("source-record-del");
      return realDel(key);
    });

    await migrateCustodialWalletsToEoa(PSEUDO, EOA);

    const listIdx = order.indexOf("dest-list-set");
    const delIdx = order.indexOf("source-record-del");
    expect(listIdx).toBeGreaterThanOrEqual(0);
    expect(delIdx).toBeGreaterThanOrEqual(0);
    expect(listIdx).toBeLessThan(delIdx);
  });
});
