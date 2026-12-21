import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  broadcastLogout,
  clearToken,
  getToken,
  requestSessionFromPeers,
  setParkedAccounts,
  setToken,
  subscribeSession,
} from "./tokenStorage";

const CHANNEL_NAME = "etic-admin:session";
const KEY = "etic_admin_token";
const PARKED_KEY = "etic_admin_parked_accounts";

/** Stand-in for "another tab": a second BroadcastChannel on the same name. In a single test
 * realm two channels of the same name exchange messages (but never receive their own posts),
 * which is exactly the cross-tab relationship we rely on. */
function peerTab() {
  const chan = new BroadcastChannel(CHANNEL_NAME);
  const received: unknown[] = [];
  chan.onmessage = (e: MessageEvent) => received.push(e.data);
  return { chan, received };
}

/** BroadcastChannel delivery is a queued task with no ordering guarantee against timers: a
 * single macrotask is usually enough, but not on a loaded CI runner. Positive assertions
 * ("the message arrives") therefore poll with `vi.waitFor`; `flush` only serves negative ones
 * ("nothing arrives"), where a late delivery can never make the test fail spuriously. */
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  clearToken();
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  clearToken();
});

describe("tokenStorage cross-tab", () => {
  it("setToken mirrors to sessionStorage by default and broadcasts to peers", async () => {
    const peer = peerTab();
    setToken("tok-1");

    expect(getToken()).toBe("tok-1");
    expect(sessionStorage.getItem(KEY)).toBe("tok-1");
    expect(localStorage.getItem(KEY)).toBeNull();

    await vi.waitFor(() =>
      expect(peer.received).toContainEqual({ type: "token", token: "tok-1", persist: false }),
    );
    peer.chan.close();
  });

  it("persist:true stores in localStorage and carries the flag to peers", async () => {
    const peer = peerTab();
    setToken("tok-remember", { persist: true });

    expect(localStorage.getItem(KEY)).toBe("tok-remember");
    expect(sessionStorage.getItem(KEY)).toBeNull();

    await vi.waitFor(() =>
      expect(peer.received).toContainEqual({ type: "token", token: "tok-remember", persist: true }),
    );
    peer.chan.close();
  });

  it("adopts a token broadcast by a peer and notifies subscribers", async () => {
    const onToken = vi.fn();
    const onLogout = vi.fn();
    const unsub = subscribeSession({ onToken, onLogout });
    const peer = peerTab();

    peer.chan.postMessage({ type: "token", token: "from-peer", persist: false });

    await vi.waitFor(() => expect(onToken).toHaveBeenCalledWith("from-peer"));
    expect(getToken()).toBe("from-peer");
    expect(sessionStorage.getItem(KEY)).toBe("from-peer");
    expect(onLogout).not.toHaveBeenCalled();
    unsub();
    peer.chan.close();
  });

  it("adopts a remembered peer token into localStorage", async () => {
    const unsub = subscribeSession({ onToken: vi.fn(), onLogout: vi.fn() });
    const peer = peerTab();

    peer.chan.postMessage({ type: "token", token: "remembered", persist: true });

    await vi.waitFor(() => expect(getToken()).toBe("remembered"));
    expect(localStorage.getItem(KEY)).toBe("remembered");
    expect(sessionStorage.getItem(KEY)).toBeNull();
    unsub();
    peer.chan.close();
  });

  it("answers a peer's session request when it holds a token", async () => {
    // This tab is logged in (remembered).
    setToken("shared", { persist: true });
    // Ensure our channel is listening.
    const unsub = subscribeSession({ onToken: vi.fn(), onLogout: vi.fn() });
    const peer = peerTab();

    peer.chan.postMessage({ type: "request" });

    await vi.waitFor(() =>
      expect(peer.received).toContainEqual({ type: "token", token: "shared", persist: true }),
    );
    unsub();
    peer.chan.close();
  });

  it("stays silent to a request when it holds no token", async () => {
    const unsub = subscribeSession({ onToken: vi.fn(), onLogout: vi.fn() });
    const peer = peerTab();

    peer.chan.postMessage({ type: "request" });
    await flush();

    expect(peer.received).toHaveLength(0);
    unsub();
    peer.chan.close();
  });

  it("clears the token and notifies subscribers on a peer logout", async () => {
    setToken("tok-x");
    const onLogout = vi.fn();
    const unsub = subscribeSession({ onToken: vi.fn(), onLogout });
    const peer = peerTab();

    peer.chan.postMessage({ type: "logout" });

    await vi.waitFor(() => expect(onLogout).toHaveBeenCalledTimes(1));
    expect(getToken()).toBeNull();
    unsub();
    peer.chan.close();
  });

  it("requestSessionFromPeers broadcasts a request", async () => {
    const peer = peerTab();
    requestSessionFromPeers();
    await vi.waitFor(() => expect(peer.received).toContainEqual({ type: "request" }));
    peer.chan.close();
  });

  it("broadcastLogout broadcasts a logout without touching local storage itself", async () => {
    setToken("tok-y");
    const peer = peerTab();
    broadcastLogout();
    // broadcastLogout only signals peers; the local clear is the caller's job.
    await vi.waitFor(() => expect(peer.received).toContainEqual({ type: "logout" }));
    peer.chan.close();
  });

  it("keeps each parked account in the area of its own « Rester connecté », and shares the list", async () => {
    const account = (memberId: string, persist: boolean) => ({
      memberId,
      name: memberId,
      email: `${memberId}@example.org`,
      initials: "X",
      token: `tok-${memberId}`,
      persist,
    });
    const accounts = [account("court", false), account("long", true)];
    const peer = peerTab();
    setParkedAccounts(accounts);
    expect(JSON.parse(sessionStorage.getItem(PARKED_KEY)!)).toEqual([accounts[0]]);
    expect(JSON.parse(localStorage.getItem(PARKED_KEY)!)).toEqual([accounts[1]]);
    await vi.waitFor(() => expect(peer.received).toContainEqual({ type: "accounts", accounts }));

    // A tab holding its own token still asks for those it cannot read.
    peer.received.length = 0;
    const unsub = subscribeSession({ onToken: vi.fn(), onLogout: vi.fn() });
    peer.chan.postMessage({ type: "request-accounts" });
    await vi.waitFor(() => expect(peer.received).toEqual([{ type: "accounts", accounts }]));
    unsub();
    peer.chan.close();

    setParkedAccounts([]);
    expect(sessionStorage.getItem(PARKED_KEY)).toBeNull();
    expect(localStorage.getItem(PARKED_KEY)).toBeNull();
  });

  it("does not deliver a tab its own broadcast", async () => {
    const onToken = vi.fn();
    const unsub = subscribeSession({ onToken, onLogout: vi.fn() });
    setToken("self");
    await flush();
    expect(onToken).not.toHaveBeenCalled();
    unsub();
  });
});
