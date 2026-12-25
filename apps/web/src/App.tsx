import { useEffect, useState } from "react";
import {
  Activity, Blocks, Braces, CheckCircle2, Code2, Command,
  ExternalLink, FileJson, GitBranch, LayoutDashboard, Menu,
  Play, RefreshCw, Server, Settings, ShieldCheck, Terminal, Globe,
  X, Zap
} from "lucide-react";

type Page = "Overview" | "Tools Directory" | "JSON Cleaner" | "DNS Lookup" | "Hash Generator" | "API Docs";

export default function App() {
  const [page, setPage] = useState<Page>("Overview");
  const [apiOnline, setApiOnline] = useState(false);
  const [tools, setTools] = useState<any[]>([]);
  const [input, setInput] = useState('{"name":"MAHFAL","platform":"Tools"}');
  const [operation, setOperation] = useState("pretty");
  const [output, setOutput] = useState("");
  const [loading, setLoading] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [domain, setDomain] = useState("google.com");
  const [dnsRecords, setDnsRecords] = useState<string[]>(["A", "AAAA", "MX", "NS", "TXT", "SOA"]);
  const [dnsOutput, setDnsOutput] = useState("");
  const [dnsLoading, setDnsLoading] = useState(false);
  const [hashInput, setHashInput] = useState("MAHFAL Tools");
  const [hashAlgorithm, setHashAlgorithm] = useState("sha256");
  const [hashOutput, setHashOutput] = useState("");
  const [hashLoading, setHashLoading] = useState(false);

  async function checkAPI() {
    try {
      const response = await fetch("/health");
      setApiOnline(response.ok);
    } catch {
      setApiOnline(false);
    }
  }

  async function loadTools() {
    try {
      const response = await fetch("/api/tools");
      if (response.ok) {
        const data = await response.json();
        setTools(data.tools ?? []);
      }
    } catch {
      setTools([]);
    }
  }

  useEffect(() => {
    checkAPI();
    loadTools();
    const timer = setInterval(checkAPI, 10000);
    return () => clearInterval(timer);
  }, []);

  async function runCleaner() {
    setLoading(true);
    setOutput("");
    try {
      const response = await fetch("/api/tools/json-cleaner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: input, operation })
      });
      const data = await response.json();
      setOutput(JSON.stringify(data, null, 2));
    } catch {
      setOutput("Unable to connect to the API. Make sure the backend is running on port 8787.");
    } finally {
      setLoading(false);
    }
  }


  async function runDnsLookup() {
    setDnsLoading(true);
    setDnsOutput("");

    try {
      const response = await fetch("/api/tools/dns-lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain,
          records: dnsRecords
        })
      });

      const data = await response.json();
      setDnsOutput(JSON.stringify(data, null, 2));
    } catch {
      setDnsOutput("Unable to connect to the DNS Lookup API.");
    } finally {
      setDnsLoading(false);
    }
  }

  async function runHashGenerator() {
    setHashLoading(true);
    setHashOutput("");

    try {
      const response = await fetch("/api/tools/hash-generator", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          data: hashInput,
          algorithm: hashAlgorithm
        })
      });

      const data = await response.json();
      setHashOutput(JSON.stringify(data, null, 2));
    } catch {
      setHashOutput("Unable to connect to the Hash Generator API.");
    } finally {
      setHashLoading(false);
    }
  }

  const navItems = [
    { name: "Overview" as Page, icon: LayoutDashboard },
    { name: "Tools Directory" as Page, icon: Blocks },
    { name: "JSON Cleaner" as Page, icon: FileJson },
    { name: "DNS Lookup" as Page, icon: Globe },
    { name: "Hash Generator" as Page, icon: ShieldCheck },
    { name: "API Docs" as Page, icon: Code2 }
  ];

  useEffect(() => {
    const validPages: Page[] = [
      "Overview",
      "Tools Directory",
      "JSON Cleaner",
      "DNS Lookup",
      "Hash Generator",
      "API Docs"
    ];

    window.history.replaceState(
      { ...window.history.state, mahfalPage: page },
      "",
      window.location.href
    );

    function handleBack(event: PopStateEvent) {
      const previousPage = event.state?.mahfalPage;
      setPage(
        validPages.includes(previousPage)
          ? previousPage
          : "Overview"
      );
      setMobileOpen(false);
    }

    window.addEventListener("popstate", handleBack);

    return () => {
      window.removeEventListener("popstate", handleBack);
    };
  }, []);

  function navigate(name: Page) {
    if (name !== page) {
      window.history.pushState(
        { ...window.history.state, mahfalPage: name },
        "",
        window.location.href
      );
      setPage(name);
    }
    setMobileOpen(false);
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileOpen ? "mobile-open" : ""}`}>
        <div className="brand">
          <div className="brand-icon"><Command size={23} /></div>
          <div><strong>MAHFAL<span>TOOLS</span></strong><small>DEVELOPER PLATFORM</small></div>
          <button className="mobile-close" onClick={() => setMobileOpen(false)}><X /></button>
        </div>

        <div className="workspace-label">WORKSPACE</div>
        <nav>
          {navItems.map(item => {
            const Icon = item.icon;
            return (
              <button key={item.name} onClick={() => navigate(item.name)}
                className={`nav-item ${page === item.name ? "active" : ""}`}>
                <Icon size={18} /><span>{item.name}</span>
                {item.name === "Tools Directory" && <span className="nav-count">{tools.length}</span>}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-status">
            <span className={`status-dot ${apiOnline ? "online" : "offline"}`} />
            <div><strong>API STATUS</strong><small>{apiOnline ? "Connected" : "Disconnected"}</small></div>
          </div>
          <a className="github-link" href="https://github.com/Mahmoudfalalu/mahfal-tools" target="_blank" rel="noreferrer">
            <GitBranch size={17} /> GitHub Repository <ExternalLink size={13} />
          </a>
          <div className="version">MAHFAL TOOLS · v0.1.0</div>
        </div>
      </aside>

      {mobileOpen && <div className="backdrop" onClick={() => setMobileOpen(false)} />}

      <main className="main-area">
        <header className="topbar">
          <button className="menu-button" onClick={() => setMobileOpen(true)}><Menu /></button>
          <div className="breadcrumb">Workspace <span>/</span> <strong>{page}</strong></div>
          <div className="topbar-right">
            <div className="connection"><span className={`status-dot ${apiOnline ? "online" : "offline"}`} />{apiOnline ? "API Online" : "API Offline"}</div>
            <button className="icon-button" title="Refresh status" onClick={() => {checkAPI(); loadTools();}}><RefreshCw size={17} /></button>
            <div className="avatar">M</div>
          </div>
        </header>

        <div className="content">
          {page === "Overview" && (
            <>
              <div className="welcome-row">
                <div><div className="eyebrow">DEVELOPER WORKSPACE</div><h1>Build something <span>powerful.</span></h1><p>Your central workspace for developer utilities, automation and API tools.</p></div>
                <div className="welcome-mark"><Zap size={34} /></div>
              </div>

              <div className="stats-grid">
                <div className="stat-card"><div className="stat-icon purple"><Blocks /></div><div className="stat-label">REGISTERED TOOLS</div><div className="stat-value">{tools.length}</div><div className="stat-note">Available in your registry</div></div>
                <div className="stat-card"><div className="stat-icon green"><Activity /></div><div className="stat-label">API STATUS</div><div className="stat-value">{apiOnline ? "Online" : "Offline"}</div><div className="stat-note">{apiOnline ? "Backend responding" : "Waiting for connection"}</div></div>
                <div className="stat-card"><div className="stat-icon blue"><Server /></div><div className="stat-label">API PORT</div><div className="stat-value">8787</div><div className="stat-note">Local development server</div></div>
                <div className="stat-card"><div className="stat-icon orange"><ShieldCheck /></div><div className="stat-label">PLATFORM</div><div className="stat-value">v0.1.0</div><div className="stat-note">Early development release</div></div>
              </div>

              <section className="section">
                <div className="section-heading"><div><h2>Quick access</h2><p>Jump straight into your workspace.</p></div></div>
                <div className="quick-grid">
                  <button className="quick-card" onClick={() => navigate("JSON Cleaner")}><div className="quick-icon purple"><Braces /></div><h3>JSON Cleaner</h3><p>Validate, format and minify JSON data.</p><span>Open tool <span>→</span></span></button>
                  <button className="quick-card" onClick={() => navigate("Tools Directory")}><div className="quick-icon blue"><Blocks /></div><h3>Explore tools</h3><p>Browse registered developer utilities.</p><span>View directory <span>→</span></span></button>
                  <button className="quick-card" onClick={() => navigate("API Docs")}><div className="quick-icon green"><Terminal /></div><h3>API documentation</h3><p>Explore endpoints and integration examples.</p><span>Read docs <span>→</span></span></button>
                </div>
              </section>

              <section className="section">
                <div className="section-heading"><div><h2>System overview</h2><p>Current local service connectivity.</p></div></div>
                <div className="system-card">
                  <div className="system-row"><div className="system-name"><Server /><div><strong>MAHFAL REST API</strong><small>localhost:8787</small></div></div><span className={`badge ${apiOnline ? "success" : "danger"}`}>{apiOnline ? "Operational" : "Offline"}</span></div>
                  <div className="system-row"><div className="system-name"><Blocks /><div><strong>Tool Registry</strong><small>{tools.length} registered tool(s)</small></div></div><span className="badge neutral">{tools.length ? "Loaded" : "No tools found"}</span></div>
                  <div className="system-row"><div className="system-name"><Command /><div><strong>MCP Server</strong><small>Model Context Protocol · stdio</small></div></div><span className="badge neutral">Local process</span></div>
                </div>
              </section>
            </>
          )}

          {page === "Tools Directory" && (
            <>
              <div className="page-heading"><div className="eyebrow">DISCOVER</div><h1>Tools Directory</h1><p>Browse the utilities registered in your MAHFAL Tools workspace.</p></div>
              <div className="directory-grid">
                {tools.length ? tools.map((tool, index) => (
                  <div className="tool-card" key={tool.name ?? index}>
                    <div className="tool-card-top"><div className="quick-icon purple"><FileJson /></div><span className="badge success">Available</span></div>
                    <h3>{tool.name ?? "Registered tool"}</h3>
                    <p>{tool.description ?? "Developer utility registered in MAHFAL Tools."}</p>
                    <button
                      className="text-action"
                      onClick={() => navigate(
                        tool.name === "dns-lookup"
                          ? "DNS Lookup"
                          : tool.name === "hash-generator"
                            ? "Hash Generator"
                            : "JSON Cleaner"
                      )}
                    >
                      Open tool <span>→</span>
                    </button>
                  </div>
                )) : <div className="empty-state"><Blocks size={30} /><h3>No tools loaded</h3><p>Check that the API is running and the tool registry is available.</p></div>}
              </div>
            </>
          )}

          {page === "JSON Cleaner" && (
            <>
              <div className="page-heading"><div className="eyebrow">DEVELOPER UTILITY</div><h1>JSON Cleaner</h1><p>Validate, format and minify JSON directly through your MAHFAL API.</p></div>
              <div className="editor-card">
                <div className="editor-toolbar"><div><span className="editor-dot" /><strong>JSON INPUT</strong></div><select value={operation} onChange={e => setOperation(e.target.value)}><option value="pretty">Pretty print</option><option value="validate">Validate</option><option value="minify">Minify</option></select></div>
                <textarea spellCheck={false} value={input} onChange={e => setInput(e.target.value)} placeholder='{"name":"MAHFAL"}' />
                <div className="editor-footer"><span>Paste or type your JSON data</span><button className="primary-button" onClick={runCleaner} disabled={loading || !apiOnline}><Play size={15} /> {loading ? "Processing..." : "Run JSON Cleaner"}</button></div>
              </div>
              <div className="editor-card output-card"><div className="editor-toolbar"><div><CheckCircle2 size={16} /><strong>API RESPONSE</strong></div><span className="response-label">LIVE RESULT</span></div><pre>{output || "Your tool response will appear here..."}</pre></div>
            </>
          )}


          {page === "DNS Lookup" && (
            <>
              <div className="page-heading">
                <div className="eyebrow">NETWORK UTILITY</div>
                <h1>DNS Lookup</h1>
                <p>Inspect DNS records and domain configuration.</p>
              </div>

              <div className="editor-card">
                <div className="editor-toolbar">
                  <div><Globe size={16} /><strong>DOMAIN SEARCH</strong></div>
                  <span className="response-label">DNS ANALYSIS</span>
                </div>

                <input
                  className="dns-input"
                  value={domain}
                  onChange={e => setDomain(e.target.value)}
                  placeholder="Enter domain e.g. google.com"
                />

                <div className="dns-records">
                  <strong>RECORD TYPES</strong>
                  <div className="dns-record-grid">
                    {["A", "AAAA", "MX", "NS", "TXT", "CNAME", "SOA"].map(record => (
                      <label key={record} className="dns-record-option">
                        <input
                          type="checkbox"
                          checked={dnsRecords.includes(record)}
                          onChange={e => setDnsRecords(old =>
                            e.target.checked
                              ? [...old, record]
                              : old.filter(item => item !== record)
                          )}
                        />
                        {record}
                      </label>
                    ))}
                  </div>
                </div>

                <div className="editor-footer">
                  <span>Select the records you want to inspect.</span>
                  <button
                    className="primary-button"
                    onClick={runDnsLookup}
                    disabled={dnsLoading || !apiOnline || !domain.trim() || !dnsRecords.length}
                  >
                    <Play size={15} />
                    {dnsLoading ? "Looking up..." : "Run DNS Lookup"}
                  </button>
                </div>
              </div>

              <div className="editor-card output-card">
                <div className="editor-toolbar">
                  <div><CheckCircle2 size={16} /><strong>DNS RESULTS</strong></div>
                  <button
                    className="text-action"
                    onClick={() => navigator.clipboard.writeText(dnsOutput)}
                    disabled={!dnsOutput}
                  >
                    Copy results
                  </button>
                </div>
                <pre>{dnsOutput || "DNS lookup results will appear here..."}</pre>
              </div>
            </>
          )}

          {page === "Hash Generator" && (
            <>
              <div className="page-heading">
                <div className="eyebrow">SECURITY UTILITY</div>
                <h1>Hash Generator</h1>
                <p>Generate cryptographic hashes from text using popular hashing algorithms.</p>
              </div>

              <div className="editor-card">
                <div className="editor-toolbar">
                  <div><ShieldCheck size={16} /><strong>HASH INPUT</strong></div>
                  <select
                    value={hashAlgorithm}
                    onChange={e => setHashAlgorithm(e.target.value)}
                  >
                    <option value="sha256">SHA-256</option>
                    <option value="sha512">SHA-512</option>
                    <option value="sha1">SHA-1</option>
                    <option value="md5">MD5</option>
                  </select>
                </div>

                <textarea
                  spellCheck={false}
                  value={hashInput}
                  onChange={e => setHashInput(e.target.value)}
                  placeholder="Enter text to generate a hash..."
                  maxLength={1000000}
                />

                <div className="editor-footer">
                  <span>{hashInput.length.toLocaleString()} characters</span>
                  <button
                    className="primary-button"
                    onClick={runHashGenerator}
                    disabled={hashLoading || !apiOnline || !hashInput.trim()}
                  >
                    <Play size={15} />
                    {hashLoading ? "Generating..." : "Generate Hash"}
                  </button>
                </div>
              </div>

              <div className="editor-card output-card">
                <div className="editor-toolbar">
                  <div><CheckCircle2 size={16} /><strong>HASH RESULT</strong></div>
                  <button
                    className="text-action"
                    onClick={() => navigator.clipboard.writeText(hashOutput)}
                    disabled={!hashOutput}
                  >
                    Copy result
                  </button>
                </div>
                <pre>{hashOutput || "Your generated hash will appear here..."}</pre>
              </div>
            </>
          )}

          {page === "API Docs" && (
            <>
              <div className="page-heading"><div className="eyebrow">DEVELOPER REFERENCE</div><h1>API Documentation</h1><p>Connect your applications to the MAHFAL Tools REST API.</p></div>
              <div className="docs-card"><div className="docs-title"><h2>Base URL</h2><span className="badge neutral">Local</span></div><code>http://localhost:8787</code><p>Use this base URL while running the local development API.</p></div>
              <div className="docs-card"><h2>Health check</h2><div className="endpoint"><span className="method get">GET</span><code>/health</code></div><p>Checks whether the API server is responding.</p></div>
              <div className="docs-card"><h2>List registered tools</h2><div className="endpoint"><span className="method get">GET</span><code>/api/tools</code></div><p>Returns the tools currently available in the registry.</p></div>
              <div className="docs-card"><h2>Execute a tool</h2><div className="endpoint"><span className="method post">POST</span><code>/api/tools/json-cleaner</code></div><p>Executes the JSON Cleaner tool.</p><pre>{`{\n  "data": "{\\"name\\":\\"MAHFAL\\"}",\n  "operation": "pretty"\n}`}</pre></div>
            </>
          )}

          <footer className="footer"><span>© 2026 MAHFAL Tools</span><span>Built for developers · Open source</span></footer>
        </div>
      </main>
    </div>
  );
}
