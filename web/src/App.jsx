import { useCallback, useEffect, useState } from "react";
import LogStream from "./components/LogStream";
import Products from "./components/Products";
import LabelLab from "./components/LabelLab";
import Alerts from "./components/Alerts";
import DiagramTab from "./components/DiagramTab";
import TalkTrack from "./components/TalkTrack";
import ShelfLink from "./components/ShelfLink";
import VerifyMark from "./components/VerifyMark.jsx";
import TopMenu, { applyFontSize } from "./top-menu/TopMenu";
import Searches from "./components/Searches";
import ModeModal from "./mode-modal/ModeModal.jsx";
import { getJson, resetWorkspace, setMode } from "./api";

export const TABS = [
  { id: "logs", label: "Logs" },
  { id: "searches", label: "Searches", featured: true }, // second and highlighted: it is what most people come for
  { id: "products", label: "Products" },
  { id: "pipeline", label: "Pipeline" },
  { id: "label", label: "Label lab" },
  { id: "alerts", label: "Alerts" },
  { id: "talk", label: "Talk track" },
];
// The Real-or-mock modal's lines. Until /api/info answers, or if it fails, the modal shows nothing (mode null): no mode is claimed that the server has not said.
export const MODE_LINES = {
  mock: "Everything is simulated: seeded, synthetic log events, a mock log store and mock alert rules. Nothing here reads a real product log or calls a real tenant.",
  real: 'Read-only: log lines come from the loopback Loki you configured (and, for service="privilege-siem", the Privilege SIEM Elasticsearch), and nothing is written to either. Products, alert thresholds and the label lab still follow this lab\'s rules, and the incident buttons and the label switch are Mock only.',
};
const THEMES = ["auto", "light", "dark"];

const hashParts = () => {
  const h = window.location.hash.replace("#", "");
  const m = /^scenario-([a-z0-9-]{1,40})$/.exec(h);
  if (m) return { tab: "logs", scenario: m[1] };
  return { tab: TABS.some((t) => t.id === h) ? h : "logs", scenario: null };
};
const savedTheme = () => { try { const t = window.localStorage.getItem("obslab.theme"); return THEMES.includes(t) ? t : "auto"; } catch { return "auto"; } };

export default function App() {
  const [vertical, setVertical] = useState("airlines");
  const [story, setStory] = useState(null);
  const [info, setInfo] = useState(undefined); // undefined = loading, null = failed
  const [error, setError] = useState(null);
  const [tab, setTab] = useState(hashParts().tab);
  const [requested, setRequested] = useState(hashParts().scenario);
  const [presenter, setPresenter] = useState(false);
  const [dataSignal, setDataSignal] = useState(0); // bump = every panel reloads its data
  const [resetMsg, setResetMsg] = useState("");
  const [theme, setTheme] = useState(savedTheme);
  const [fontStep, setFontStep] = useState(() => { try { const f = window.localStorage.getItem("obslab.font"); return ["S", "M", "L"].includes(f) ? f : "M"; } catch { return "M"; } });
  const bump = useCallback(() => setDataSignal((n) => n + 1), []);

  const loadInfo = useCallback(() => getJson("/api/info").then(setInfo, () => setInfo(null)), []);
  useEffect(() => { loadInfo(); }, [loadInfo]);
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "auto") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", theme);
    try { window.localStorage.setItem("obslab.theme", theme); } catch { /* storage blocked */ }
  }, [theme]);
  useEffect(() => {
    applyFontSize(fontStep);
    try { window.localStorage.setItem("obslab.font", fontStep); } catch { /* storage blocked */ }
  }, [fontStep]);
  useEffect(() => { getJson(`/api/scenarios?vertical=${encodeURIComponent(vertical)}`).then((j) => { setStory(j); setError(null); }, (e) => setError(e.message)); }, [vertical]);
  useEffect(() => {
    const on = () => { const p = hashParts(); setTab(p.tab); setRequested(p.scenario); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const select = (id) => { setTab(id); setRequested(null); try { window.history.replaceState(null, "", `#${id}`); } catch { /* ignore */ } };
  const pickScenario = useCallback((sid) => { try { window.history.replaceState(null, "", `#scenario-${sid}`); } catch { /* ignore */ } }, []);

  useEffect(() => {
    const on = (e) => {
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.key === "p" || e.key === "P") setPresenter((v) => !v);
      else if (e.key === "Escape") setPresenter(false);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const reset = useCallback(async () => {
    const ok = await resetWorkspace().catch(() => false);
    bump();
    setResetMsg(ok ? "Reset: your workspace's incidents and relabel switch are back to defaults." : "Reset failed on the server; the view was reloaded.");
  }, [bump]);

  // Rule 19: switch server-side, then reload every panel's data (no page reload, no restart).
  const switchTo = async (source) => {
    if (info?.mode === source) return;
    const res = await setMode(source).catch(() => ({ ok: false, body: {} }));
    if (!res.ok) { setResetMsg(res.body?.detail || "Could not switch mode."); return; }
    await loadInfo();
    bump();
    setResetMsg(`Switched to ${source === "real" ? "Real" : "Mock"}: all data reloaded.`);
  };

  const real = info?.mode === "real";
  return (
    <div className={`app${presenter ? " app--presenter" : ""}`}>
      <header className="shell-bar">
        <span className="shell-brand">
          <span className="shell-logo" aria-hidden="true">OBS</span>
          <h1>Observability Lab</h1>
          {real
            ? <span className="shell-badge shell-badge--real" data-testid="mode-badge">Real</span>
            : <span className="shell-badge" data-testid="mode-badge">Mock</span>}
        </span>
        <nav className="shell-nav" aria-label="Lab sections">
          {TABS.map((t) => (
            <a key={t.id} href={`#${t.id}`} className={t.featured ? "tab-featured" : undefined} aria-current={tab === t.id ? "page" : undefined}
              onClick={(e) => { e.preventDefault(); select(t.id); }}>{t.label}</a>
          ))}
        </nav>
        <TopMenu
          mode={{ value: info?.mode === "real" ? "real" : "mock", onChange: switchTo, realAvailable: info ? info.realAvailable : null, realHint: info?.realHint }}
          vertical={{ value: vertical, onChange: setVertical, options: story ? story.verticals : ["airlines"] }}
          theme={{ value: theme, onChange: setTheme }}
          fontSize={{ value: fontStep, onChange: setFontStep }}
          present={{ active: presenter, onToggle: () => setPresenter((v) => !v) }}
          talkTrack={{ active: tab === "talk", onToggle: () => select("talk") }}
          help={{ href: "https://github.com/curtismu7/observability-LAB#readme" }}
          version={info?.version || null}
          onReset={reset}
        >
          <ShelfLink />
          <VerifyMark id="observability-lab" />
        </TopMenu>
      </header>
      <main className="page">
        {error && <p className="app-error" role="alert">Could not load the lab ({error}). Is the server running?</p>}
        <p className="sr-only" role="status" aria-live="polite" data-testid="status">{resetMsg}</p>
        {!presenter && story && <div className="page-head"><p className="intro">{story.intro}</p></div>}
        {resetMsg && !presenter && <p className="muted" data-testid="notice">{resetMsg}</p>}
        <div id={`panel-${tab}`}>
          {error ? null : !story ? <p className="muted">Loading...</p> : (
            <>
              {presenter && tab !== "talk" && (
                <aside className="presenter-say" data-testid="presenter-say" aria-label="Talk track">
                  {story.talkTrack.filter((t) => ({ logs: ["say-first", "join", "burst"], products: ["say-first", "unverified"], pipeline: ["say-first"], label: ["silence"], alerts: ["burst", "ratio", "real"] }[tab] || ["say-first"]).includes(t.id)).map((t) => <p key={t.id}><strong>{t.title}.</strong> {t.say}</p>)}
                </aside>
              )}
              {tab === "logs" && <LogStream key={vertical} story={story} info={info} dataSignal={dataSignal} requestedId={requested} onSelect={pickScenario} onChanged={bump} />}
              {tab === "products" && <Products story={story} info={info} />}
              {tab === "pipeline" && <DiagramTab vertical={vertical} resetSignal={dataSignal} />}
              {tab === "label" && <LabelLab story={story} info={info} dataSignal={dataSignal} onChanged={bump} />}
              {tab === "alerts" && <Alerts info={info} dataSignal={dataSignal} onChanged={bump} />}
              {tab === "searches" && <Searches info={info} />}
              {tab === "talk" && <TalkTrack talk={story.talkTrack} />}
            </>
          )}
        </div>
      </main>
      <ModeModal mode={info ? (real ? "real" : "mock") : null} lines={MODE_LINES} storageKey="obs-mode" />
    </div>
  );
}
