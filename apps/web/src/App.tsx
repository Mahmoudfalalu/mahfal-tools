import { useEffect, useState } from "react";
import {
  Activity, Blocks, Braces, CheckCircle2, Code2, Command,
  ExternalLink, FileJson, GitBranch, LayoutDashboard, Menu,
  Play, RefreshCw, Server, Settings, ShieldCheck, Terminal, Globe,
  X, Zap, Bot, ClipboardList, Send, CircleAlert, LockKeyhole, Check, XCircle, Copy
} from "lucide-react";

type Page = "Overview" | "Tools Directory" | "JSON Cleaner" | "DNS Lookup" | "Hash Generator" | "Agent Console" | "Tool Runner" | "API Docs";

export default function App() {
  const [page, setPage] = useState<Page>(() => {
    try {
      const saved = localStorage.getItem("mahfal-console-page");
      const pages: Page[] = ["Overview", "Tools Directory", "JSON Cleaner", "DNS Lookup", "Hash Generator", "Agent Console", "Tool Runner", "API Docs"];
      return saved && pages.includes(saved as Page) ? saved as Page : "Overview";
    } catch {
      return "Overview";
    }
  });
  const [apiOnline, setApiOnline] = useState(false);
  const [tools, setTools] = useState<any[]>([]);
  const [selectedToolName, setSelectedToolName] = useState(() => {
    try { return localStorage.getItem("mahfal-console-selected-tool") ?? ""; }
    catch { return ""; }
  });
  const [toolInput, setToolInput] = useState("{}");
  const [toolOutput, setToolOutput] = useState("");
  const [toolRunning, setToolRunning] = useState(false);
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
  const [relayToken, setRelayToken] = useState("");
  const [relayAuthenticated, setRelayAuthenticated] = useState(false);
  const [relayLoading, setRelayLoading] = useState(false);
  const [relayBusy, setRelayBusy] = useState(false);
  const [relayError, setRelayError] = useState("");
  const [relayDevices, setRelayDevices] = useState<any[]>([]);
  const [relayJobs, setRelayJobs] = useState<any[]>([]);
  const [relaySelectedJob, setRelaySelectedJob] = useState<any>(null);
  const [jobCopyState, setJobCopyState] = useState("Copy details");
  const [relaySelectedJobId, setRelaySelectedJobId] = useState(() => {
    try { return localStorage.getItem("mahfal-console-selected-job") ?? ""; }
    catch { return ""; }
  });
  const [relayKind, setRelayKind] = useState("diagnose");
  const [relayWorkspace, setRelayWorkspace] = useState("mahfal-tools");
  const [relayFilePath, setRelayFilePath] = useState("README.md");
  const [relayEditContent, setRelayEditContent] = useState("");
  const [relayEditMode, setRelayEditMode] = useState("replace");
  const [relaySuite, setRelaySuite] = useState("all");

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

  useEffect(() => {
    try {
      if (selectedToolName) localStorage.setItem("mahfal-console-selected-tool", selectedToolName);
      else localStorage.removeItem("mahfal-console-selected-tool");
    } catch {
      // Tool selection persistence is optional when browser storage is unavailable.
    }
  }, [selectedToolName]);

  useEffect(() => {
    try {
      if (relaySelectedJobId) localStorage.setItem("mahfal-console-selected-job", relaySelectedJobId);
      else localStorage.removeItem("mahfal-console-selected-job");
    } catch {
      // Selected-job persistence is optional when browser storage is unavailable.
    }
  }, [relaySelectedJobId]);

  useEffect(() => {
    try {
      localStorage.setItem("mahfal-console-page", page);
    } catch {
      // Page persistence is optional when browser storage is unavailable.
    }
  }, [page]);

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

  async function relayRequest(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (init.body) headers.set("Content-Type", "application/json");
    const response = await fetch(path, { ...init, headers, credentials: "same-origin" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) setRelayAuthenticated(false);
      throw new Error(data?.error?.message ?? `Request failed (HTTP ${response.status}).`);
    }
    return data;
  }

  async function connectRelay() {
    if (relayToken.trim().length < 32) {
      setRelayError("Enter the MAHFAL API bearer token (at least 32 characters).");
      return;
    }
    setRelayLoading(true);
    setRelayError("");
    try {
      const sessionResponse = await fetch("/api/session", {
        method: "POST",
        headers: { Authorization: `Bearer ${relayToken.trim()}` },
        credentials: "same-origin"
      });
      const sessionData = await sessionResponse.json().catch(() => ({}));
      if (!sessionResponse.ok) {
        throw new Error(sessionData?.error?.message ?? `Session login failed (HTTP ${sessionResponse.status}).`);
      }
      const [devices, jobs] = await Promise.all([
        relayRequest("/api/agent-relay/devices"),
        relayRequest("/api/agent-relay/jobs?limit=20")
      ]);
      setRelayDevices(devices.devices ?? []);
      setRelayJobs(jobs.jobs ?? []);
      setRelayAuthenticated(true);
      setRelayToken("");
      await loadTools();
    } catch (error) {
      await fetch("/api/session", { method: "DELETE", credentials: "same-origin" }).catch(() => undefined);
      setRelayAuthenticated(false);
      setRelayError(error instanceof Error ? error.message : "Unable to connect to MAHFAL Agent Relay.");
    } finally {
      setRelayLoading(false);
    }
  }

  async function refreshRelay() {
    setRelayLoading(true);
    setRelayError("");
    try {
      const [devices, jobs] = await Promise.all([
        relayRequest("/api/agent-relay/devices"),
        relayRequest("/api/agent-relay/jobs?limit=20")
      ]);
      setRelayDevices(devices.devices ?? []);
      setRelayJobs(jobs.jobs ?? []);
      const selectedId = relaySelectedJob?.job?.id ?? relaySelectedJob?.job?.job_id ?? relaySelectedJob?.id ?? relaySelectedJobId;
      if (selectedId) {
        const detail = await relayRequest(`/api/agent-relay/jobs/${encodeURIComponent(selectedId)}`);
        setRelaySelectedJob(detail);
      }
    } catch (error) {
      setRelayError(error instanceof Error ? error.message : "Unable to refresh relay data.");
    } finally {
      setRelayLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch("/api/session", { credentials: "same-origin" });
        if (!response.ok || !active) return;
        setRelayAuthenticated(true);
        await loadTools();
        await refreshRelay();
      } catch {
        if (active) setRelayAuthenticated(false);
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!relayAuthenticated) return;
    let active = true;
    let inFlight = false;
    const selectedId = relaySelectedJob?.job?.id ?? relaySelectedJob?.job?.job_id ?? relaySelectedJob?.id ?? relaySelectedJobId;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const [devicesResponse, jobsResponse] = await Promise.all([
          fetch("/api/agent-relay/devices", { credentials: "same-origin" }),
          fetch("/api/agent-relay/jobs?limit=20", { credentials: "same-origin" })
        ]);
        if (!active) return;
        if (devicesResponse.status === 401 || jobsResponse.status === 401) {
          setRelayAuthenticated(false);
          setRelayError("Your console session expired. Please reconnect.");
          return;
        }
        if (!devicesResponse.ok || !jobsResponse.ok) {
          throw new Error("Unable to refresh Agent Relay data.");
        }
        const [devices, jobs] = await Promise.all([devicesResponse.json(), jobsResponse.json()]);
        if (!active) return;
        setRelayDevices(devices.devices ?? []);
        setRelayJobs(jobs.jobs ?? []);
        if (selectedId) {
          const detailResponse = await fetch(`/api/agent-relay/jobs/${encodeURIComponent(selectedId)}`, { credentials: "same-origin" });
          if (detailResponse.ok && active) setRelaySelectedJob(await detailResponse.json());
          else if (detailResponse.status === 401 && active) setRelayAuthenticated(false);
        }
      } catch (error) {
        if (active) setRelayError(error instanceof Error ? error.message : "Background refresh failed.");
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => { void poll(); }, 4000);
    return () => { active = false; window.clearInterval(timer); };
  }, [relayAuthenticated, relaySelectedJob?.job?.id, relaySelectedJob?.job?.job_id, relaySelectedJob?.id, relaySelectedJobId]);

  async function submitRelayJob() {
    let payload: Record<string, unknown> = {};
    if (relayKind === "inspect") payload = { file_path: relayFilePath };
    if (relayKind === "edit") payload = { file_path: relayFilePath, content: relayEditContent, mode: relayEditMode };
    if (relayKind === "test") payload = { suite: relaySuite };
    if ((relayKind === "test" || relayKind === "build") && relayWorkspace !== "mahfal-tools") {
      setRelayError("Tests and builds are currently restricted to mahfal-tools.");
      return;
    }
    setRelayBusy(true);
    setRelayError("");
    try {
      await relayRequest("/api/agent-relay/jobs", {
        method: "POST",
        body: JSON.stringify({ kind: relayKind, workspace: relayWorkspace, payload })
      });
      await refreshRelay();
    } catch (error) {
      setRelayError(error instanceof Error ? error.message : "Job submission failed.");
    } finally {
      setRelayBusy(false);
    }
  }

  async function copyRelayJobDetails() {
    if (!relaySelectedJob) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(relaySelectedJob, null, 2));
      setJobCopyState("Copied");
      window.setTimeout(() => setJobCopyState("Copy details"), 1800);
    } catch {
      setJobCopyState("Copy unavailable");
      window.setTimeout(() => setJobCopyState("Copy details"), 2200);
    }
  }

  async function openRelayJob(jobId: string) {
    setRelaySelectedJobId(jobId);
    setRelayLoading(true);
    setRelayError("");
    try {
      setRelaySelectedJob(await relayRequest(`/api/agent-relay/jobs/${encodeURIComponent(jobId)}`));
    } catch (error) {
      setRelayError(error instanceof Error ? error.message : "Unable to load job.");
    } finally {
      setRelayLoading(false);
    }
  }

  async function decideRelayApproval(approvalId: string, decision: "approved" | "rejected") {
    const verb = decision === "approved" ? "APPROVE" : "REJECT";
    if (!window.confirm(`${verb} this exact MAHFAL worker approval? Review the action details before continuing.`)) return;
    setRelayBusy(true);
    setRelayError("");
    try {
      await relayRequest(`/api/agent-relay/approvals/${encodeURIComponent(approvalId)}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision })
      });
      if (relaySelectedJob?.job?.id) await openRelayJob(relaySelectedJob.job.id);
      await refreshRelay();
    } catch (error) {
      setRelayError(error instanceof Error ? error.message : "Approval decision failed.");
    } finally {
      setRelayBusy(false);
    }
  }

  function disconnectRelay() {
    void fetch("/api/session", { method: "DELETE", credentials: "same-origin" });
    setRelayAuthenticated(false);
    setRelayToken("");
    setRelayDevices([]);
    setRelayJobs([]);
    setRelaySelectedJob(null);
    setRelayError("");
  }

  function openToolRunner(name: string) {
    setSelectedToolName(name);
    setToolInput("{}");
    setToolOutput("");
    navigate("Tool Runner");
  }

  async function runRegisteredTool() {
    if (!selectedToolName) return;
    setToolRunning(true);
    setToolOutput("");
    try {
      const inputValue = JSON.parse(toolInput);
      const response = await fetch(`/api/tools/${encodeURIComponent(selectedToolName)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(inputValue)
      });
      const data = await response.json().catch(() => ({}));
      setToolOutput(JSON.stringify(data, null, 2));
    } catch (error) {
      setToolOutput(error instanceof SyntaxError
        ? "Input must be valid JSON."
        : error instanceof Error ? error.message : "Tool execution failed.");
    } finally {
      setToolRunning(false);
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
    { name: "Agent Console" as Page, icon: Bot },
    { name: "API Docs" as Page, icon: Code2 }
  ];

  useEffect(() => {
    const validPages: Page[] = [
      "Overview",
      "Tools Directory",
      "JSON Cleaner",
      "DNS Lookup",
      "Hash Generator",
      "Agent Console",
      "Tool Runner",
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
                    <div className="tool-card-actions">
                      <button className="text-action" onClick={() => openToolRunner(tool.name)}>
                        Run with JSON <span>→</span>
                      </button>
                      {["json-cleaner", "dns-lookup", "hash-generator"].includes(tool.name) && (
                        <button className="text-action" onClick={() => navigate(
                          tool.name === "dns-lookup" ? "DNS Lookup" :
                          tool.name === "hash-generator" ? "Hash Generator" : "JSON Cleaner"
                        )}>
                          Open utility
                        </button>
                      )}
                    </div>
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

          {page === "Agent Console" && (
            <>
              <div className="page-heading">
                <div className="eyebrow">REMOTE WORKSPACE CONTROL</div>
                <h1>MAHFAL Agent Console</h1>
                <p>Control your paired Termux worker through the authenticated hosted relay.</p>
              </div>

              {!relayAuthenticated ? (
                <div className="relay-auth-card">
                  <div className="relay-auth-icon"><LockKeyhole size={22} /></div>
                  <h2>Connect to your MAHFAL API</h2>
                  <p>Enter the API bearer token configured on your own MAHFAL Tools host. It is kept in page memory only and is not saved to browser storage.</p>
                  <label htmlFor="relay-api-token">API bearer token</label>
                  <input id="relay-api-token" className="relay-token-input" type="password" autoComplete="off" value={relayToken} onChange={e => setRelayToken(e.target.value)} placeholder="Paste your MAHFAL_API_TOKEN" />
                  {relayError && <div className="relay-error"><CircleAlert size={16} />{relayError}</div>}
                  <button className="primary-button" onClick={connectRelay} disabled={relayLoading || relayToken.trim().length < 32}>
                    <LockKeyhole size={15} /> {relayLoading ? "Connecting..." : "Connect securely"}
                  </button>
                  <small>Do not paste PocketAgent, device or worker credentials here.</small>
                </div>
              ) : (
                <>
                  <div className="relay-toolbar">
                    <div className="relay-connected"><span className="status-dot online" /> Authenticated API session</div>
                    <div className="relay-toolbar-actions">
                      <button className="secondary-button" onClick={refreshRelay} disabled={relayLoading}><RefreshCw size={15} /> Refresh</button>
                      <button className="secondary-button" onClick={disconnectRelay}>Disconnect</button>
                    </div>
                  </div>

                  {relayError && <div className="relay-error relay-error-wide"><CircleAlert size={16} />{relayError}</div>}

                  <div className="stats-grid relay-stats">
                    <div className="stat-card"><div className="stat-icon purple"><Server /></div><div className="stat-label">PAIRED DEVICES</div><div className="stat-value">{relayDevices.length}</div><div className="stat-note">Visible to configured relay credential</div></div>
                    <div className="stat-card"><div className="stat-icon blue"><ClipboardList /></div><div className="stat-label">RECENT JOBS</div><div className="stat-value">{relayJobs.length}</div><div className="stat-note">Latest 20 relay jobs</div></div>
                    <div className="stat-card"><div className="stat-icon green"><Activity /></div><div className="stat-label">RELAY ACCESS</div><div className="stat-value">Ready</div><div className="stat-note">Authenticated requests enabled</div></div>
                    <div className="stat-card"><div className="stat-icon orange"><ShieldCheck /></div><div className="stat-label">EXECUTION POLICY</div><div className="stat-value">Scoped</div><div className="stat-note">Worker and workspace grants apply</div></div>
                  </div>

                  <section className="section">
                    <div className="section-heading"><div><h2>Paired devices</h2><p>Device tokens are never displayed by this console.</p></div></div>
                    <div className="relay-device-grid">
                      {relayDevices.length ? relayDevices.map((device, index) => (
                        <div className="relay-device-card" key={device.id ?? index}>
                          <div className="relay-device-heading"><div className="quick-icon blue"><Terminal /></div><span className="badge success">{device.status ?? device.state ?? "Paired"}</span></div>
                          <strong>{device.label ?? device.name ?? "Termux device"}</strong>
                          <small>{device.id ?? "Device ID unavailable"}</small>
                        </div>
                      )) : <div className="empty-state"><Server size={26} /><h3>No devices returned</h3><p>Check the relay credential's device permissions.</p></div>}
                    </div>
                  </section>

                  <section className="section">
                    <div className="section-heading"><div><h2>Submit a worker job</h2><p>Only fixed, validated job types are accepted. Shell commands are not supported.</p></div></div>
                    <div className="relay-submit-card">
                      <div className="relay-form-grid">
                        <label>Workspace
                          <select value={relayWorkspace} onChange={e => setRelayWorkspace(e.target.value)}>
                            <option value="mahfal-tools">mahfal-tools</option>
                            <option value="mahfal-ai">mahfal-ai</option>
                          </select>
                        </label>
                        <label>Operation
                          <select value={relayKind} onChange={e => setRelayKind(e.target.value)}>
                            <option value="diagnose">Diagnose</option>
                            <option value="inspect">Inspect file</option>
                            <option value="edit">Edit file</option>
                            <option value="test">Run tests</option>
                            <option value="build">Build</option>
                          </select>
                        </label>
                      </div>
                      {(relayKind === "inspect" || relayKind === "edit") && (
                        <label className="relay-field">Relative file path
                          <input value={relayFilePath} onChange={e => setRelayFilePath(e.target.value)} placeholder="README.md" />
                        </label>
                      )}
                      {relayKind === "edit" && (
                        <>
                          <label className="relay-field">Edit mode
                            <select value={relayEditMode} onChange={e => setRelayEditMode(e.target.value)}><option value="replace">Replace existing file</option><option value="create">Create new file</option></select>
                          </label>
                          <label className="relay-field">New file content
                            <textarea value={relayEditContent} onChange={e => setRelayEditContent(e.target.value)} maxLength={131072} placeholder="Enter the complete file content (maximum 128 KB)." />
                          </label>
                        </>
                      )}
                      {relayKind === "test" && (
                        <label className="relay-field">Test suite
                          <select value={relaySuite} onChange={e => setRelaySuite(e.target.value)}><option value="all">All tests</option><option value="agent-bridge">Agent Bridge tests</option></select>
                        </label>
                      )}
                      {(relayKind === "test" || relayKind === "build") && relayWorkspace !== "mahfal-tools" && <div className="relay-notice">Tests and builds are currently restricted to mahfal-tools.</div>}
                      <div className="relay-submit-footer"><span>Job identity: chatgpt · Approval gates remain active.</span><button className="primary-button" onClick={submitRelayJob} disabled={relayBusy || ((relayKind === "test" || relayKind === "build") && relayWorkspace !== "mahfal-tools")}><Send size={15} />{relayBusy ? "Submitting..." : "Queue job"}</button></div>
                    </div>
                  </section>

                  <section className="section">
                    <div className="section-heading"><div><h2>Recent jobs</h2><p>Select a job to inspect its status, result and approval records.</p></div></div>
                    <div className="relay-jobs-card">
                      {relayJobs.length ? relayJobs.map((job, index) => {
                        const id = job.id ?? job.job_id;
                        return <button className="relay-job-row" key={id ?? index} onClick={() => id && openRelayJob(id)}>
                          <div><strong>{job.kind ?? "Agent job"}</strong><small>{job.workspace ?? "Workspace"} · {id ?? "No job ID"}</small></div>
                          <span className={`badge ${["completed","succeeded","success"].includes(String(job.status).toLowerCase()) ? "success" : "neutral"}`}>{job.status ?? "Queued"}</span>
                        </button>;
                      }) : <div className="empty-state"><ClipboardList size={26} /><h3>No recent jobs</h3><p>Submit a job to see it here.</p></div>}
                    </div>
                  </section>

                  {relaySelectedJob && (() => {
                    const job = relaySelectedJob.job ?? relaySelectedJob;
                    const result = job.result ?? {};
                    const status = String(job.status ?? "unknown").toLowerCase();
                    const approvals = relaySelectedJob.approvals ?? [];
                    return (
                      <section className="section">
                        <div className="section-heading">
                          <div><h2>Job execution report</h2><p>Readable status, requested operation, worker output and approval decisions.</p></div>
                          <div className="relay-detail-actions">
                            <button className="secondary-button" onClick={copyRelayJobDetails}><Copy size={15} />{jobCopyState}</button>
                            <button className="text-action" onClick={() => { setRelaySelectedJob(null); setRelaySelectedJobId(""); }}>Close details</button>
                          </div>
                        </div>
                        <div className="relay-detail-card relay-readable-report">
                          <div className="relay-report-heading">
                            <div><span className="relay-report-label">EXECUTION STATUS</span><strong className={status === "completed" || status === "succeeded" ? "relay-report-success" : status === "failed" ? "relay-report-failure" : ""}>{status.replace(/[_-]/g, " ")}</strong></div>
                            <small>{job.kind ?? "Worker job"} · {job.workspace ?? "Unknown workspace"}</small>
                          </div>
                          <div className="relay-report-grid">
                            <div><small>Job ID</small><code>{job.id ?? job.job_id ?? "Unavailable"}</code></div>
                            <div><small>Created</small><span>{job.created_at ? new Date(job.created_at).toLocaleString() : "Unavailable"}</span></div>
                            <div><small>Last updated</small><span>{job.updated_at ? new Date(job.updated_at).toLocaleString() : "Unavailable"}</span></div>
                            <div><small>Exit code</small><span>{result.exit_code ?? (job.error ? "Not successful" : "Not reported")}</span></div>
                          </div>
                          {job.payload && <div className="relay-report-block"><h3>Requested operation</h3><pre>{JSON.stringify(job.payload, null, 2)}</pre></div>}
                          {job.error && <div className="relay-report-block relay-report-error"><h3>What went wrong</h3><p>{job.error}</p></div>}
                          {result.stdout && <div className="relay-report-block"><h3>Standard output</h3><pre>{result.stdout}</pre></div>}
                          {result.stderr && <div className="relay-report-block relay-report-error"><h3>Diagnostics / standard error</h3><pre>{result.stderr}</pre></div>}
                          {!job.error && !result.stdout && !result.stderr && <div className="relay-report-block"><h3>Worker response</h3><p>{status === "completed" ? "The worker completed the operation without additional output." : "The worker has not reported output yet."}</p></div>}
                          <div className="relay-report-block"><h3>Approval state</h3>
                            {approvals.length ? approvals.map((approval: any) => (
                              <div className="relay-approval-row" key={approval.id}>
                                <div><strong>{approval.action ?? approval.kind ?? "Approval required"}</strong><small>{approval.description ?? approval.reason ?? "Review the requested action."}</small></div>
                                <div className="relay-approval-actions">
                                  <span className="badge neutral">{approval.status ?? "Unknown"}</span>
                                  <button className="approve-button" disabled={relayBusy || approval.status !== "pending"} onClick={() => decideRelayApproval(approval.id, "approved")}><Check size={14} />Approve</button>
                                  <button className="reject-button" disabled={relayBusy || approval.status !== "pending"} onClick={() => decideRelayApproval(approval.id, "rejected")}><XCircle size={14} />Reject</button>
                                </div>
                              </div>
                            )) : <p>No approval required for this job.</p>}
                          </div>
                        </div>
                      </section>
                    );
                  })()}
                </>
              )}
            </>
          )}

          {page === "Tool Runner" && (
            <>
              <div className="page-heading"><div className="eyebrow">REGISTERED TOOL EXECUTION</div><h1>Tool Runner</h1><p>Execute a registered MAHFAL tool through the authenticated API.</p></div>
              <div className="editor-card">
                <div className="editor-toolbar"><div><Code2 size={16} /><strong>TOOL INPUT</strong></div><span className="response-label">{selectedToolName || "No tool selected"}</span></div>
                <textarea spellCheck={false} value={toolInput} onChange={e => setToolInput(e.target.value)} placeholder='{"key":"value"}' />
                <div className="editor-footer"><span>Provide JSON matching the selected tool's input schema.</span><button className="primary-button" onClick={runRegisteredTool} disabled={!selectedToolName || toolRunning || !apiOnline}><Play size={15} />{toolRunning ? "Running..." : "Execute tool"}</button></div>
              </div>
              <div className="editor-card output-card"><div className="editor-toolbar"><div><CheckCircle2 size={16} /><strong>TOOL RESPONSE</strong></div><span className="response-label">API RESULT</span></div><pre>{toolOutput || "The tool result will appear here..."}</pre></div>
              <div className="section"><div className="section-heading"><div><h2>Input schema</h2><p>Schema supplied by the registered tool manifest.</p></div></div><div className="docs-card"><pre>{JSON.stringify(tools.find(tool => tool.name === selectedToolName)?.input_schema ?? {}, null, 2)}</pre></div></div>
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
