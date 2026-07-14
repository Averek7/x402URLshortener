import { useMemo, useState } from "react";
import axios from "axios";
import { withPaymentInterceptor } from "x402-axios";
import { createWalletClient, custom } from "viem";
import { baseSepolia } from "viem/chains";

const aiAddOns = [
  {
    title: "Intent-aware campaign agent",
    body: "Suggests branded slugs, UTM tags, and expiry policies from a plain-English campaign brief.",
  },
  {
    title: "Autonomous abuse sentinel",
    body: "Scores destination risk, watches redirect behavior, and can quarantine suspicious links before they spread.",
  },
  {
    title: "Conversion analyst agent",
    body: "Summarizes click trends, detects anomalies, and recommends audience-specific landing page variants.",
  },
  {
    title: "Policy and compliance copilot",
    body: "Checks URLs against internal rules, jurisdictional constraints, allowlists, and brand safety guidance.",
  },
];

const productionSignals = [
  "x402 paid creation",
  "Base Sepolia settlement",
  "On-chain resolution",
  "Wallet-gated writes",
];

function formatAddress(address) {
  if (!address) return "";
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function getExplorerUrl(txHash) {
  return `https://sepolia.basescan.org/tx/${txHash}`;
}

function normalizeUrl(value) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export default function ShortenWithPayment() {
  const [walletClient, setWalletClient] = useState(null);
  const [walletAddress, setWalletAddress] = useState(null);
  const [longUrl, setLongUrl] = useState("");
  const [status, setStatus] = useState({
    tone: "neutral",
    message: "Connect a wallet to create a paid, verifiable short link.",
  });
  const [result, setResult] = useState(null);
  const [copied, setCopied] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isShortening, setIsShortening] = useState(false);

  const serverUrl = process.env.NEXT_PUBLIC_SERVER_URL || "";
  const normalizedPreview = useMemo(() => normalizeUrl(longUrl), [longUrl]);

  const setNeutral = (message) => setStatus({ tone: "neutral", message });
  const setSuccess = (message) => setStatus({ tone: "success", message });
  const setError = (message) => setStatus({ tone: "error", message });

  const handleConnectWallet = async () => {
    if (!window.ethereum) {
      setError("MetaMask is required to approve x402 payments.");
      return;
    }

    try {
      setIsConnecting(true);
      setNeutral("Opening wallet approval...");

      const [account] = await window.ethereum.request({
        method: "eth_requestAccounts",
      });

      const client = createWalletClient({
        account,
        chain: baseSepolia,
        transport: custom(window.ethereum),
      });
      const [address] = await client.getAddresses();

      setWalletClient(client);
      setWalletAddress(address);
      setSuccess("Wallet connected. You can create a short link now.");
    } catch (err) {
      console.error(err);
      setError(`Wallet connection failed: ${err.message}`);
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDisconnect = () => {
    setWalletClient(null);
    setWalletAddress(null);
    setResult(null);
    setNeutral("Wallet disconnected. Connect again to create another link.");
  };

  const handleCopy = async () => {
    if (!result?.shortUrl) return;

    try {
      await navigator.clipboard.writeText(result.shortUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      console.error(err);
      setError("Could not copy automatically. Select the link and copy it manually.");
    }
  };

  const handleShorten = async (event) => {
    event.preventDefault();

    if (!normalizedPreview) {
      setError("Enter a destination URL first.");
      return;
    }

    try {
      new URL(normalizedPreview);
    } catch {
      setError("Enter a valid URL, for example https://example.com/report.");
      return;
    }

    if (!walletClient) {
      setError("Connect your wallet before creating a paid short URL.");
      return;
    }

    if (!serverUrl) {
      setError("NEXT_PUBLIC_SERVER_URL is not configured for the frontend.");
      return;
    }

    try {
      setIsShortening(true);
      setNeutral("Payment requested. Confirm in your wallet to continue...");

      const client = withPaymentInterceptor(
        axios.create({ baseURL: serverUrl }),
        walletClient
      );

      const response = await client.post("/shorten", { longUrl: normalizedPreview });
      setResult(response.data);
      setSuccess("Short URL created and anchored on-chain.");
    } catch (err) {
      console.error(err);
      setError(`Creation failed: ${err.response?.data?.error || err.message}`);
    } finally {
      setIsShortening(false);
    }
  };

  return (
    <div className="product-frame">
      <header className="topbar" aria-label="Application header">
        <div className="brand-mark" aria-hidden="true">
          x402
        </div>
        <div>
          <p className="eyebrow">On-chain URL infrastructure</p>
          <h1>x402 LinkOps</h1>
        </div>
        <div className="wallet-card">
          <span className={`wallet-dot ${walletAddress ? "connected" : ""}`} />
          <span>{walletAddress ? formatAddress(walletAddress) : "Wallet not connected"}</span>
          {walletAddress ? (
            <button className="ghost-button compact" onClick={handleDisconnect} type="button">
              Disconnect
            </button>
          ) : (
            <button
              className="primary-button compact"
              disabled={isConnecting}
              onClick={handleConnectWallet}
              type="button"
            >
              {isConnecting ? "Connecting..." : "Connect"}
            </button>
          )}
        </div>
      </header>

      <section className="workspace-grid">
        <div className="shortener-panel">
          <div className="panel-heading">
            <p className="eyebrow">Create link</p>
            <h2>Paid short URLs with verifiable settlement</h2>
            <p>
              Turn a destination into a permanent short URL, collect an x402
              payment, and store the mapping through the Base Sepolia contract.
            </p>
          </div>

          <form className="shorten-form" onSubmit={handleShorten}>
            <label htmlFor="longUrl">Destination URL</label>
            <div className="url-input-row">
              <input
                id="longUrl"
                value={longUrl}
                onChange={(event) => setLongUrl(event.target.value)}
                placeholder="https://example.com/product-launch"
                spellCheck="false"
              />
              <button className="primary-button" disabled={isShortening} type="submit">
                {isShortening ? "Creating..." : "Shorten"}
              </button>
            </div>
            <p className="input-hint">
              {normalizedPreview || "Paste any https URL. Missing protocol is added automatically."}
            </p>
          </form>

          <div className={`status-strip ${status.tone}`} role="status">
            <span />
            <p>{status.message}</p>
          </div>

          {result && (
            <div className="result-panel">
              <div>
                <p className="eyebrow">Ready to share</p>
                <a href={result.shortUrl} target="_blank" rel="noopener noreferrer">
                  {result.shortUrl}
                </a>
              </div>
              <div className="result-actions">
                <button className="secondary-button" onClick={handleCopy} type="button">
                  {copied ? "Copied" : "Copy"}
                </button>
                {result.txHash && (
                  <a
                    className="secondary-button"
                    href={getExplorerUrl(result.txHash)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Explorer
                  </a>
                )}
              </div>
            </div>
          )}

          <div className="signal-grid">
            {productionSignals.map((signal) => (
              <div className="signal-card" key={signal}>
                <span />
                <p>{signal}</p>
              </div>
            ))}
          </div>
        </div>

        <aside className="ops-panel" aria-label="Production readiness overview">
          <div className="ops-visual" aria-hidden="true">
            <div className="node main-node">Pay</div>
            <div className="node node-a">x402</div>
            <div className="node node-b">Chain</div>
            <div className="node node-c">Redirect</div>
          </div>

          <div className="metric-row">
            <div>
              <span>Price</span>
              <strong>$0.001</strong>
            </div>
            <div>
              <span>Network</span>
              <strong>Base Sepolia</strong>
            </div>
            <div>
              <span>Code size</span>
              <strong>6 chars</strong>
            </div>
          </div>

          <div className="ai-panel">
            <div className="panel-heading compact-heading">
              <p className="eyebrow">Agentic AI add-ups</p>
              <h2>Next production layer</h2>
            </div>
            <div className="ai-list">
              {aiAddOns.map((item) => (
                <article key={item.title}>
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </article>
              ))}
            </div>
          </div>
        </aside>
      </section>
    </div>
  );
}
