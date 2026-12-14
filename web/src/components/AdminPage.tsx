import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { apiFetch, initAccount, useAccount } from "../lib/account";
import { PROVIDERS, type ProviderId } from "../lib/providers";
import { Avatar, SignInButton } from "./AccountMenu";
import { Header } from "./Header";
import { AlertIcon, BoltIcon, ChartIcon, SearchIcon, SettingsIcon, UsersIcon } from "./Icons";
import { alertId, InlineAlert } from "./InlineAlert";

/* Shapes returned by functions/src/api.ts. */
interface Member {
  email: string;
  displayName: string | null;
  photoURL: string | null;
  allowed: boolean;
  isAdmin: boolean;
  allowedChangedBy: string | null;
  allowedChangedAt: string | null;
  firstLoginAt: string | null;
  lastLoginAt: string | null;
  loginCount: number;
  requests: number;
  costUsd: number;
  lastUsedAt: string | null;
}

interface DayRow {
  day: string;
  requests: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  searches: number;
  costUsd: number;
  unpricedRequests: number;
}

interface UsageReport {
  from: string;
  to: string;
  days: DayRow[];
  totals: { requests: number; errors: number; inputTokens: number; outputTokens: number; searches: number; costUsd: number; unpricedRequests: number; activeUsers: number };
  byModel: { model: string; requests: number; costUsd: number; inputTokens: number; outputTokens: number; searches: number }[];
  byUser: { email: string; requests: number; costUsd: number }[];
  recent: { at: string; email: string; model: string; status: number; inputTokens: number; outputTokens: number; searches: number; costUsd: number | null; durationMs: number }[];
}

interface Price {
  input: number;
  output: number;
  cachedInput?: number;
  perSearch?: number;
}

interface SizeLimits {
  maxImagesPerRequest: number;
  maxImageKB: number;
  maxRequestKB: number;
}

interface SpendLimits {
  dailySpendLimitUsd: number;
  monthlySpendLimitUsd: number;
}

interface SettingsView {
  settings: { dailyRequestLimit: number; prices: Record<string, Price>; useDecisionModel: boolean } & SizeLimits & SpendLimits;
  defaultPrices: Record<string, Price>;
  defaultSizeLimits: SizeLimits;
  /** What a request for a model with no price counts as toward the spending limits. */
  unpricedRequestUsd: number;
  managed: { provider: ProviderId; model: string; reviewModel: string; decisionModel: string | null; configured: boolean };
}

/* ─── Formatting ─────────────────────────────────────────── */

const number = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function usd(n: number): string {
  if (n === 0) return "$0.00";
  if (Math.abs(n) >= 1) return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (Math.abs(n) < 0.0001) return "<$0.0001";
  return `$${n.toFixed(4).replace(/0+$/, "").replace(/\.$/, ".00")}`;
}

function ago(iso: string | null): string {
  if (!iso) return "never";
  const seconds = (Date.parse(iso) - alertId()) / 1000;
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [["year", 31_536_000], ["month", 2_592_000], ["day", 86_400], ["hour", 3600], ["minute", 60]];
  for (const [unit, size] of units) if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
  return "just now";
}

const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/* ─── Page ───────────────────────────────────────────────── */

type Tab = "people" | "usage" | "settings";
const TABS: { id: Tab; label: string; Icon: typeof UsersIcon }[] = [
  { id: "people", label: "People", Icon: UsersIcon },
  { id: "usage", label: "Usage & costs", Icon: ChartIcon },
  { id: "settings", label: "Settings", Icon: SettingsIcon },
];

export function AdminPage() {
  const account = useAccount();
  const [tab, setTab] = useState<Tab>(() => (TABS.some((t) => `#${t.id}` === window.location.hash) ? (window.location.hash.slice(1) as Tab) : "people"));

  useEffect(initAccount, []);
  useEffect(() => {
    history.replaceState(null, "", `#${tab}`);
  }, [tab]);

  let body: ReactNode;
  if (account.status === "loading" || (account.status === "signedIn" && !account.session && !account.error)) {
    body = <section className="card"><p className="muted">Loading…</p></section>;
  } else if (account.status === "signedOut") {
    body = (
      <section className="card">
        <h1>Admin</h1>
        <p>Sign in with an admin account to manage access and see usage.</p>
        <SignInButton className="" />
      </section>
    );
  } else if (!account.session?.isAdmin) {
    body = (
      <section className="card">
        <h1>Admin</h1>
        <p>{account.error ?? `${account.email} isn't an admin of this site.`}</p>
        <a className="button secondary" href="/">Back to the app</a>
      </section>
    );
  } else {
    body = (
      <>
        <div className="tabs" role="tablist" aria-label="Admin sections">
          {TABS.map(({ id, label, Icon }) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className="ghost" onClick={() => setTab(id)}>
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
        {tab === "people" && <PeopleTab self={account.session.email} />}
        {tab === "usage" && <UsageTab />}
        {tab === "settings" && <SettingsTab />}
      </>
    );
  }

  return (
    <div className="app admin">
      <Header account={account} />
      <main id="main" tabIndex={-1}>{body}</main>
    </div>
  );
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? <InlineAlert>{error}</InlineAlert> : null;
}

/* ─── People ─────────────────────────────────────────────── */

type Filter = "all" | "allowed" | "waiting";

function PeopleTab({ self }: { self: string }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ email: string; message: string; id: number } | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [newEmail, setNewEmail] = useState("");
  const id = useId();

  const load = useCallback(() => {
    apiFetch<{ members: Member[] }>("/api/admin/members").then(
      (r) => setMembers(r.members),
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(load, [load]);

  /** From a switch in the list, its error shows in that person's row; from the form, below the form. */
  async function setAccess(email: string, allowed: boolean, fromRow = false) {
    setBusy((b) => new Set(b).add(email));
    setError(null);
    setRowError(null);
    try {
      const { member } = await apiFetch<{ member: Member }>("/api/admin/members", { method: "POST", body: { email, allowed } });
      setMembers((list) => {
        const rest = (list ?? []).filter((m) => m.email !== member.email);
        return list?.some((m) => m.email === member.email) ? (list ?? []).map((m) => (m.email === member.email ? member : m)) : [member, ...rest];
      });
    } catch (e) {
      const message = (e as Error).message;
      if (fromRow) setRowError({ email, message, id: alertId() });
      else setError(message);
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        next.delete(email);
        return next;
      });
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const email = newEmail.trim().toLowerCase();
    if (!email) return;
    await setAccess(email, true);
    setNewEmail("");
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (members ?? []).filter((m) => {
      const hasAccess = m.isAdmin || m.allowed;
      if (filter === "allowed" && !hasAccess) return false;
      if (filter === "waiting" && hasAccess) return false;
      return !q || m.email.includes(q) || (m.displayName ?? "").toLowerCase().includes(q);
    });
  }, [members, query, filter]);

  const counts = useMemo(() => {
    const list = members ?? [];
    const allowed = list.filter((m) => m.isAdmin || m.allowed).length;
    return { all: list.length, allowed, waiting: list.length - allowed };
  }, [members]);

  return (
    <section className="card" aria-labelledby={`${id}-h`}>
      <div className="card-head">
        <span className="card-icon"><UsersIcon /></span>
        <h1 id={`${id}-h`} className="admin-title">People</h1>
      </div>
      <p className="hint">
        Everyone who has signed in. People with access can use the included AI; everyone else can still use their own API
        key. You can also give access to an email before that person signs in.
      </p>

      <form className="row add-member" onSubmit={add}>
        <div>
          <label htmlFor={`${id}-add`}>Give access to an email</label>
          <input id={`${id}-add`} type="email" value={newEmail} placeholder="name@gmail.com" autoComplete="off" onChange={(e) => setNewEmail(e.target.value)} />
        </div>
        <button type="submit" disabled={!newEmail.trim()}>Give access</button>
      </form>

      <ErrorLine error={error} />

      <div className="people-tools">
        <div className="search-field">
          <SearchIcon size={18} />
          <input type="search" aria-label="Search people" placeholder="Search by name or email" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="segmented" role="group" aria-label="Show">
          {(
            [
              ["all", `All (${counts.all})`],
              ["allowed", `With access (${counts.allowed})`],
              ["waiting", `Without (${counts.waiting})`],
            ] as const
          ).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {!members ? (
        !error && <p className="muted">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="muted">No one matches.</p>
      ) : (
        <ul className="people" data-testid="people">
          {shown.map((m) => {
            const name = m.displayName || m.email;
            const hasAccess = m.isAdmin || m.allowed;
            return (
              <li key={m.email} data-email={m.email}>
                <Avatar name={name} photoURL={m.photoURL} size={36} />
                <div className="person">
                  <strong>
                    {name}
                    {m.isAdmin && <span className="badge">Admin</span>}
                    {m.email === self && <span className="badge quiet">You</span>}
                  </strong>
                  {m.displayName && <span className="muted">{m.email}</span>}
                  <span className="person-meta">
                    {m.lastLoginAt ? `Last seen ${ago(m.lastLoginAt)} · ${number.format(m.loginCount)} visit${m.loginCount === 1 ? "" : "s"}` : "Hasn't signed in yet"}
                    {m.requests > 0 && ` · ${number.format(m.requests)} AI requests · ${usd(m.costUsd)}`}
                  </span>
                </div>
                <label className="switch" title={m.isAdmin ? "Admins always have access" : undefined}>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={hasAccess}
                    disabled={m.isAdmin || busy.has(m.email)}
                    onChange={(e) => void setAccess(m.email, e.target.checked, true)}
                    aria-label={`Included AI access for ${m.email}`}
                  />
                  <span>{hasAccess ? "Access" : "No access"}</span>
                </label>
                {rowError?.email === m.email && (
                  <div className="row-alert">
                    <InlineAlert key={rowError.id}>{rowError.message}</InlineAlert>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ─── Usage ──────────────────────────────────────────────── */

const BILLING_LINKS: Record<ProviderId, { label: string; url: string }> = {
  anthropic: { label: "See actual spend in the Claude Console", url: "https://platform.claude.com/" },
  openai: { label: "See actual spend in the OpenAI dashboard", url: "https://platform.openai.com/usage" },
  gemini: { label: "See actual spend in Google Cloud Billing", url: "https://console.cloud.google.com/billing" },
};

function UsageTab() {
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [provider, setProvider] = useState<ProviderId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [metric, setMetric] = useState<"costUsd" | "requests">("costUsd");
  const id = useId();

  useEffect(() => {
    setError(null);
    apiFetch<UsageReport>(`/api/admin/usage?days=${days}`).then(setReport, (e: Error) => setError(e.message));
  }, [days]);
  useEffect(() => {
    apiFetch<SettingsView>("/api/admin/settings").then((s) => setProvider(s.managed.provider), () => {});
  }, []);

  const t = report?.totals;
  return (
    <section className="card usage" aria-labelledby={`${id}-h`}>
      <div className="card-head spread">
        <div className="card-head">
          <span className="card-icon"><ChartIcon /></span>
          <h1 id={`${id}-h`} className="admin-title">Usage & costs</h1>
        </div>
        <div className="segmented" role="group" aria-label="Period">
          {[7, 30, 90].map((n) => (
            <button key={n} type="button" aria-pressed={days === n} onClick={() => setDays(n)}>
              {n} days
            </button>
          ))}
        </div>
      </div>
      <p className="hint">
        Included-AI requests only (people using their own keys pay their provider directly and aren't counted). Costs are
        estimates from token counts and the prices in Settings; the provider's bill is the final word.
        {provider && (
          <>
            {" "}
            <a href={BILLING_LINKS[provider].url} target="_blank" rel="noopener noreferrer">{BILLING_LINKS[provider].label}</a>.
          </>
        )}
      </p>

      <ErrorLine error={error} />
      {!report || !t ? (
        !error && <p className="muted">Loading…</p>
      ) : (
        <>
          <div className="stats" data-testid="usage-totals">
            <Stat label="Estimated cost" value={usd(t.costUsd)} sub={t.requests ? `${usd(t.costUsd / Math.max(1, t.requests / 3))} per guide (≈3 requests)` : undefined} />
            <Stat label="AI requests" value={number.format(t.requests)} sub={t.errors ? `${number.format(t.errors)} failed` : undefined} />
            <Stat label="People" value={number.format(t.activeUsers)} sub="used the included AI" />
            <Stat label="Web searches" value={number.format(t.searches)} sub={`${compact.format(t.inputTokens)} in · ${compact.format(t.outputTokens)} out tokens`} />
          </div>

          {t.unpricedRequests > 0 && (
            <div className="notice" role="status">
              <AlertIcon size={18} />
              <span>
                {number.format(t.unpricedRequests)} request{t.unpricedRequests === 1 ? "" : "s"} used a model with no price set, so the
                cost above is too low. Add its price in Settings.
              </span>
            </div>
          )}

          <div className="chart-head">
            <h2>By day</h2>
            <div className="segmented small" role="group" aria-label="Chart shows">
              <button type="button" aria-pressed={metric === "costUsd"} onClick={() => setMetric("costUsd")}>Cost</button>
              <button type="button" aria-pressed={metric === "requests"} onClick={() => setMetric("requests")}>Requests</button>
            </div>
          </div>
          <DailyBars days={report.days} metric={metric} />

          <h2>By model</h2>
          {report.byModel.length === 0 ? (
            <p className="muted">No requests in this period.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Model</th><th className="num">Requests</th><th className="num">Tokens in</th><th className="num">Tokens out</th><th className="num">Searches</th><th className="num">Est. cost</th></tr>
                </thead>
                <tbody>
                  {report.byModel.map((m) => (
                    <tr key={m.model}>
                      <td><code>{m.model}</code></td>
                      <td className="num">{number.format(m.requests)}</td>
                      <td className="num">{compact.format(m.inputTokens)}</td>
                      <td className="num">{compact.format(m.outputTokens)}</td>
                      <td className="num">{number.format(m.searches)}</td>
                      <td className="num">{usd(m.costUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h2>By person</h2>
          {report.byUser.length === 0 ? (
            <p className="muted">No requests in this period.</p>
          ) : (
            <div className="table-wrap">
              <table data-testid="usage-by-person">
                <thead>
                  <tr><th>Person</th><th className="num">Requests</th><th className="num">≈ Guides</th><th className="num">Est. cost</th></tr>
                </thead>
                <tbody>
                  {report.byUser.map((u) => (
                    <tr key={u.email}>
                      <td>{u.email}</td>
                      <td className="num">{number.format(u.requests)}</td>
                      <td className="num">{number.format(Math.round(u.requests / 3))}</td>
                      <td className="num">{usd(u.costUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h2>Latest requests</h2>
          {report.recent.length === 0 ? (
            <p className="muted">None yet.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>When</th><th>Person</th><th>Model</th><th className="num">Status</th><th className="num">Tokens</th><th className="num">Time</th><th className="num">Est. cost</th></tr>
                </thead>
                <tbody>
                  {report.recent.map((r, i) => (
                    <tr key={`${r.at}-${i}`}>
                      <td title={new Date(r.at).toLocaleString()}>{ago(r.at)}</td>
                      <td>{r.email}</td>
                      <td><code>{r.model}</code></td>
                      <td className={`num${r.status >= 400 ? " bad" : ""}`}>{r.status}</td>
                      <td className="num">{compact.format(r.inputTokens + r.outputTokens)}</td>
                      <td className="num">{(r.durationMs / 1000).toFixed(1)}s</td>
                      <td className="num">{r.costUsd === null ? "no price" : usd(r.costUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
}

/** A nice round axis maximum and three gridline values. */
function ticks(max: number): number[] {
  if (max <= 0) return [0];
  const step0 = max / 3;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0)!;
  return [0, step, step * 2, step * 3];
}

/** Daily bars for one measure. Single series: no legend; a tooltip on each day; the tables below have the numbers. */
function DailyBars({ days, metric }: { days: DayRow[]; metric: "costUsd" | "requests" }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setWidth(Math.max(240, Math.floor(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const height = 200;
  const pad = { top: 10, right: 4, bottom: 24, left: metric === "costUsd" ? 52 : 36 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const values = days.map((d) => d[metric]);
  const grid = ticks(Math.max(...values, 0));
  const top = grid.at(-1) || 1;
  const band = innerW / days.length;
  const barW = Math.max(1, Math.min(band - 2, 28));
  const fmt = (v: number) => (metric === "costUsd" ? usd(v) : number.format(v));
  const y = (v: number) => pad.top + innerH - (v / top) * innerH;
  const labelEvery = Math.ceil(days.length / Math.max(2, Math.floor(innerW / 64)));

  const hovered = hover === null ? null : days[hover];
  return (
    <div className="chart" ref={wrap} onMouseLeave={() => setHover(null)}>
      <svg width={width} height={height} role="img" aria-label={`${metric === "costUsd" ? "Estimated cost" : "AI requests"} per day`}>
        {grid.map((g) => (
          <g key={g}>
            <line className="grid" x1={pad.left} x2={width - pad.right} y1={y(g)} y2={y(g)} />
            <text className="axis" x={pad.left - 8} y={y(g)} dy="0.32em" textAnchor="end">{fmt(g)}</text>
          </g>
        ))}
        {days.map((d, i) => {
          const v = d[metric];
          const x = pad.left + i * band + (band - barW) / 2;
          const h = Math.max(0, y(0) - y(v));
          const r = Math.min(4, barW / 2, h);
          const base = y(0);
          return (
            <g key={d.day}>
              {h > 0 && (
                <path
                  className={`bar${hover === i ? " active" : ""}`}
                  d={`M${x},${base} V${base - h + r} Q${x},${base - h} ${x + r},${base - h} H${x + barW - r} Q${x + barW},${base - h} ${x + barW},${base - h + r} V${base} Z`}
                />
              )}
              {/* Hit target: the whole day's column, bigger than the bar. */}
              <rect
                x={pad.left + i * band}
                y={pad.top}
                width={band}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                tabIndex={0}
                aria-label={`${shortDay(d.day)}: ${fmt(v)}`}
              />
              {i % labelEvery === 0 && (
                <text className="axis" x={pad.left + i * band + band / 2} y={height - 6} textAnchor="middle">{shortDay(d.day)}</text>
              )}
            </g>
          );
        })}
        <line className="baseline" x1={pad.left} x2={width - pad.right} y1={y(0)} y2={y(0)} />
      </svg>
      {hovered && hover !== null && (
        <div
          className="chart-tip"
          style={{ left: Math.min(Math.max(pad.left + hover * band + band / 2, 80), width - 80), top: Math.max(0, y(hovered[metric]) - 8) }}
        >
          <strong>{shortDay(hovered.day)}</strong>
          <span>{usd(hovered.costUsd)} est.</span>
          <span>{number.format(hovered.requests)} requests{hovered.errors ? ` (${hovered.errors} failed)` : ""}</span>
          <span>{number.format(hovered.searches)} searches</span>
        </div>
      )}
    </div>
  );
}

/* ─── Settings ───────────────────────────────────────────── */

interface PriceRow {
  key: number;
  model: string;
  input: string;
  cachedInput: string;
  output: string;
  perSearch: string;
}

let rowKey = 0;
/** Same rule as functions/src/usage.ts: the same model, or a dated or preview version of it. */
const priceCovers = (key: string, model: string) =>
  model === key || (model.startsWith(key) && /^-(\d{3}|preview|latest|exp)/.test(model.slice(key.length)));

const toRows = (prices: Record<string, Price>): PriceRow[] =>
  Object.entries(prices).map(([model, p]) => ({
    key: rowKey++,
    model,
    input: String(p.input),
    cachedInput: p.cachedInput === undefined ? "" : String(p.cachedInput),
    output: String(p.output),
    perSearch: p.perSearch === undefined ? "" : String(p.perSearch),
  }));

const toSizeFields = (s: SizeLimits): Record<keyof SizeLimits, string> => ({
  maxImagesPerRequest: String(s.maxImagesPerRequest),
  maxImageKB: String(s.maxImageKB),
  maxRequestKB: String(s.maxRequestKB),
});

function SettingsTab() {
  const [view, setView] = useState<SettingsView | null>(null);
  const [limit, setLimit] = useState("");
  const [rows, setRows] = useState<PriceRow[]>([]);
  const [sizes, setSizes] = useState<Record<keyof SizeLimits, string>>({ maxImagesPerRequest: "", maxImageKB: "", maxRequestKB: "" });
  const [spend, setSpend] = useState<Record<keyof SpendLimits, string>>({ dailySpendLimitUsd: "", monthlySpendLimitUsd: "" });
  const [useDecision, setUseDecision] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const id = useId();

  function apply(v: SettingsView) {
    setView(v);
    setLimit(String(v.settings.dailyRequestLimit));
    setRows(toRows(v.settings.prices));
    setSizes(toSizeFields(v.settings));
    setSpend({ dailySpendLimitUsd: String(v.settings.dailySpendLimitUsd), monthlySpendLimitUsd: String(v.settings.monthlySpendLimitUsd) });
    setUseDecision(v.settings.useDecisionModel);
  }

  useEffect(() => {
    apiFetch<SettingsView>("/api/admin/settings").then(apply, (e: Error) => setError(e.message));
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    const prices: Record<string, Price> = {};
    const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
    for (const r of rows) {
      const model = r.model.trim();
      if (!model) continue;
      const p = { input: num(r.input), output: num(r.output), cachedInput: num(r.cachedInput), perSearch: num(r.perSearch) };
      if (p.input === undefined || p.output === undefined || Object.values(p).some((v) => v !== undefined && !(Number.isFinite(v) && v >= 0))) {
        return setError(`Check the prices for ${model}: input and output are required, and all prices must be numbers.`);
      }
      prices[model] = {
        input: p.input,
        output: p.output,
        ...(p.cachedInput !== undefined ? { cachedInput: p.cachedInput } : {}),
        ...(p.perSearch !== undefined ? { perSearch: p.perSearch } : {}),
      };
    }
    setSaving(true);
    try {
      apply(await apiFetch<SettingsView>("/api/admin/settings", {
        method: "PUT",
        body: {
          dailyRequestLimit: Number(limit),
          prices,
          maxImagesPerRequest: Number(sizes.maxImagesPerRequest),
          maxImageKB: Number(sizes.maxImageKB),
          maxRequestKB: Number(sizes.maxRequestKB),
          dailySpendLimitUsd: Number(spend.dailySpendLimitUsd),
          monthlySpendLimitUsd: Number(spend.monthlySpendLimitUsd),
          useDecisionModel: useDecision,
        },
      }));
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const update = (key: number, field: keyof Omit<PriceRow, "key">, value: string) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, [field]: value } : r)));

  if (!view) {
    return (
      <section className="card">
        <ErrorLine error={error} />
        {!error && <p className="muted">Loading…</p>}
      </section>
    );
  }

  const m = view.managed;
  const unpricedModels = [m.model, m.reviewModel, ...(m.decisionModel && useDecision ? [m.decisionModel] : [])].filter((model) => !rows.some((r) => r.model.trim() && priceCovers(r.model.trim(), model)));
  return (
    <form className="card admin-settings" onSubmit={save} aria-labelledby={`${id}-h`}>
      <div className="card-head">
        <span className="card-icon"><SettingsIcon /></span>
        <h1 id={`${id}-h`} className="admin-title">Settings</h1>
      </div>

      <h2>Included AI</h2>
      <dl className="facts">
        <dt>Provider</dt>
        <dd>{PROVIDERS[m.provider].label}</dd>
        <dt>Identifying covers</dt>
        <dd><code>{m.model}</code></dd>
        <dt>Writing guides</dt>
        <dd><code>{m.reviewModel}</code></dd>
        <dt>Fast mode</dt>
        <dd>
          {m.decisionModel && view.settings.useDecisionModel ? (
            <><code>{m.model}</code> reads the cover, then <code>{m.decisionModel}</code> answers</>
          ) : (
            <><code>{m.model}</code> with web search</>
          )}
        </dd>
        <dt>Status</dt>
        <dd className={m.configured ? "good" : "caution"}>{m.configured ? "On" : "Off: MANAGED_AI_ENABLED isn't true"}</dd>
      </dl>
      <p className="hint">
        These come from the deployment (see docs/DEPLOYMENT.md, "Included AI"). The key lives in Secret Manager and never
        reaches browsers. If scans say the included AI isn't set up while this says On, the key hasn't been added yet.
      </p>

      {m.decisionModel && (
        <label className={`fast-toggle admin-fast${useDecision ? " on" : ""}`} data-testid="admin-decision-model">
          <span className="fast-icon" aria-hidden="true">
            <BoltIcon size={18} />
          </span>
          <span className="fast-text">
            <strong>Answer fast mode with {m.decisionModel}</strong>
            <span id={`${id}-decision-sub`}>
              {useDecision
                ? `On: ${m.model} reads the cover, then Gemini's Decisions API answers the quick questions as likelihoods from what it already knows (no web search; input tokens only). If it fails, fast mode searches instead.`
                : `Off: ${m.model} reads the cover, searches the web briefly and answers the quick questions in one request, with sources.`}
            </span>
          </span>
          <span className="switch">
            <input
              type="checkbox"
              role="switch"
              aria-label="Use the decisions model for fast mode"
              aria-describedby={`${id}-decision-sub`}
              checked={useDecision}
              onChange={(e) => setUseDecision(e.target.checked)}
            />
          </span>
        </label>
      )}
      {m.decisionModel && useDecision !== view.settings.useDecisionModel && (
        <p className="hint" data-testid="admin-decision-unsaved">Save to apply. People who have the site open pick it up when they reload.</p>
      )}

      <label htmlFor={`${id}-limit`}>AI requests per person per day</label>
      <input id={`${id}-limit`} type="number" min={0} max={100000} step={1} value={limit} onChange={(e) => setLimit(e.target.value)} />
      <p className="hint">
        A guide takes about 3 requests, so {Number(limit) > 0 ? `${limit} allows about ${Math.max(1, Math.floor(Number(limit) / 3))} guides a day` : "0 means no limit"}.
        Admins have no limit.
      </p>

      <h2>Spending limits</h2>
      <p className="hint">
        The most each person's included-AI requests may cost, in US dollars, estimated from the prices below (a request
        for a model with no price counts as {usd(view.unpricedRequestUsd)}). Each request is checked before it starts, so
        the one that crosses a limit still finishes. Days and months are UTC. 0 means no limit. Admins have no limit.
      </p>
      <div className="size-limits">
        <div>
          <label htmlFor={`${id}-spend-day`}>Per person per day ($)</label>
          <input id={`${id}-spend-day`} type="number" min={0} max={10000} step={0.01} value={spend.dailySpendLimitUsd} onChange={(e) => setSpend((s) => ({ ...s, dailySpendLimitUsd: e.target.value }))} />
        </div>
        <div>
          <label htmlFor={`${id}-spend-month`}>Per person per month ($)</label>
          <input id={`${id}-spend-month`} type="number" min={0} max={10000} step={0.01} value={spend.monthlySpendLimitUsd} onChange={(e) => setSpend((s) => ({ ...s, monthlySpendLimitUsd: e.target.value }))} />
        </div>
      </div>

      <h2>Size limits</h2>
      <p className="hint">
        These stop anyone from sending large or many images, or very long requests, on the site's key. The app sends one
        photo per scan, shrunk to 1024 px (usually 100–400 KB), so the defaults leave plenty of room. They apply to admins too.
      </p>
      <div className="size-limits">
        <div>
          <label htmlFor={`${id}-images`}>Photos per request</label>
          <input id={`${id}-images`} type="number" min={1} max={10} step={1} value={sizes.maxImagesPerRequest} onChange={(e) => setSizes((s) => ({ ...s, maxImagesPerRequest: e.target.value }))} />
        </div>
        <div>
          <label htmlFor={`${id}-image-kb`}>Largest photo (KB)</label>
          <input id={`${id}-image-kb`} type="number" min={500} max={7168} step={1} value={sizes.maxImageKB} onChange={(e) => setSizes((s) => ({ ...s, maxImageKB: e.target.value }))} />
        </div>
        <div>
          <label htmlFor={`${id}-request-kb`}>Largest request (KB)</label>
          <input id={`${id}-request-kb`} type="number" min={1024} max={10240} step={1} value={sizes.maxRequestKB} onChange={(e) => setSizes((s) => ({ ...s, maxRequestKB: e.target.value }))} />
        </div>
      </div>
      <p className="hint">
        Photos are sent as base64, which is a third larger, so the largest request should stay above the largest photo
        × 1.34 plus room for the text.
      </p>
      <div className="actions tight">
        <button type="button" className="secondary" onClick={() => setSizes(toSizeFields(view.defaultSizeLimits))}>
          Restore default limits
        </button>
      </div>

      <h2>Prices</h2>
      <p className="hint">
        US dollars per million tokens, and per web search. Used to estimate costs and for the spending limits. A model
        name also covers its dated and preview versions (such as <code>gpt-5.5-2026-03-05</code>), not other models that
        start the same way. Check your provider's price list.
      </p>
      {unpricedModels.length > 0 && (
        <p className="field-error">
          No price set for {unpricedModels.join(" and ")}, so {unpricedModels.length > 1 ? "their" : "its"} costs show as
          “no price”, and each request counts as {usd(view.unpricedRequestUsd)} toward the spending limits. Add{" "}
          {unpricedModels.length > 1 ? "their prices" : "its price"} so the limits match what it really costs.
        </p>
      )}
      <div className="table-wrap">
        <table className="price-table">
          <thead>
            <tr><th>Model</th><th>Input</th><th>Cached input</th><th>Output</th><th>Per search</th><th><span className="visually-hidden">Remove</span></th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td><input aria-label="Model" value={r.model} spellCheck={false} onChange={(e) => update(r.key, "model", e.target.value)} /></td>
                <td><input aria-label={`Input price for ${r.model}`} inputMode="decimal" value={r.input} onChange={(e) => update(r.key, "input", e.target.value)} /></td>
                <td><input aria-label={`Cached input price for ${r.model}`} inputMode="decimal" placeholder="= input" value={r.cachedInput} onChange={(e) => update(r.key, "cachedInput", e.target.value)} /></td>
                <td><input aria-label={`Output price for ${r.model}`} inputMode="decimal" value={r.output} onChange={(e) => update(r.key, "output", e.target.value)} /></td>
                <td><input aria-label={`Price per search for ${r.model}`} inputMode="decimal" placeholder="0" value={r.perSearch} onChange={(e) => update(r.key, "perSearch", e.target.value)} /></td>
                <td>
                  <button type="button" className="link" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="actions tight">
        <button type="button" className="secondary" onClick={() => setRows((rs) => [...rs, ...toRows({ "": { input: 0, output: 0 } }).map((r) => ({ ...r, input: "", output: "" }))])}>
          Add a model
        </button>
        <button type="button" className="secondary" onClick={() => setRows(toRows(view.defaultPrices))}>
          Restore default prices
        </button>
      </div>

      <ErrorLine error={error} />
      <div className="actions">
        <button type="submit" disabled={saving}>{saving ? "Saving…" : "Save settings"}</button>
        {saved && <span className="saved good" role="status">Saved</span>}
      </div>
    </form>
  );
}
