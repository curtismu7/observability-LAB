import { describe, expect, it, beforeEach, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { labelOffsets } from "./components/PatternDiagram";

const STORY = {
  title: "t", intro: "intro text", banner: "SIMULATED: mock logs", realBanner: "REAL (read-only): your Loki", relabelRule: 'regex = "/(?:obs-demo-)?(.*)"', verticals: ["airlines", "retail", "health"],
  products: [{ id: "pingfederate", name: "PingFederate", service: "pingfederate", container: "/obs-demo-pingfederate", how: "A container.", sources: [{ id: "audit.log", title: "Audit log", where: "w", status: "UNVERIFIED", sample: "AUTHN_ATTEMPT FAILURE", note: "n" }] }],
  scenarios: [
    { id: "follow-a-signin", title: "Follow one sign-in", query: '{service="pingfederate"} |= "x"', action: null, lesson: "One id is the join." },
    { id: "login-burst", title: "A burst of failed sign-ins", query: '{service="pingfederate"} |= "FAILURE"', action: { kind: "incident", name: "login-burst" }, lesson: "Eight in two minutes." },
    { id: "everything-went-quiet", title: "Everything went quiet", query: '{service="pingfederate"}', action: { kind: "relabel", enabled: false }, lesson: "Silent." },
  ],
  facts: [{ id: "f1", status: "measured", text: "A measured fact." }, { id: "f2", status: "UNVERIFIED", text: "Shapes are illustrative." }],
  talkTrack: [{ id: "say-first", title: "Say first", say: "Everything is simulated." }, { id: "burst", title: "A burst", say: "Press Simulate burst." }, { id: "silence", title: "The silent failure", say: "Turn the rule off." }],
};
const DIAGRAM = {
  title: "Log pipeline", intro: "diagram intro",
  nodes: [{ id: "pf", label: "PingFederate container", kind: "product", x: 0, y: 0 }, { id: "alloy", label: "Collector: discover + relabel to service", kind: "pipeline", x: 300, y: 0, sub: ["Reads stdout", "Measured live 2026-11-08"] }],
  steps: [{ from: "pf", to: "alloy", label: "stdout", say: "The collector reads stdout." }, { from: "alloy", to: "pf", label: "back", say: "n" }],
};
const hop = (n) => ({ n, from: "browser", to: "lab", label: `hop ${n}`, traceparent: `00-${"a".repeat(32)}-${String(n).repeat(16)}-01`, request: `traceparent: 00-${"a".repeat(32)}-${String(n).repeat(16)}-01`, response: "200 OK" });
const entry = (i, over = {}) => ({ id: `e${i}`, ts: `2026-11-07T12:00:0${i}.000Z`, product: "pingfederate", source: "audit.log", level: "warn", service: "pingfederate", message: `AUTHN_ATTEMPT FAILURE user=u${i}`, traceId: null, ...over });

let calls; let override; let state;
function mockFetch() {
  calls = [];
  state = { mode: "mock", realAvailable: true, relabel: true, burst: false };
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    calls.push({ url, opts });
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    const custom = override[url.split("?")[0]];
    if (custom) return custom(url, opts);
    if (url.startsWith("/api/scenarios")) return json(STORY);
    if (url === "/api/info") return json({ mode: state.mode, source: state.mode, simulated: state.mode === "mock", realAvailable: state.realAvailable, realHint: state.realAvailable ? null : "Real needs OBS_LOKI_URL" });
    if (url === "/api/shelf") return json({ shelfUrl: state.shelf ?? null });
    if (url === "/api/mode") {
      const b = JSON.parse(opts.body);
      if (b.source === "real" && !state.realAvailable) return json({ error: "real_not_configured", detail: "Real needs OBS_LOKI_URL" }, 409);
      state.mode = b.source; return json({ source: b.source });
    }
    if (url.startsWith("/api/diagram")) return json(DIAGRAM);
    if (url.startsWith("/api/logs")) {
      const q = decodeURIComponent(new URL(url, "http://x").searchParams.get("query"));
      if (q === "junk") return json({ error: "bad_query", detail: "a query starts with a label selector" }, 400);
      const quiet = state.mode === "mock" && !state.relabel && q.includes("service");
      const entries = quiet ? [] : [entry(1), entry(2, { level: "info", product: "pinggateway", service: "ping-gateway", message: "route=/mcp status=200", traceId: "b".repeat(32) }), ...(state.burst ? [entry(3)] : [])];
      return json({ source: state.mode, query: q, count: entries.length, truncated: false, entries, relabel: state.relabel, traceId: "a".repeat(32), hops: [hop(1), hop(2)] });
    }
    if (url === "/api/relabel" && opts.method === "POST") { state.relabel = JSON.parse(opts.body).enabled; return json({ enabled: state.relabel }); }
    if (url === "/api/relabel") return json({ enabled: state.relabel, rule: "r" });
    if (url === "/api/incident") {
      if (state.mode === "real") return json({ error: "mock_only", detail: "This control changes the mock stream. Switch to Mock to use it." }, 409);
      state.burst = true; return json({ injected: JSON.parse(opts.body).name });
    }
    if (url === "/api/alerts") {
      return json({ source: state.mode, rules: [
        { id: "FailedLoginBurst", title: "Failed sign-in burst", lesson: "l", state: state.burst ? "firing" : "ok", summary: state.burst ? "8 failed sign-ins" : "1 failed sign-ins", evidence: { failures: 1 }, query: "{service=\"pingfederate\"}" },
        { id: "ProductLogSilence", title: "A product went quiet", lesson: "l", state: !state.relabel ? "firing" : "ok", summary: !state.relabel ? "No lines in 10 minutes for: pingfederate" : "fine", evidence: {}, query: "q" },
      ] });
    }
    if (url === "/api/reset") { state.relabel = true; state.burst = false; return json({ reset: "ok" }); }
    return json({}, 404);
  });
}
beforeEach(() => { override = {}; mockFetch(); window.location.hash = ""; });
const seenModal = () => { sessionStorage.setItem("obs-mode-seen-mock", "1"); sessionStorage.setItem("obs-mode-seen-real", "1"); }; // v2 stops every key reaching the page while the modal is open
const ready = async () => { render(<App />); await screen.findByText("Follow one sign-in"); await screen.findByTestId("log-table"); };

describe("Shelf button", () => {
  it("shows a link to the shelf when /api/shelf has a URL", async () => {
    state.shelf = "https://shelf.example:8443";
    await ready();
    expect(await screen.findByRole("link", { name: "Shelf" })).toHaveAttribute("href", "https://shelf.example:8443");
  });
  it("shows no Shelf link without a shelf URL", async () => {
    await ready();
    expect(screen.queryByRole("link", { name: "Shelf" })).toBeNull();
  });
});

describe("Privilege SIEM: Kibana link and the look-back window", () => {
  const SIEM = { service: "privilege-siem", configured: false, problem: "Set PRIVILEGE_SIEM_URL to a loopback Elasticsearch.", index: "ping-siem-events-v2", esPortForward: "kubectl port-forward svc/elasticsearch-siem 9200:9200",
    kibana: { url: "http://localhost:5601", deepLink: "http://localhost:5601/app/discover#/?_a=(dataSource:(dataViewId:'privilege-logs',type:dataView))&_g=(time:(from:now-30d,to:now))", portForward: "kubectl --context <your-context> -n <your-namespace> port-forward svc/kibana-siem 5601:5601", settingValid: true } };
  const WITH_PRIVILEGE = { ...STORY, products: [...STORY.products, { id: "phosted", name: "Privilege hosted gateway", service: "agentless-mcpgw", container: "/c", how: "h", sources: [] }, { id: "psiem", name: "Privilege SIEM", service: "privilege-siem", container: "/c2", how: "h2", sources: [] }] };
  const infoWith = (over = {}) => () => ({ ok: true, status: 200, json: async () => ({ mode: state.mode, source: state.mode, simulated: state.mode === "mock", realAvailable: true, realHint: null, siem: SIEM, ...over }) });

  it("the Products tab links each Privilege product to Kibana and shows the tunnel command; other products get no link", async () => {
    override["/api/scenarios"] = () => ({ ok: true, status: 200, json: async () => WITH_PRIVILEGE });
    override["/api/info"] = infoWith();
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("link", { name: "Products" }));
    const hosted = await screen.findByTestId("product-phosted");
    const link = within(hosted).getByRole("link", { name: "Open in Kibana (Privilege logs)" });
    expect(link).toHaveAttribute("href", SIEM.kibana.deepLink);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(within(hosted).getByText(SIEM.kibana.portForward)).toBeInTheDocument();
    expect(within(screen.getByTestId("product-pingfederate")).queryByTestId("kibana-link")).toBeNull();
    const siem = screen.getByTestId("product-psiem");
    expect(within(siem).getByTestId("siem-setup")).toHaveTextContent("Real is not set up for this source: Set PRIVILEGE_SIEM_URL");
    expect(within(siem).getByTestId("siem-setup")).toHaveTextContent("bring-your-own source");
  });

  it("the Products tab has a Ping products dropdown: Ping products apart from other services, one card per pick, all cards on All", async () => {
    const withOther = { ...WITH_PRIVILEGE, products: [...WITH_PRIVILEGE.products, { id: "mcpbank", name: "Banking MCP server", service: "banking-mcp", container: "/c3", how: "h3", sources: [] }] };
    override["/api/scenarios"] = () => ({ ok: true, status: 200, json: async () => withOther });
    override["/api/info"] = infoWith();
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("link", { name: "Products" }));
    const select = await screen.findByLabelText("Ping products");
    const groups = (label) => within(within(select).getByRole("group", { name: label })).getAllByRole("option").map((o) => o.textContent);
    expect(within(select).getAllByRole("option")[0]).toHaveTextContent("All products");
    expect(groups("Ping products")).toEqual(["PingFederate", "Privilege hosted gateway", "Privilege SIEM"]);
    expect(groups("Other services")).toEqual(["Banking MCP server"]);
    const ids = ["pingfederate", "phosted", "psiem", "mcpbank"];
    const visibleCards = () => ids.filter((id) => screen.queryByTestId(`product-${id}`));
    expect(visibleCards()).toEqual(ids);
    await user.selectOptions(select, "pingfederate");
    expect(visibleCards()).toEqual(["pingfederate"]);
    await user.selectOptions(select, "mcpbank");
    expect(visibleCards()).toEqual(["mcpbank"]);
    await user.selectOptions(select, "phosted");
    expect(visibleCards()).toEqual(["phosted"]);
    expect(within(screen.getByTestId("product-phosted")).getByRole("link", { name: "Open in Kibana (Privilege logs)" })).toHaveAttribute("href", SIEM.kibana.deepLink);
    await user.selectOptions(select, "psiem");
    expect(screen.getByTestId("siem-setup")).toHaveTextContent("Real is not set up for this source");
    await user.selectOptions(select, "all");
    expect(visibleCards()).toEqual(ids);
  });

  it("a configured SIEM says it is read-only and which query to ask", async () => {
    override["/api/scenarios"] = () => ({ ok: true, status: 200, json: async () => WITH_PRIVILEGE });
    override["/api/info"] = infoWith({ siem: { ...SIEM, configured: true, problem: null } });
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("link", { name: "Products" }));
    expect(await screen.findByTestId("siem-setup")).toHaveTextContent('Real reads ping-siem-events-v2 read-only. Ask for {service="privilege-siem"}.');
  });

  it("in Real, a SIEM query offers a look-back window and sends it; other queries do not", async () => {
    state.mode = "real";
    override["/api/info"] = infoWith();
    const user = userEvent.setup();
    await ready();
    expect(screen.queryByTestId("siem-window")).toBeNull();
    const input = screen.getByLabelText("LogQL-lite query");
    await user.clear(input);
    await user.type(input, '{{service="privilege-siem"}');
    await user.click(screen.getByTestId("run"));
    const select = await screen.findByTestId("siem-window");
    expect(screen.getByTestId("count")).toHaveTextContent("from the REAL Privilege SIEM (Elasticsearch)");
    const before = calls.length;
    await user.selectOptions(select, "10080");
    await waitFor(() => expect(calls.slice(before).some((c) => decodeURIComponent(c.url).includes("privilege-siem") && c.url.includes("minutes=10080"))).toBe(true));
    await user.clear(input);
    await user.type(input, '{{service="pingfederate"}');
    await user.click(screen.getByTestId("run"));
    await waitFor(() => expect(screen.queryByTestId("siem-window")).toBeNull());
  });
});

describe("Privilege logs in Kibana: queries to copy", () => {
  const KIBANA = {
    url: "http://localhost:5601", settingValid: true, portForward: "kubectl --context <your-context> -n <your-namespace> port-forward svc/kibana-siem 5601:5601",
    dashboard: "http://localhost:5601/app/dashboards#/view/privilege-logs-dashboard", discover: "http://localhost:5601/app/discover#/?_a=(x)", deepLink: "http://localhost:5601/app/discover#/?_a=(x)",
    savedSearches: [{ id: "privilege-all", title: "All Privilege events", url: "http://localhost:5601/app/discover#/view/privilege-all" }, { id: "privilege-aiguard", title: "AI Guard", url: "http://localhost:5601/app/discover#/view/privilege-aiguard" }],
    queries: [
      { id: "decisions", title: "Decisions", kql: 'Index : "policy-decision-log"', note: "Requirement 9: every policy decision.", runUrl: "http://localhost:5601/app/discover#/?_a=(run-decisions)" },
      { id: "denials-holds", title: "Denials and holds", kql: 'privilege.decision : ("deny" or "hitl")', runUrl: "http://localhost:5601/app/discover#/?_a=(run-denials)" },
    ],
    links: [
      { id: "privilege-overview", title: "Privilege overview", description: "Dashboard: policy denials, AI Guard denials, approval holds and decisions per day.", url: "http://localhost:5601/app/dashboards#/view/privilege-overview" },
      { id: "ping-logs-dashboard", title: "Ping logs (all products)", description: "Dashboard: all products.", url: "http://localhost:5601/app/dashboards#/view/ping-logs-dashboard" },
      { id: "ping-logs-discover", title: "Discover on Ping logs (all products)", description: "Discover, last 30 days.", url: "http://localhost:5601/app/discover#/?_a=(ping-logs)" },
      { id: "security-rules", title: "Security detection rules", description: "The detection rules.", url: "http://localhost:5601/app/security/rules" },
      { id: "rule-monitoring", title: "Detection rule monitoring", description: "Dashboard: rule run health.", url: "http://localhost:5601/app/dashboards#/view/security-detection-rule-monitoring-default" },
    ],
    fieldNotes: ["`privilege_event_kind` is console or runtime; `Index` is the source index."],
  };
  const open = async (kibana = KIBANA) => {
    override["/api/info"] = () => ({ ok: true, status: 200, json: async () => ({ mode: "mock", source: "mock", simulated: true, realAvailable: true, realHint: null, siem: { service: "privilege-siem", configured: false, problem: "x", index: "i", esPortForward: "p", kibana } }) });
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("link", { name: "Products" }));
    return { user, panel: await screen.findByTestId("kibana-panel") };
  };

  it("lists the dashboard, Discover, the saved searches and the tunnel command", async () => {
    const { panel } = await open();
    expect(within(panel).getByRole("link", { name: "Privilege logs dashboard" })).toHaveAttribute("href", KIBANA.dashboard);
    expect(within(panel).getByRole("link", { name: "Discover on Privilege logs (last 30 days)" })).toHaveAttribute("href", KIBANA.discover);
    const saved = within(within(panel).getByTestId("saved-searches")).getAllByRole("link");
    expect(saved.map((a) => a.textContent)).toEqual(["All Privilege events", "AI Guard"]);
    expect(saved[1]).toHaveAttribute("href", KIBANA.savedSearches[1].url);
    expect(within(panel).getByText(KIBANA.portForward)).toBeInTheDocument();
    for (const a of within(panel).getAllByRole("link")) expect(a).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("lists the other Kibana pages, each with its label, description and link", async () => {
    const { panel } = await open();
    const list = within(panel).getByTestId("kibana-links");
    const anchors = within(list).getAllByRole("link");
    expect(anchors.map((a) => a.textContent)).toEqual(KIBANA.links.map((l) => l.title));
    KIBANA.links.forEach((l, i) => {
      expect(anchors[i]).toHaveAttribute("href", l.url);
      expect(anchors[i]).toHaveAttribute("target", "_blank");
      expect(within(list).getByText(l.description)).toBeInTheDocument();
    });
  });

  it("an older server without the extra links still shows the rest of the panel", async () => {
    const { panel } = await open({ ...KIBANA, links: undefined });
    expect(within(panel).queryByTestId("kibana-links")).toBeNull();
    expect(within(panel).getByRole("link", { name: "Privilege logs dashboard" })).toBeInTheDocument();
  });

  it("each query shows its KQL, a Copy button that copies exactly that text, and a Run in Discover link", async () => {
    const { user, panel } = await open();
    const row = within(panel).getByTestId("kql-denials-holds");
    expect(within(row).getByText('privilege.decision : ("deny" or "hitl")')).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Run Denials and holds in Discover" })).toHaveAttribute("href", "http://localhost:5601/app/discover#/?_a=(run-denials)");
    await user.click(within(row).getByRole("button", { name: "Copy the query Denials and holds" }));
    expect(await navigator.clipboard.readText()).toBe('privilege.decision : ("deny" or "hitl")');
    expect(within(row).getByRole("button", { name: "Copy the query Denials and holds" })).toHaveTextContent("Copied");
    expect(within(panel).getByText("Requirement 9: every policy decision.")).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Copy the port-forward command" }));
    expect(await navigator.clipboard.readText()).toBe(KIBANA.portForward);
  });

  it("a clipboard call that hangs falls back to the selection copy, and one that fails says so", async () => {
    const { copyText } = await import("./components/PrivilegeKibana");
    vi.useFakeTimers();
    const hang = { clipboard: { writeText: () => new Promise(() => {}) } };
    Object.defineProperty(navigator, "clipboard", { value: hang.clipboard, configurable: true });
    document.execCommand = vi.fn(() => true);
    const pending = copyText("kql text");
    await vi.advanceTimersByTimeAsync(1600);
    expect(await pending).toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith("copy");
    document.execCommand = vi.fn(() => { throw new Error("blocked"); });
    const failed = copyText("kql text");
    await vi.advanceTimersByTimeAsync(1600);
    expect(await failed).toBe(false);
    vi.useRealTimers();
  });

  it("field notes render the backticked names as code, and a bad PRIVILEGE_KIBANA_URL is said out loud", async () => {
    const { panel } = await open({ ...KIBANA, settingValid: false });
    expect(within(panel).getByText("privilege_event_kind").tagName).toBe("CODE");
    expect(within(panel).getByText(/PRIVILEGE_KIBANA_URL is not usable/)).toBeInTheDocument();
  });

  it("without Kibana information there is no panel (an older server)", async () => {
    override["/api/info"] = () => ({ ok: true, status: 200, json: async () => ({ mode: "mock", source: "mock", simulated: true, realAvailable: true, realHint: null }) });
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("link", { name: "Products" }));
    await screen.findByTestId("product-pingfederate");
    expect(screen.queryByTestId("kibana-panel")).toBeNull();
  });
});

describe("log lines open on click", () => {
  it("a line expands to show its details and collapses again; the table keeps its rows", async () => {
    const user = userEvent.setup();
    await ready();
    const rows = screen.getAllByTestId("log-row");
    expect(screen.queryByTestId("line-detail")).toBeNull();
    expect(rows[0]).toHaveAttribute("aria-expanded", "false");
    await user.click(rows[0]);
    const detail = await screen.findByTestId("line-detail");
    expect(rows[0]).toHaveAttribute("aria-expanded", "true");
    expect(within(detail).getByText("Audit log")).toBeInTheDocument();
    expect(within(detail).getByText("service=pingfederate")).toBeInTheDocument();
    await user.click(rows[0]);
    expect(screen.queryByTestId("line-detail")).toBeNull();
    expect(screen.getAllByTestId("log-row")).toHaveLength(rows.length);
  });

  it("the keyboard opens it too (Enter), and several can be open at once", async () => {
    seenModal();
    const user = userEvent.setup();
    await ready();
    const rows = screen.getAllByTestId("log-row");
    rows[0].focus();
    await user.keyboard("{Enter}");
    await user.click(rows[1]);
    expect(screen.getAllByTestId("line-detail")).toHaveLength(2);
  });

  it("the trace button inside a line runs a trace search and does not open or close the line", async () => {
    const user = userEvent.setup();
    await ready();
    const before = calls.length;
    await user.click(screen.getAllByRole("button", { name: "trace" })[0]);
    expect(screen.queryByTestId("line-detail")).toBeNull();
    await waitFor(() => expect(calls.slice(before).some((c) => decodeURIComponent(c.url).includes("b".repeat(32)))).toBe(true));
  });
});

describe("shell and rule 19 toggle", () => {
  it("opens on a MOCK modal with the lab's line, shows the mode, and sends X-Workspace on API calls", async () => {
    await ready();
    expect(screen.getByTestId("mode-modal").dataset.mode).toBe("mock");
    expect(screen.getByTestId("mode-modal")).toHaveTextContent(/MOCK/);
    expect(screen.getByTestId("mode-modal")).toHaveTextContent(/Everything is simulated: seeded, synthetic log events/);
    expect(screen.getByTestId("mode-modal")).toHaveTextContent(/Nothing here reads a real product log or calls a real tenant/);
    expect(screen.queryByTestId("banner")).toBeNull();
    expect(screen.getByTestId("mode-select")).toHaveValue("mock");
    expect(calls.find((c) => c.url.startsWith("/api/logs")).opts.headers["x-workspace"]).toMatch(/^[a-z0-9-]{1,40}$/);
  });
  it("the mode select reflects the mode, switches both ways without a reload, and reloads the data", async () => {
    await ready();
    const modeSelect = screen.getByTestId("mode-select");
    expect(modeSelect).toHaveValue("mock");
    const before = calls.filter((c) => c.url.startsWith("/api/logs")).length;
    await userEvent.selectOptions(modeSelect, "real");
    await waitFor(() => expect(screen.getByTestId("mode-select")).toHaveValue("real"));
    await waitFor(() => expect(screen.getByTestId("mode-modal").dataset.mode).toBe("real"));
    expect(screen.getByTestId("mode-modal")).toHaveTextContent(/REAL/);
    expect(screen.getByTestId("mode-modal")).toHaveTextContent(/loopback Loki you configured/);
    expect(screen.getByTestId("mode-modal")).toHaveTextContent(/nothing is written to either/);
    expect(screen.getByTestId("mode-modal")).toHaveTextContent(/the incident buttons and the label switch are Mock only/);
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith("/api/logs")).length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("REAL Loki"));
    await userEvent.selectOptions(screen.getByTestId("mode-select"), "mock");
    await waitFor(() => expect(screen.getByTestId("mode-select")).toHaveValue("mock"));
    await waitFor(() => expect(screen.getByTestId("mode-modal").dataset.mode).toBe("mock"));
  });
  it("Got it closes the modal and it does not return on a remount in the same session; Escape closes it too", async () => {
    const { unmount } = render(<App />);
    await userEvent.click(await screen.findByTestId("mode-modal-ok"));
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    unmount();
    await ready();
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    sessionStorage.clear();
    cleanup();
    render(<App />);
    await screen.findByTestId("mode-modal");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByTestId("mode-modal")).toBeNull();
  });
  it("a Real lab shows no modal until /api/info answers, then REAL", async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    override["/api/info"] = async () => { await held; return { ok: true, status: 200, json: async () => ({ mode: "real", source: "real", realAvailable: true, realHint: null }) }; };
    render(<App />);
    await screen.findByText("Follow one sign-in");
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    release();
    await waitFor(() => expect(screen.getByTestId("mode-modal").dataset.mode).toBe("real"));
  });
  it("Real is disabled with the how-to reason when not configured", async () => {
    state.realAvailable = false;
    await ready();
    const real = screen.getByTestId("mode-select").querySelector('option[value="real"]');
    expect(real).toBeDisabled();
    expect(real).toHaveAttribute("title", expect.stringContaining("OBS_LOKI_URL"));
    expect(screen.getByTestId("mode-select")).toHaveValue("mock");
  });
  it("Reset calls /api/reset", async () => {
    await ready();
    await userEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/reset" && c.opts.method === "POST")).toBe(true));
  });
});

describe("logs tab", () => {
  it("renders lines as inert text, filters by product and level, shows the count and hops", async () => {
    override["/api/logs"] = async () => ({ ok: true, status: 200, json: async () => ({ source: "mock", query: "q", count: 2, truncated: false, relabel: true, traceId: "a".repeat(32), hops: [hop(1), hop(2)], entries: [entry(1, { message: "<img src=x onerror=alert(1)> ‮ hidden" }), entry(2, { level: "info", product: "pinggateway", service: "ping-gateway", message: "ok" })] }) });
    await ready();
    const table = screen.getByTestId("log-table");
    expect(table.querySelector("img")).toBeNull();
    expect(table).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(table).toHaveTextContent("\\u202e");
    expect(screen.getByTestId("count")).toHaveTextContent("2 line(s) from the MOCK store");
    await userEvent.selectOptions(screen.getByLabelText("Ping products"), "pinggateway");
    expect(within(table).queryByText(/<img/)).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText("Ping products"), "all");
    await userEvent.click(screen.getByRole("button", { name: "warn" }));
    expect(table).toHaveTextContent("<img");
    expect(within(table).queryByText("ok")).toBeNull();
    expect(screen.getByTestId("hops")).toHaveTextContent(/traceparent: 00-a{32}-1{16}-01/);
  });
  it("the Ping products dropdown shows counts, groups Ping products apart from other services, and uses the lab's product names", async () => {
    const lines = [entry(1), entry(2), entry(3, { product: "pgateway", service: "ping-mcpgw", message: "level=info msg=x" }), entry(4, { product: "mcpbank", service: "mcp-server", message: "tracing span" })];
    override["/api/scenarios"] = () => ({ ok: true, status: 200, json: async () => ({ ...STORY, products: [...STORY.products, { id: "pgateway", name: "PingOne Privilege (agent gateway)", service: "ping-mcpgw", container: "/c", how: "h", sources: [] }] }) });
    override["/api/logs"] = async () => ({ ok: true, status: 200, json: async () => ({ source: "mock", query: "q", count: 4, truncated: false, relabel: true, traceId: null, hops: [], entries: lines }) });
    await ready();
    const select = screen.getByLabelText("Ping products");
    const group = (label) => [...select.querySelectorAll(`optgroup[label="${label}"] option`)].map((o) => o.textContent);
    expect(select.querySelector("option[value=all]")).toHaveTextContent("All products (4)");
    expect(group("Ping products")).toEqual(["PingFederate (2)", "PingOne Privilege (agent gateway) (1)"]); // names come from the story, with line counts
    expect(group("Other services")).toEqual(["Banking MCP server (1)"]); // not a Ping product; not in this test's story, so the older name map supplies the name
    await userEvent.selectOptions(select, "pgateway");
    expect(within(screen.getByTestId("log-table")).getAllByTestId("log-row")).toHaveLength(1);
    expect(within(screen.getByTestId("log-table")).getByText("PingOne Privilege (agent gateway)")).toBeInTheDocument();
  });
  it("a bad query shows the server's reason, not a crash", async () => {
    await ready();
    await userEvent.clear(screen.getByTestId("query"));
    await userEvent.type(screen.getByTestId("query"), "junk");
    await userEvent.click(screen.getByTestId("run"));
    expect(await screen.findByTestId("query-error")).toHaveTextContent("a query starts with a label selector");
  });
  it("a scenario with an action runs it (mock), loads its query and shows the lesson", async () => {
    await ready();
    await userEvent.click(screen.getByTestId("scenario-login-burst"));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/incident" && c.opts.method === "POST")).toBe(true));
    expect(JSON.parse(calls.find((c) => c.url === "/api/incident").opts.body)).toEqual({ name: "login-burst" });
    expect(await screen.findByTestId("lesson")).toHaveTextContent("Eight in two minutes.");
    expect(screen.getByTestId("query")).toHaveValue('{service="pingfederate"} |= "FAILURE"');
    await waitFor(() => expect(screen.getByTestId("log-table").querySelectorAll("tbody tr").length).toBe(3));
  });
  it("in Real mode, scenarios that change the mock stream are disabled with a reason", async () => {
    state.mode = "real";
    await ready();
    expect(screen.getByTestId("scenario-login-burst")).toBeDisabled();
    expect(screen.getByTestId("scenario-login-burst")).toHaveAttribute("title", expect.stringContaining("Switch to Mock"));
    expect(screen.getByTestId("scenario-follow-a-signin")).toBeEnabled();
  });
  it("the relabel-off scenario yields an empty table that says nothing reported an error", async () => {
    await ready();
    await userEvent.click(screen.getByTestId("scenario-everything-went-quiet"));
    expect(await screen.findByTestId("empty")).toHaveTextContent("nothing reported an error");
  });
});

describe("label lab and alerts", () => {
  it("turning the relabel rule off flips the counts and the silence rule fires; Reset restores", async () => {
    await ready();
    await userEvent.click(screen.getByRole("link", { name: "Label lab" }));
    await waitFor(() => expect(screen.getByTestId("count-service")).toHaveTextContent("2"));
    await userEvent.click(screen.getByTestId("relabel-toggle"));
    await waitFor(() => expect(screen.getByTestId("relabel-msg")).toHaveTextContent("returns nothing"));
    await waitFor(() => expect(screen.getByTestId("count-service")).toHaveTextContent("0"));
    await userEvent.click(screen.getByRole("link", { name: "Alerts" }));
    expect(await screen.findByTestId("alert-ProductLogSilence")).toHaveAttribute("data-state", "firing");
    await userEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(screen.getByTestId("alert-ProductLogSilence")).toHaveAttribute("data-state", "ok"));
  });
  it("Simulate burst makes the rule fire; in Real mode the buttons are disabled", async () => {
    await ready();
    await userEvent.click(screen.getByRole("link", { name: "Alerts" }));
    expect(await screen.findByTestId("alert-FailedLoginBurst")).toHaveAttribute("data-state", "ok");
    await userEvent.click(screen.getByTestId("sim-burst"));
    await waitFor(() => expect(screen.getByTestId("alert-FailedLoginBurst")).toHaveAttribute("data-state", "firing"));
    await userEvent.selectOptions(screen.getByTestId("mode-select"), "real");
    await waitFor(() => expect(screen.getByTestId("sim-burst")).toBeDisabled());
  });
  it("the label lab says it is disabled in Real mode", async () => {
    state.mode = "real";
    await ready();
    await userEvent.click(screen.getByRole("link", { name: "Label lab" }));
    expect(screen.getByTestId("label-real")).toHaveTextContent("disabled in Real mode");
  });
});

describe("products and pipeline", () => {
  it("every claim carries a status tag", async () => {
    await ready();
    await userEvent.click(screen.getByRole("link", { name: "Products" }));
    expect(screen.getByTestId("product-pingfederate")).toHaveTextContent("UNVERIFIED");
    expect(screen.getByTestId("facts")).toHaveTextContent("measured");
  });
  it("starts on the airlines vertical: the first story request and the selector both say airlines", async () => {
    await ready();
    expect(calls.find((c) => c.url.startsWith("/api/scenarios")).url).toBe("/api/scenarios?vertical=airlines");
    expect(screen.getByTestId("vertical-select")).toHaveValue("airlines");
  });
  it("draws the boxes from /api/diagram and Simulate highlights a step; Reset clears it", async () => {
    await ready();
    await userEvent.click(screen.getByRole("link", { name: "Pipeline" }));
    expect(await screen.findByText("Collector: discover + relabel to service")).toBeInTheDocument();
    expect(screen.getByText("Measured live 2026-11-08")).toHaveClass("pat-node__sub");
    expect(calls.some((c) => c.url.startsWith("/api/diagram?vertical=airlines&name=log-pipeline"))).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: /simulate/i }));
    expect(await screen.findByTestId("pattern-now")).toHaveTextContent("Step 1: stdout");
    await userEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(screen.queryByTestId("pattern-now")).toBeNull());
  });
});

describe("talk track, presenter mode, mode badge", () => {
  it("presenter mode keeps the header badge and shows the say-text; Esc leaves", async () => {
    seenModal();
    await ready();
    await userEvent.click(screen.getByRole("link", { name: "Talk track" }));
    expect(screen.getByTestId("talk-track-list")).toHaveTextContent("Everything is simulated.");
    await userEvent.click(screen.getByRole("link", { name: "Logs" }));
    await userEvent.keyboard("p");
    expect(await screen.findByTestId("presenter-say")).toHaveTextContent("Everything is simulated.");
    expect(screen.getByTestId("mode-badge")).toBeVisible();
    expect(document.querySelector(".app--presenter")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(document.querySelector(".app--presenter")).toBeNull();
  });
  it("shell bar first (brand, Mock badge, current pill, TopMenu), then main with no simulation paragraph in it", async () => {
    await ready();
    const bar = document.querySelector("header.shell-bar");
    expect(document.querySelector(".app").firstElementChild).toBe(bar);
    expect(within(bar).getByRole("heading", { level: 1 })).toHaveTextContent("Observability Lab");
    expect(within(bar).getByTestId("mode-badge")).toHaveTextContent("Mock");
    expect(bar.querySelector(".shell-right")).toBe(screen.getByTestId("top-menu"));
    expect(within(bar).getByRole("link", { name: "Logs" })).toHaveAttribute("aria-current", "page");
    await userEvent.click(screen.getByRole("link", { name: "Alerts" }));
    expect(screen.getByRole("link", { name: "Alerts" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Logs" })).not.toHaveAttribute("aria-current");
    expect(bar.nextElementSibling.tagName).toBe("MAIN");
    expect(document.querySelector("main > p.banner")).toBeNull();
    expect(document.querySelector("main").firstElementChild).toBe(screen.getByTestId("status"));
  });
  it("no simulation paragraph on any tab, and the header badge still says Mock", async () => {
    await ready();
    for (const name of ["Products", "Pipeline", "Label lab", "Alerts", "Talk track"]) {
      await userEvent.click(screen.getByRole("link", { name }));
      expect(screen.queryByTestId("banner")).toBeNull();
      expect(document.querySelector("main > p.banner")).toBeNull();
      expect(screen.getByTestId("mode-badge")).toHaveTextContent("Mock");
    }
  });
  it("when both calls fail, no modal is shown (no mode is claimed)", async () => {
    const dead = async () => ({ ok: false, status: 500, json: async () => ({}) });
    override["/api/info"] = dead; override["/api/scenarios"] = dead;
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("mode-badge")).toBeInTheDocument());
    expect(screen.queryByTestId("mode-modal")).toBeNull();
  });
});

describe("UI standard", () => {
  it("imports the vendored standalone-ui.css before app.css", async () => {
    const main = (await import("./main.jsx?raw")).default;
    expect(main.indexOf('import "./standalone-ui.css"')).toBeGreaterThan(-1);
    expect(main.indexOf('import "./standalone-ui.css"')).toBeLessThan(main.indexOf('import "./app.css"'));
  });
});

describe("diagram edge labels", () => {
  it("nudges the two labels of a back-and-forth pair in opposite directions and leaves the rest alone", () => {
    expect(labelOffsets([{ from: "a", to: "b" }, { from: "b", to: "a" }, { from: "a", to: "c" }])).toEqual([-16, 16, 0]);
    expect(labelOffsets([])).toEqual([]);
  });
});

describe("Searches tab", () => {
  const KIB = { url: "https://kibana.example:5601", settingValid: true, portForward: "pf-cmd", dashboard: "https://kibana.example:5601/app/dashboards#/view/privilege-logs-dashboard", securityAlerts: "https://kibana.example:5601/app/security/alerts",
    links: [{ id: "privilege-overview", title: "Privilege overview", description: "d", url: "https://kibana.example:5601/app/dashboards#/view/privilege-overview" }, { id: "security-rules", title: "Security detection rules", url: "https://kibana.example:5601/app/security/rules" }] };
  const LABS = { privilegeLogging: { url: "http://127.0.0.1:7801/#privilege", settingValid: true }, fieldNotes: { url: "http://127.0.0.1:7804", settingValid: false } };
  const open = async (mode = "mock", searchDefaults = {}) => {
    override["/api/info"] = () => ({ ok: true, status: 200, json: async () => ({ searchDefaults, mode, source: mode, simulated: mode === "mock", realAvailable: true, realHint: null, siem: { service: "privilege-siem", configured: true, problem: null, index: "i", esPortForward: "p", kibana: KIB }, labLinks: LABS }) });
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("link", { name: "Searches" }));
    return { user, tab: await screen.findByTestId("searches") };
  };

  it("lists every group, the PingOne pending label, and the Mock note", async () => {
    const { tab } = await open();
    for (const g of ["privilege", "all", "pingfederate", "pinggateway", "pingone"]) expect(within(tab).getByTestId(`search-group-${g}`)).toBeInTheDocument();
    expect(within(within(tab).getByTestId("search-group-pingone")).getByTestId("pending")).toHaveTextContent("data appears once PingOne forwarding is live");
    expect(within(tab).getByTestId("searches-mock-note")).toHaveTextContent("Mock: links point at your Kibana");
    expect(screen.getByTestId("mode-badge")).toBeInTheDocument();
    expect(calls.some((c) => String(c.url).includes("kibana"))).toBe(false);
  });

  it("the PingOne Events index has ES|QL searches that open Discover in ES|QL mode on the configured origin", async () => {
    const { user, tab } = await open();
    const card = within(within(tab).getByTestId("search-group-pingone-events")).getByTestId("search-pe-latest");
    const esql = "FROM pingone-events | SORT @timestamp DESC | LIMIT 50";
    expect(within(card).getByTestId("esql")).toHaveTextContent(esql);
    const run = within(card).getByRole("link", { name: "Run Latest events in Discover" });
    expect(run.getAttribute("href")).toBe("https://kibana.example:5601/app/discover#/?_g=(time:(from:now-24h,to:now))&_a=(query:(esql:" + encodeURIComponent("'" + esql + "'") + "))");
    expect(run).toHaveAttribute("rel", "noopener noreferrer");
    await user.click(within(card).getByRole("button", { name: "Copy the query Latest events" }));
    expect(await navigator.clipboard.readText()).toBe(esql);
  });

  it("the filter builder writes the ES|QL as choices are made, and Run in Discover carries the chosen time range", async () => {
    const { user, tab } = await open();
    const b = within(tab).getByTestId("pe-builder");
    const q = () => within(b).getByTestId("pe-esql").textContent;
    expect(q()).toBe("FROM pingone-events | SORT @timestamp DESC | LIMIT 50 | KEEP @timestamp, eventType, status, actorType, actorId, correlationId, resource, via");
    await user.selectOptions(within(b).getByLabelText("Event type"), "family:SESSION");
    await user.selectOptions(within(b).getByLabelText("Result"), "FAILED");
    await user.selectOptions(within(b).getByLabelText("When"), "now-7d");
    expect(q()).toContain('WHERE eventType LIKE "SESSION.*" AND status == "FAILED"');
    const run = within(b).getByRole("link", { name: "Run Build your own search in Discover" });
    expect(run.getAttribute("href")).toContain("_g=(time:(from:now-7d,to:now))");
    expect(run.getAttribute("href").startsWith("https://kibana.example:5601/app/discover#/?")).toBe(true);
    expect(run).toHaveAttribute("rel", "noopener noreferrer");
    await user.click(within(b).getByRole("button", { name: "Copy the query Build your own search" }));
    expect(await navigator.clipboard.readText()).toBe(q());
  });

  it("the filter builder hides order and row count for the counting views, escapes typed values, and Clear filters resets", async () => {
    const { user, tab } = await open();
    const b = within(tab).getByTestId("pe-builder");
    await user.type(within(b).getByLabelText("User or application id"), 'a"b');
    expect(within(b).getByTestId("pe-esql").textContent).toContain('actorId == "a\\"b"');
    expect(within(b).getByLabelText("Order")).toBeInTheDocument();
    await user.selectOptions(within(b).getByLabelText("Show me"), "by-type");
    expect(within(b).queryByLabelText("Order")).toBeNull();
    expect(within(b).queryByLabelText("How many")).toBeNull();
    expect(within(b).getByTestId("pe-esql").textContent).toContain("STATS events = COUNT(*) BY eventType");
    await user.click(within(b).getByRole("button", { name: "Clear filters" }));
    expect(within(b).getByTestId("pe-esql").textContent).toMatch(/^FROM pingone-events \| SORT @timestamp DESC/);
    await user.type(within(b).getByLabelText("Follow one sign-in (correlation id)"), "x".repeat(201));
    expect(within(b).getByTestId("pe-problem")).toHaveTextContent("At most 200 characters.");
    expect(within(b).queryByRole("link", { name: "Run Build your own search in Discover" })).toBeNull();
  });

  it("Real has no Mock note", async () => {
    const { tab } = await open("real");
    expect(within(tab).queryByTestId("searches-mock-note")).toBeNull();
  });

  it("a fixed search has Copy and Run in Discover on the configured Kibana origin", async () => {
    const { user, tab } = await open();
    const card = within(tab).getByTestId("search-priv-denials");
    const kql = 'Index : "policy-decision-log" and privilege.decision : "deny"';
    expect(within(card).getByTestId("kql")).toHaveTextContent(kql);
    const run = within(card).getByRole("link", { name: "Run Policy denials in Discover" });
    expect(run.getAttribute("href").startsWith("https://kibana.example:5601/app/discover#/?_a=(dataSource:(dataViewId:'privilege-logs'")).toBe(true);
    expect(run).toHaveAttribute("rel", "noopener noreferrer");
    await user.click(within(card).getByRole("button", { name: "Copy the query Policy denials" }));
    expect(await navigator.clipboard.readText()).toBe(kql);
  });

  it("Searches is the second tab and is marked as the featured one", async () => {
    await open();
    const tabs = within(screen.getByRole("navigation", { name: "Lab sections" })).getAllByRole("link");
    expect(tabs.slice(0, 3).map((t) => t.textContent)).toEqual(["Logs", "Searches", "Products"]);
    expect(tabs[1]).toHaveClass("tab-featured");
    expect(tabs.filter((t) => t.classList.contains("tab-featured"))).toHaveLength(1);
  });

  it("searches that ask for a value start filled in from the lab's starting values, and the person can change them", async () => {
    const { user, tab } = await open("mock", { "priv-user": "u-123", "priv-tool": "ToolX", "pe-actor-id": "actor-9" });
    const card = within(tab).getByTestId("search-priv-user");
    const box = within(card).getByLabelText("User");
    expect(box).toHaveValue("u-123");
    expect(within(card).queryByTestId("search-problem")).toBeNull();
    expect(within(card).getByTestId("kql")).toHaveTextContent('privilege.user : "u-123"');
    expect(within(card).getByRole("link", { name: "Run Everything one user did in Discover" })).toBeInTheDocument();
    expect(within(within(tab).getByTestId("search-priv-tool")).getByLabelText("Tool")).toHaveValue("ToolX");
    await user.clear(box);
    await user.type(box, "someone-else");
    expect(within(card).getByTestId("kql")).toHaveTextContent('privilege.user : "someone-else"');
    // A search with no starting value is unchanged: empty, and it still asks.
    expect(within(within(tab).getByTestId("search-priv-app")).getByTestId("search-problem")).toHaveTextContent("Type a value first.");
  });

  it("live values from Elasticsearch win over the .env starting values, per search; a failed lookup keeps the .env ones", async () => {
    override["/api/search-defaults"] = () => ({ ok: true, status: 200, json: async () => ({ source: "live", values: { "priv-user": "live-user", "pe-actor-id": "live-actor" }, failed: [], reason: null }) });
    const { tab } = await open("mock", { "priv-user": "static-user", "priv-tool": "static-tool", "pe-actor-id": "static-actor" });
    await waitFor(() => expect(within(within(tab).getByTestId("search-priv-user")).getByLabelText("User")).toHaveValue("live-user"));
    expect(within(within(tab).getByTestId("search-priv-tool")).getByLabelText("Tool")).toHaveValue("static-tool");
    expect(within(within(tab).getByTestId("pe-builder")).getByLabelText("User or application id")).toHaveValue("live-actor");
  });

  it("when the live lookup fails, the .env starting values stay", async () => {
    override["/api/search-defaults"] = () => ({ ok: false, status: 500, json: async () => ({ error: "x" }) });
    const { tab } = await open("mock", { "priv-user": "static-user" });
    await new Promise((r) => setTimeout(r, 50));
    expect(within(within(tab).getByTestId("search-priv-user")).getByLabelText("User")).toHaveValue("static-user");
  });

  it("the builder's user or application id starts filled in, can be changed, and Clear filters empties it", async () => {
    const { user, tab } = await open("mock", { "pe-actor-id": "actor-9" });
    const b = within(tab).getByTestId("pe-builder");
    expect(within(b).getByLabelText("User or application id")).toHaveValue("actor-9");
    expect(within(b).getByTestId("pe-esql").textContent).toContain('actorId == "actor-9"');
    await user.clear(within(b).getByLabelText("User or application id"));
    await user.type(within(b).getByLabelText("User or application id"), "other");
    expect(within(b).getByTestId("pe-esql").textContent).toContain('actorId == "other"');
    await user.click(within(b).getByRole("button", { name: "Clear filters" }));
    expect(within(b).getByLabelText("User or application id")).toHaveValue("");
    expect(within(b).getByTestId("pe-esql").textContent).not.toContain("actorId ==");
  });

  it("an input search refuses empty input, then escapes quotes and backslashes into one value", async () => {
    const { user, tab } = await open();
    const card = within(tab).getByTestId("search-priv-user");
    expect(within(card).getByTestId("search-problem")).toHaveTextContent("Type a value first.");
    expect(within(card).queryByRole("link")).toBeNull();
    expect(within(card).queryByRole("button", { name: /Copy/ })).toBeNull();
    await user.type(within(card).getByLabelText("User"), 'a"b\\c');
    expect(within(card).getByTestId("kql")).toHaveTextContent('privilege.user : "a\\"b\\\\c"');
    const href = within(card).getByRole("link", { name: "Run Everything one user did in Discover" }).getAttribute("href");
    expect(decodeURIComponent(href)).toContain(`query:'privilege.user : "a\\"b\\\\c"'`);
    await user.click(within(card).getByRole("button", { name: "Copy the query Everything one user did" }));
    expect(await navigator.clipboard.readText()).toBe('privilege.user : "a\\"b\\\\c"');
  });

  it("a select search builds the query from the chosen option", async () => {
    const { user, tab } = await open();
    const card = within(tab).getByTestId("search-p1-service");
    expect(within(card).getByTestId("kql")).toHaveTextContent('ping_product : "pingone" and ping_component : "sso"');
    expect(within(within(card).getByLabelText("PingOne service")).getByRole("option", { name: "Governance (access requests, agreements)" })).toHaveValue("governance");
    await user.selectOptions(within(card).getByLabelText("PingOne service"), "Admin config");
    expect(within(card).getByTestId("kql")).toHaveTextContent('ping_product : "pingone" and ping_component : "admin-config"');
  });

  it("Links: Security Alerts, the two labs (a bad setting is said out loud) and the dashboards", async () => {
    const { tab } = await open();
    const links = within(tab).getByTestId("search-links");
    expect(within(links).getByRole("link", { name: "Security Alerts" })).toHaveAttribute("href", KIB.securityAlerts);
    expect(within(links).getByRole("link", { name: "privilege-logging-LAB: Privilege tab" })).toHaveAttribute("href", LABS.privilegeLogging.url);
    expect(within(links).getByRole("link", { name: "field-notes-LAB" })).toHaveAttribute("href", LABS.fieldNotes.url);
    expect(within(links).getByText(/FIELD_NOTES_URL is not a loopback origin/)).toBeInTheDocument();
    expect(within(links).getByRole("link", { name: "Privilege logs dashboard" })).toHaveAttribute("href", KIB.dashboard);
    expect(within(links).getByRole("link", { name: "Privilege overview" })).toBeInTheDocument();
    expect(within(links).queryByRole("link", { name: "Security detection rules" })).toBeNull();
  });
});
