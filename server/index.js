require("dotenv").config();
const express = require("express");
const cors = require("cors");
const path = require("path");
const { ethers } = require("ethers");
const { paymentMiddleware } = require("x402-express");
const { createAbuseSentinel } = require("./services/abuseSentinel");
const { createAbuseStore } = require("./services/abuseStore");

const app = express();
app.use(cors());
app.use(cors({ origin: "*" }));
app.use(express.json());

const RPC_URL = process.env.BASE_RPC_URL;
const FACILITATOR_PRIVATE_KEY = process.env.FACILITATOR_PRIVATE_KEY;
const CONTRACT_ADDRESS = process.env.CONTRACT_ADDRESS;
const PAYMENT_RECEIVER = process.env.PAYMENT_RECEIVER;
const PORT = process.env.PORT || 3001;
const GOOGLE_SAFE_BROWSING_API_KEY = process.env.GOOGLE_SAFE_BROWSING_API_KEY;
const ABUSE_AUDIT_LOG_PATH =
  process.env.ABUSE_AUDIT_LOG_PATH ||
  path.join(__dirname, "data", "abuse-audit.jsonl");

const facilitatorObj = { url: "https://x402.org/facilitator" };
const abuseStore = createAbuseStore({ auditLogPath: ABUSE_AUDIT_LOG_PATH });
const abuseSentinel = createAbuseSentinel({
  googleSafeBrowsingApiKey: GOOGLE_SAFE_BROWSING_API_KEY,
});

const provider = new ethers.JsonRpcProvider(RPC_URL);

let facilitatorWallet = null;
if (FACILITATOR_PRIVATE_KEY) {
  facilitatorWallet = new ethers.Wallet(FACILITATOR_PRIVATE_KEY, provider);
}

const URL_SHORTENER_ABI = [
  "function storeShortUrl(bytes6 code, string calldata longUrl) external",
  "function resolve(bytes6 code) external view returns (string)",
];

const writeContract =
  facilitatorWallet && CONTRACT_ADDRESS
    ? new ethers.Contract(
        CONTRACT_ADDRESS,
        URL_SHORTENER_ABI,
        facilitatorWallet
      )
    : null;

const readContract =
  provider && CONTRACT_ADDRESS
    ? new ethers.Contract(CONTRACT_ADDRESS, URL_SHORTENER_ABI, provider)
    : null;

const alphabet =
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

function genCode() {
  return Array.from({ length: 6 }, () => {
    return alphabet[Math.floor(Math.random() * alphabet.length)];
  }).join("");
}

function toBytes6(str) {
  const buf = Buffer.alloc(6);
  buf.fill(0);
  Buffer.from(str, "utf8").copy(buf, 0, 0, 6);
  return "0x" + buf.toString("hex");
}

function summarizeFindings(findings) {
  if (!findings.length) return "No abuse signals detected.";
  return findings
    .map((finding) => `${finding.code}: ${finding.message}`)
    .join("; ");
}

async function abuseGate(req, res, next) {
  const { longUrl } = req.body || {};
  const inspection = await abuseSentinel.inspectUrl(longUrl);
  req.abuseInspection = inspection;

  abuseStore.appendAudit({
    agentName: "abuse_sentinel",
    action: "inspect_link_creation",
    decision: inspection.decision,
    destinationUrl: inspection.normalizedUrl || longUrl || null,
    reason: summarizeFindings(inspection.findings),
    findings: inspection.findings,
    checks: inspection.checks,
  });

  if (inspection.decision === "block") {
    return res.status(422).json({
      ok: false,
      code: "abuse_blocked",
      error: "This destination was blocked by Abuse Sentinel.",
      findings: inspection.findings,
    });
  }

  if (inspection.decision === "review") {
    return res.status(409).json({
      ok: false,
      code: "requires_review",
      error: "This destination needs manual review before it can go live.",
      findings: inspection.findings,
    });
  }

  return next();
}

app.post("/shorten", abuseGate);

// paymentMiddleware(payTo, routes, facilitator, meta)
app.use(
  paymentMiddleware(
    PAYMENT_RECEIVER,
    {
      "POST /shorten": {
        price: "$0.001",
        network: "base-sepolia",
      },
    },
    facilitatorObj
  )
);

app.post("/shorten", async (req, res) => {
  const longUrl = req.abuseInspection?.normalizedUrl || req.body.longUrl;

  if (!longUrl) {
    return res.status(400).json({ error: "longUrl is required" });
  }

  try {
    // 1. Generate new code
    let code = genCode();
    let codeBytes = toBytes6(code);

    // 2. Ensure unique on-chain
    const existing = await readContract.resolve(codeBytes);
    if (existing && existing.length > 0) {
      return res.status(500).json({ error: "collision, try again" });
    }

    // 3. Write to smart contract
    const tx = await writeContract.storeShortUrl(codeBytes, longUrl);
    const receipt = await tx.wait();

    // 4. Respond to client
    return res.status(200).json({
      ok: true,
      shortCode: code,
      shortUrl: `https://x402.url/${code}`,
      txHash: tx.hash,
      abuse: {
        decision: req.abuseInspection?.decision || "allow",
        reason: summarizeFindings(req.abuseInspection?.findings || []),
      },
    });
  } catch (err) {
    console.error("Shorten error:", err);
    res.status(500).json({ error: err.message });
  }
});

app.get("/:code", async (req, res) => {
  try {
    const code = req.params.code;

    if (!code || code.length > 6) {
      return res.status(400).send("Invalid code");
    }

    const quarantine = abuseStore.getQuarantine(code);
    if (quarantine) {
      return res.status(410).send("This short link has been quarantined.");
    }

    const longUrl = await readContract.resolve(toBytes6(code));

    if (!longUrl || longUrl.length === 0) {
      return res.status(404).send("Not found");
    }

    const inspection = await abuseSentinel.inspectUrl(longUrl);
    if (inspection.decision === "block") {
      abuseStore.appendAudit({
        agentName: "abuse_sentinel",
        action: "quarantine_code",
        decision: inspection.decision,
        shortCode: code,
        destinationUrl: inspection.normalizedUrl || longUrl,
        reason: summarizeFindings(inspection.findings),
        findings: inspection.findings,
        checks: inspection.checks,
      });

      return res.status(410).send("This short link has been quarantined.");
    }

    if (inspection.decision === "review") {
      abuseStore.appendAudit({
        agentName: "abuse_sentinel",
        action: "flag_code_for_review",
        decision: inspection.decision,
        shortCode: code,
        destinationUrl: inspection.normalizedUrl || longUrl,
        reason: summarizeFindings(inspection.findings),
        findings: inspection.findings,
        checks: inspection.checks,
      });
    }

    return res.redirect(302, longUrl);
  } catch (err) {
    console.error("GET /:code error:", err);
    return res.status(500).send("Server error");
  }
});

app.get("/", (req, res) => {
  return res.json({
    message: "x402 URL Shortener Live!",
    abuseSentinel: {
      enabled: true,
      safeBrowsingConfigured: Boolean(GOOGLE_SAFE_BROWSING_API_KEY),
      redirectCheckEnabled: process.env.ABUSE_REDIRECT_CHECK_ENABLED === "true",
    },
  });
});

// ---------- START SERVER ----------
app.listen(PORT, () => {
  console.log(`🚀 x402 backend running on http://localhost:${PORT}`);
});
