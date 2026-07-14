const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  createAbuseSentinel,
  isBlockedHost,
  normalizeUrl,
} = require("../services/abuseSentinel");
const { createAbuseStore } = require("../services/abuseStore");

test("normalizes URLs by adding https when protocol is missing", () => {
  assert.equal(normalizeUrl("example.com/path"), "https://example.com/path");
});

test("detects private and local hosts", () => {
  assert.equal(isBlockedHost("localhost"), true);
  assert.equal(isBlockedHost("127.0.0.1"), true);
  assert.equal(isBlockedHost("192.168.1.10"), true);
  assert.equal(isBlockedHost("example.com"), false);
});

test("blocks private network destinations", async () => {
  const sentinel = createAbuseSentinel();
  const result = await sentinel.inspectUrl("http://127.0.0.1/admin");

  assert.equal(result.decision, "block");
  assert.equal(result.findings[0].code, "blocked_host");
});

test("blocks direct executable downloads", async () => {
  const sentinel = createAbuseSentinel();
  const result = await sentinel.inspectUrl("https://example.com/download.exe");

  assert.equal(result.decision, "block");
  assert.ok(result.findings.some((finding) => finding.code === "executable_download"));
});

test("marks suspicious host terms for review instead of auto-quarantine", async () => {
  const sentinel = createAbuseSentinel();
  const result = await sentinel.inspectUrl("https://wallet-drain-demo.example");

  assert.equal(result.decision, "review");
  assert.ok(result.findings.some((finding) => finding.code === "suspicious_host_term"));
});

test("blocks Google Safe Browsing matches when configured", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      matches: [{ threatType: "SOCIAL_ENGINEERING" }],
    }),
  });
  const sentinel = createAbuseSentinel({
    googleSafeBrowsingApiKey: "test-key",
    fetchImpl,
  });

  const result = await sentinel.inspectUrl("https://example.com");

  assert.equal(result.decision, "block");
  assert.ok(result.findings.some((finding) => finding.code === "safe_browsing_match"));
});

test("persists quarantine decisions from audit log", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "x402-abuse-"));
  const auditLogPath = path.join(tempDir, "audit.jsonl");

  const store = createAbuseStore({ auditLogPath });
  store.appendAudit({
    agentName: "abuse_sentinel",
    action: "quarantine_code",
    shortCode: "abc123",
    reason: "test quarantine",
  });

  const reloadedStore = createAbuseStore({ auditLogPath });
  assert.equal(reloadedStore.getQuarantine("abc123").reason, "test quarantine");
});
