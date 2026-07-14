const net = require("net");

const BLOCK_DECISION = "block";
const ALLOW_DECISION = "allow";
const REVIEW_DECISION = "review";

const EXECUTABLE_EXTENSIONS = new Set([
  ".apk",
  ".bat",
  ".cmd",
  ".com",
  ".dll",
  ".dmg",
  ".exe",
  ".jar",
  ".js",
  ".msi",
  ".scr",
  ".vbs",
]);

const SUSPICIOUS_HOST_TERMS = [
  "phishing",
  "malware",
  "credential",
  "airdrop-claim",
  "wallet-drain",
];

function normalizeUrl(value) {
  if (typeof value !== "string") {
    throw new Error("URL must be a string");
  }

  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("URL is required");
  }

  const withProtocol = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  const parsed = new URL(withProtocol);

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http and https URLs are supported");
  }

  return parsed.toString();
}

function isPrivateIPv4(hostname) {
  const parts = hostname.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) {
    return false;
  }

  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    a === 0
  );
}

function isBlockedHost(hostname) {
  const host = hostname.toLowerCase();
  const ipVersion = net.isIP(host);

  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (ipVersion === 4 && isPrivateIPv4(host)) return true;
  if (ipVersion === 6 && (host === "::1" || host.startsWith("fc") || host.startsWith("fd"))) {
    return true;
  }

  return false;
}

function getPathExtension(url) {
  const pathname = new URL(url).pathname.toLowerCase();
  const dotIndex = pathname.lastIndexOf(".");
  return dotIndex === -1 ? "" : pathname.slice(dotIndex);
}

function addFinding(findings, severity, code, message, detail) {
  findings.push({ severity, code, message, detail });
}

function evaluateStaticRules(url, findings) {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();

  if (parsed.username || parsed.password) {
    addFinding(
      findings,
      "high",
      "embedded_credentials",
      "URL contains embedded credentials",
      "Credentials in a URL are commonly used to hide the real destination."
    );
  }

  if (isBlockedHost(host)) {
    addFinding(
      findings,
      "high",
      "blocked_host",
      "URL points to a private or local network host",
      host
    );
  }

  if (url.length > 4096) {
    addFinding(
      findings,
      "high",
      "url_too_long",
      "URL exceeds the maximum accepted length",
      `${url.length} characters`
    );
  }

  const extension = getPathExtension(url);
  if (EXECUTABLE_EXTENSIONS.has(extension)) {
    addFinding(
      findings,
      "high",
      "executable_download",
      "URL appears to point directly to an executable file",
      extension
    );
  }

  const suspiciousTerm = SUSPICIOUS_HOST_TERMS.find((term) => host.includes(term));
  if (suspiciousTerm) {
    addFinding(
      findings,
      "medium",
      "suspicious_host_term",
      "Destination hostname contains a suspicious term",
      suspiciousTerm
    );
  }
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveRedirectChain(url, options = {}) {
  const {
    fetchImpl = global.fetch,
    maxRedirects = 5,
    timeoutMs = 5000,
  } = options;

  if (!fetchImpl) {
    return {
      skipped: true,
      reason: "fetch_unavailable",
      chain: [url],
    };
  }

  const chain = [url];
  let currentUrl = url;

  for (let hop = 0; hop < maxRedirects; hop += 1) {
    const parsed = new URL(currentUrl);
    if (isBlockedHost(parsed.hostname)) {
      return { chain, blockedHost: parsed.hostname };
    }

    let response;
    try {
      response = await fetchWithTimeout(
        fetchImpl,
        currentUrl,
        {
          method: "HEAD",
          redirect: "manual",
          headers: { "user-agent": "x402-abuse-sentinel/1.0" },
        },
        timeoutMs
      );
    } catch (err) {
      return {
        chain,
        warning: "redirect_check_failed",
        reason: err.name === "AbortError" ? "timeout" : err.message,
      };
    }

    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return { chain, finalStatus: response.status };
    }

    const location = response.headers.get("location");
    if (!location) {
      return { chain, finalStatus: response.status };
    }

    currentUrl = new URL(location, currentUrl).toString();
    chain.push(currentUrl);
  }

  return {
    chain,
    warning: "redirect_limit_reached",
    reason: `Stopped after ${maxRedirects} redirects`,
  };
}

async function checkGoogleSafeBrowsing(url, options = {}) {
  const {
    apiKey,
    fetchImpl = global.fetch,
    timeoutMs = 5000,
  } = options;

  if (!apiKey) {
    return { skipped: true, reason: "GOOGLE_SAFE_BROWSING_API_KEY not configured" };
  }

  const endpoint = `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${apiKey}`;
  const body = {
    client: {
      clientId: "x402-url-shortener",
      clientVersion: "1.0.0",
    },
    threatInfo: {
      threatTypes: [
        "MALWARE",
        "SOCIAL_ENGINEERING",
        "UNWANTED_SOFTWARE",
        "POTENTIALLY_HARMFUL_APPLICATION",
      ],
      platformTypes: ["ANY_PLATFORM"],
      threatEntryTypes: ["URL"],
      threatEntries: [{ url }],
    },
  };

  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      endpoint,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      timeoutMs
    );

    if (!response.ok) {
      return {
        skipped: true,
        reason: `Safe Browsing returned HTTP ${response.status}`,
      };
    }

    const payload = await response.json();
    return {
      matches: payload.matches || [],
    };
  } catch (err) {
    return {
      skipped: true,
      reason: err.name === "AbortError" ? "Safe Browsing timeout" : err.message,
    };
  }
}

function decide(findings) {
  if (findings.some((finding) => finding.severity === "high")) return BLOCK_DECISION;
  if (findings.some((finding) => finding.severity === "medium")) return REVIEW_DECISION;
  return ALLOW_DECISION;
}

function createAbuseSentinel(options = {}) {
  const {
    googleSafeBrowsingApiKey,
    fetchImpl = global.fetch,
    redirectCheckEnabled = process.env.ABUSE_REDIRECT_CHECK_ENABLED === "true",
    safeBrowsingFailClosed = process.env.ABUSE_SAFE_BROWSING_FAIL_CLOSED === "true",
  } = options;

  async function inspectUrl(inputUrl) {
    const findings = [];
    let normalizedUrl;

    try {
      normalizedUrl = normalizeUrl(inputUrl);
    } catch (err) {
      addFinding(findings, "high", "invalid_url", err.message);
      return {
        decision: BLOCK_DECISION,
        normalizedUrl: null,
        findings,
        checks: {},
      };
    }

    evaluateStaticRules(normalizedUrl, findings);

    let redirectCheck = { skipped: true, reason: "ABUSE_REDIRECT_CHECK_ENABLED is not true" };
    if (redirectCheckEnabled) {
      redirectCheck = await resolveRedirectChain(normalizedUrl, { fetchImpl });
      if (redirectCheck.blockedHost) {
        addFinding(
          findings,
          "high",
          "redirects_to_blocked_host",
          "Redirect chain reaches a private or local network host",
          redirectCheck.blockedHost
        );
      }
      if (redirectCheck.warning === "redirect_limit_reached") {
        addFinding(
          findings,
          "medium",
          "redirect_limit_reached",
          "Redirect chain exceeded the configured inspection limit",
          redirectCheck.reason
        );
      }
    }

    const safeBrowsing = await checkGoogleSafeBrowsing(normalizedUrl, {
      apiKey: googleSafeBrowsingApiKey,
      fetchImpl,
    });

    if (safeBrowsing.matches?.length) {
      addFinding(
        findings,
        "high",
        "safe_browsing_match",
        "Google Safe Browsing flagged this URL",
        safeBrowsing.matches.map((match) => match.threatType).join(", ")
      );
    }

    if (safeBrowsing.skipped && safeBrowsingFailClosed) {
      addFinding(
        findings,
        "high",
        "safe_browsing_unavailable",
        "Safe Browsing could not complete and fail-closed mode is enabled",
        safeBrowsing.reason
      );
    }

    return {
      decision: decide(findings),
      normalizedUrl,
      findings,
      checks: {
        redirectCheck,
        safeBrowsing,
      },
    };
  }

  return {
    inspectUrl,
  };
}

module.exports = {
  ALLOW_DECISION,
  BLOCK_DECISION,
  REVIEW_DECISION,
  createAbuseSentinel,
  isBlockedHost,
  normalizeUrl,
  resolveRedirectChain,
};
