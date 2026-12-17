import { useState } from "react";
import { Check, Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { api, useMutation, useQuery } from "../../lib/backend";
import { getErrorMessage } from "../../lib/errors";

type ApiKey = {
  id: string;
  name: string;
  key_prefix: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
};

type ApiSession = {
  id: string;
  api_key_id: string;
  token_prefix: string;
  label: string;
  expires_at: string | null;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
};

type AccessList = {
  apiBaseUrl: string;
  docsUrl: string;
  keys: ApiKey[];
  sessions: ApiSession[];
};

function when(value: string | null) {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }).catch(() => setCopied(false));
      }}
      className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant px-2.5 py-1.5 text-xs font-bold text-secondary hover:bg-surface-container"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function SecretBanner({ title, secret, onDismiss }: { title: string; secret: string; onDismiss: () => void }) {
  return (
    <div className="rounded-2xl border border-success/30 bg-success-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-on-surface">{title}</p>
          <p className="mt-1 text-sm text-secondary">Copy it now. It will not be shown again.</p>
        </div>
        <button type="button" onClick={onDismiss} className="text-xs font-bold text-secondary">
          Dismiss
        </button>
      </div>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <code className="block flex-1 break-all rounded-xl bg-white px-3 py-2 font-mono text-xs text-on-surface">{secret}</code>
        <CopyButton value={secret} />
      </div>
    </div>
  );
}

export function ApiAccessPanel() {
  const { data, error, isLoading } = useQuery<AccessList>(api.admin.apiAccess, {});
  const createKey = useMutation<ApiKey & { secret: string }>(api.admin.createApiKey);
  const revokeKey = useMutation(api.admin.revokeApiKey);
  const createSession = useMutation<ApiSession & { secret: string }>(api.admin.createApiSession);
  const revokeSession = useMutation(api.admin.revokeApiSession);
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [keyExpiry, setKeyExpiry] = useState("never");
  const [sessionExpiry, setSessionExpiry] = useState("12");
  const [keyId, setKeyId] = useState("");
  const [busy, setBusy] = useState("");
  const [formError, setFormError] = useState("");
  const [issuedKey, setIssuedKey] = useState("");
  const [issuedSession, setIssuedSession] = useState("");

  async function run(action: string, task: () => Promise<void>) {
    setBusy(action);
    setFormError("");
    try {
      await task();
    } catch (reason) {
      setFormError(getErrorMessage(reason, "Could not update API access."));
    } finally {
      setBusy("");
    }
  }

  if (isLoading) {
    return (
      <div className="grid min-h-[30vh] place-items-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="rounded-2xl border border-danger/20 bg-white p-6 text-sm text-danger">
        {getErrorMessage(error, "Could not load API access.")}
      </div>
    );
  }

  const activeKeys = data.keys.filter((key) => !key.revoked_at && (!key.expires_at || new Date(key.expires_at).getTime() > Date.now()));
  const selectedKey = keyId || activeKeys[0]?.id || "";

  return (
    <section className="space-y-5">
      <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-end">
        <div>
          <h3 className="font-manrope text-xl font-bold tracking-tight text-on-surface">API access</h3>
          <p className="mt-1 max-w-3xl text-sm text-secondary">
            Issue a key, then a session, so another system can read SKU generation images, shoot details, and QC reports.
            Generation and image QA stay in the studio. This API only reads what is already stored.
          </p>
        </div>
        <a
          href={data.docsUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-2 rounded-xl border border-outline-variant bg-white px-4 py-2.5 text-sm font-bold text-primary"
        >
          <KeyRound className="h-4 w-4" />
          Open API docs
        </a>
      </div>

      <div className="rounded-2xl border border-outline-variant/40 bg-white p-4 shadow-sm">
        <p className="text-[10px] font-bold uppercase tracking-widest text-secondary">Base URL</p>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
          <code className="block flex-1 break-all rounded-xl bg-surface-container-low px-3 py-2 font-mono text-sm">{data.apiBaseUrl}</code>
          <CopyButton value={data.apiBaseUrl} />
        </div>
      </div>

      {issuedKey && <SecretBanner title="API key" secret={issuedKey} onDismiss={() => setIssuedKey("")} />}
      {issuedSession && <SecretBanner title="Session token" secret={issuedSession} onDismiss={() => setIssuedSession("")} />}
      {formError && <div className="rounded-xl border border-danger/20 bg-danger-surface p-3 text-sm text-danger">{formError}</div>}

      <div className="grid gap-5 lg:grid-cols-2">
        <form
          className="rounded-2xl border border-outline-variant/40 bg-white p-4 shadow-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void run("key", async () => {
              const created = await createKey({ name, expiresInDays: keyExpiry });
              setIssuedKey(created.secret);
              setName("");
            });
          }}
        >
          <h4 className="font-bold text-on-surface">Create API key</h4>
          <label className="mt-3 block text-xs font-bold text-secondary" htmlFor="api-key-name">Name</label>
          <input
            id="api-key-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="ERP sync"
            maxLength={80}
            className="mt-1 h-10 w-full rounded-xl border border-outline-variant px-3 text-sm outline-none focus:border-primary"
          />
          <label className="mt-3 block text-xs font-bold text-secondary" htmlFor="api-key-expiry">Expires</label>
          <select
            id="api-key-expiry"
            value={keyExpiry}
            onChange={(event) => setKeyExpiry(event.target.value)}
            className="mt-1 h-10 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm outline-none focus:border-primary"
          >
            <option value="never">Never</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
            <option value="365">1 year</option>
          </select>
          <button disabled={busy === "key"} className="mt-3 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
            {busy === "key" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Create API key
          </button>
        </form>

        <form
          className="rounded-2xl border border-outline-variant/40 bg-white p-4 shadow-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void run("session", async () => {
              const created = await createSession({ keyId: selectedKey, label, ttlHours: sessionExpiry === "never" ? null : Number(sessionExpiry) });
              setIssuedSession(created.secret);
              setLabel("");
            });
          }}
        >
          <h4 className="font-bold text-on-surface">Create session</h4>
          <label className="mt-3 block text-xs font-bold text-secondary" htmlFor="api-session-key">API key</label>
          <select
            id="api-session-key"
            value={selectedKey}
            onChange={(event) => setKeyId(event.target.value)}
            className="mt-1 h-10 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm outline-none focus:border-primary"
          >
            {activeKeys.length === 0 && <option value="">Create a key first</option>}
            {activeKeys.map((key) => (
              <option key={key.id} value={key.id}>{key.name} · {key.key_prefix}</option>
            ))}
          </select>
          <div className="mt-3 grid grid-cols-[1fr_120px] gap-2">
            <div>
              <label className="block text-xs font-bold text-secondary" htmlFor="api-session-label">Label</label>
              <input
                id="api-session-label"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="Tonight's import"
                maxLength={80}
                className="mt-1 h-10 w-full rounded-xl border border-outline-variant px-3 text-sm outline-none focus:border-primary"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-secondary" htmlFor="api-session-ttl">Expires</label>
              <select
                id="api-session-ttl"
                value={sessionExpiry}
                onChange={(event) => setSessionExpiry(event.target.value)}
                className="mt-1 h-10 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm outline-none focus:border-primary"
              >
                <option value="never">Never</option>
                <option value="12">12 hours</option>
                <option value="24">24 hours</option>
                <option value="72">72 hours</option>
              </select>
            </div>
          </div>
          <button disabled={busy === "session" || !selectedKey} className="mt-3 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
            {busy === "session" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Create session
          </button>
        </form>
      </div>

      <div className="overflow-hidden rounded-2xl border border-outline-variant/40 bg-white shadow-sm">
        <div className="border-b border-outline-variant/30 px-5 py-3 text-[10px] font-bold uppercase tracking-widest text-secondary">API keys</div>
        {data.keys.length === 0 && <p className="px-5 py-6 text-sm text-secondary">No API keys yet.</p>}
        {data.keys.map((key) => {
          const expired = !key.revoked_at && Boolean(key.expires_at) && new Date(key.expires_at || 0).getTime() <= Date.now();
          const status = key.revoked_at ? "Revoked" : expired ? "Expired" : "Active";
          return (
          <div key={key.id} className="grid items-center gap-3 border-b border-outline-variant/20 px-5 py-3 last:border-b-0 sm:grid-cols-[1.2fr_0.8fr_0.8fr_auto]">
            <div>
              <p className="text-sm font-bold text-on-surface">{key.name}</p>
              <p className="font-mono text-xs text-secondary">{key.key_prefix}…</p>
            </div>
            <p className="text-xs text-secondary">Expires {when(key.expires_at)} · last used {when(key.last_used_at)}</p>
            <p className={`text-xs font-bold ${status === "Active" ? "text-success" : "text-secondary"}`}>{status}</p>
            {status === "Active" && (
              <button
                type="button"
                disabled={busy === key.id}
                onClick={() => {
                  if (!window.confirm(`Revoke ${key.name}? Sessions from this key stop working.`)) return;
                  void run(key.id, async () => {
                    await revokeKey({ keyId: key.id });
                  });
                }}
                className="inline-flex items-center gap-1.5 justify-self-start rounded-lg border border-outline-variant px-2.5 py-1.5 text-xs font-bold text-danger sm:justify-self-end"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Revoke
              </button>
            )}
          </div>
          );
        })}
      </div>

      <div className="overflow-hidden rounded-2xl border border-outline-variant/40 bg-white shadow-sm">
        <div className="border-b border-outline-variant/30 px-5 py-3 text-[10px] font-bold uppercase tracking-widest text-secondary">Sessions</div>
        {data.sessions.length === 0 && <p className="px-5 py-6 text-sm text-secondary">No sessions yet. A session lasts up to 72 hours.</p>}
        {data.sessions.map((session) => {
          const expired = !session.revoked_at && session.expires_at !== null && new Date(session.expires_at).getTime() <= Date.now();
          const status = session.revoked_at ? "Revoked" : expired ? "Expired" : "Live";
          return (
            <div key={session.id} className="grid items-center gap-3 border-b border-outline-variant/20 px-5 py-3 last:border-b-0 sm:grid-cols-[1.2fr_0.8fr_0.6fr_auto]">
              <div>
                <p className="text-sm font-bold text-on-surface">{session.label || "Untitled session"}</p>
                <p className="font-mono text-xs text-secondary">{session.token_prefix}…</p>
              </div>
              <p className="text-xs text-secondary">Expires {when(session.expires_at)}</p>
              <p className={`text-xs font-bold ${status === "Live" ? "text-success" : "text-secondary"}`}>{status}</p>
              {status === "Live" && (
                <button
                  type="button"
                  disabled={busy === session.id}
                  onClick={() => {
                    if (!window.confirm("Revoke this session?")) return;
                    void run(session.id, async () => {
                      await revokeSession({ sessionId: session.id });
                    });
                  }}
                  className="inline-flex items-center gap-1.5 justify-self-start rounded-lg border border-outline-variant px-2.5 py-1.5 text-xs font-bold text-danger sm:justify-self-end"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Revoke
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
