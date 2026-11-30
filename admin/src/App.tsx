import { useCallback, useEffect, useRef, useState } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { Api, ApiError } from "./api";
import { AccountSetup, Login, Mfa } from "./Auth";
import { clearPendingSetup, rememberPendingSetup } from "./accountSetup";
import { Notice, message } from "./ui";
import type { Me } from "./types";
import { Settings } from "./Settings";
import { Queue } from "./Queue";
import type { QueueState } from "./Queue";
import { Review } from "./Review";
import { Team } from "./Team";
import { Notifications } from "./Notifications";
import { Generation } from "./Generation";
import { OwnerDashboard } from "./OwnerDashboard";
export interface Route {
  view: string;
  id?: string;
  kind?: string;
  from?: string;
}
const REVIEW_ORIGINS = new Set(["queue", "legacy", "approved", "published", "generation"]);
function route(): Route {
  const p = new URLSearchParams(location.search);
  const from = p.get("from") || undefined;
  return {
    view: p.get("view") || "queue",
    id: p.get("id") || undefined,
    kind: p.get("kind") || undefined,
    from: from && REVIEW_ORIGINS.has(from) ? from : undefined,
  };
}
export function App({
  auth,
  api,
  environment,
  passwordSetup: initialSetup = null,
  initialError = "",
}: {
  auth: SupabaseClient;
  api: Api;
  environment: string;
  passwordSetup?: "invite" | "recovery" | "setup" | null;
  initialError?: string;
}) {
  const [session, setSession] = useState<Session | null>(null),
    [ready, setReady] = useState(false),
    [me, setMe] = useState<Me | null>(null),
    [error, setError] = useState(initialError),
    [setup, setSetup] = useState(initialSetup),
    [current, setCurrent] = useState<Route>(route),
    [theme, setTheme] = useState(
      () => localStorage.getItem("review-theme") || "light",
    ),
    [epoch, setEpoch] = useState(0);
  const account = useRef<string | null>(null),
    dirty = useRef(false),
    sessionRef = useRef<Session | null>(null),
    url = useRef(location.href),
    queueStates = useRef<Record<string, QueueState>>({}),
    reviewJourney = useRef<{ view: string; kind: string; items: { id: string; title: string }[]; index: number } | null>(null);
  const rememberQueue = useCallback((view: string, state: QueueState) => {
    queueStates.current[view] = state;
  }, []);
  const reloadMe = useCallback(async () => {
    try {
      const value = await api.request<Me>("/me");
      setMe(value);
      setError("");
    } catch (e) {
      if (e instanceof ApiError && e.status === 499) return;
      // Keep unsent work mounted through temporary outages. Denials are
      // handled by onDenied, which clears private state and fences requests.
      if (!(e instanceof ApiError && (e.status === 0 || e.status >= 500)))
        setMe(null);
      setError(message(e));
    }
  }, [api]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("review-theme", theme);
  }, [theme]);
  useEffect(() => {
    const {
      data: { subscription },
    } = auth.auth.onAuthStateChange((event, next) => {
      const id = next?.user.id || null;
      const changed = id !== account.current || event === "SIGNED_OUT";
      account.current = id;
      sessionRef.current = next;
      api.setToken(next?.access_token || null, changed, id);
      setSession(next);
      setReady(true);
      if (changed) {
        setMe(null);
        if (event !== "INITIAL_SESSION" && event !== "SIGNED_OUT") setError("");
        dirty.current = false;
        queueStates.current = {};
        reviewJourney.current = null;
        setEpoch((n) => n + 1);
      }
      if (event === "SIGNED_OUT") {
        clearPendingSetup();
        setSetup(null);
      }
      if (event === "PASSWORD_RECOVERY" && next) {
        rememberPendingSetup(next.user.id, "recovery");
        setSetup("recovery");
      }
    });
    api.onDenied = (status) => {
      api.setToken(
        null,
        true,
        status === 401 ? null : sessionRef.current?.user.id || null,
      );
      setMe(null);
      dirty.current = false;
      setEpoch((n) => n + 1);
      setError(
        status === 401
          ? "Your session expired. Sign in again."
          : "Access changed. Refresh account access or contact your administrator.",
      );
      if (status === 401) {
        setSession(null);
        void auth.auth.signOut({ scope: "local" });
      }
    };
    return () => {
      subscription.unsubscribe();
      api.onDenied = () => {};
    };
  }, [auth, api]);
  useEffect(() => {
    if (session && !setup) void reloadMe();
  }, [session?.access_token, setup, reloadMe]);
  useEffect(() => {
    const check = () => {
      if (sessionRef.current && document.visibilityState === "visible")
        void reloadMe();
    };
    const timer = setInterval(check, 60000);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [reloadMe]);
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (dirty.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const pop = () => {
      if (
        dirty.current &&
        !confirm("Leave this page and discard unsaved review changes?")
      ) {
        history.pushState(null, "", url.current);
        return;
      }
      dirty.current = false;
      url.current = location.href;
      setCurrent(route());
    };
    window.addEventListener("beforeunload", before);
    window.addEventListener("popstate", pop);
    return () => {
      window.removeEventListener("beforeunload", before);
      window.removeEventListener("popstate", pop);
    };
  }, []);
  function navigate(next: Route): boolean {
    if (
      dirty.current &&
      !confirm("Leave this page and discard unsaved review changes?")
    )
      return false;
    dirty.current = false;
    if (next.view !== "review") reviewJourney.current = null;
    const p = new URLSearchParams({
      view: next.view,
      ...(next.id ? { id: next.id } : {}),
      ...(next.kind ? { kind: next.kind } : {}),
      ...(next.view === "review" && next.from ? { from: next.from } : {}),
    });
    history.pushState(null, "", "/?" + p);
    url.current = location.href;
    setCurrent(next);
    window.scrollTo(0, 0);
    return true;
  }
  async function signOut() {
    if (
      dirty.current &&
      !confirm("Sign out and discard unsaved review changes?")
    )
      return;
    setError("");
    clearPendingSetup();
    api.setToken(null, true, null);
    sessionRef.current = null;
    setMe(null);
    setSession(null);
    dirty.current = false;
    setEpoch((n) => n + 1);
    const { error } = await auth.auth.signOut();
    if (error) {
      localStorage.removeItem("one-concept-review-auth");
      localStorage.removeItem("one-concept-review-auth-user");
      location.replace("/");
    }
  }
  if (!ready)
    return (
      <div className="startup" role="status">
        Opening One Concept Review…
      </div>
    );
  if (session && setup)
    return (
      <AccountSetup
        auth={auth}
        email={session.user.email || ""}
        flow={setup}
        onPasswordSet={() => {
          clearPendingSetup();
          setSetup(null);
          navigate({ view: "queue" });
        }}
      />
    );
  if (!session)
    return (
      <>
        {error && <Notice error>{error}</Notice>}
        <Login key={epoch} auth={auth} />
      </>
    );
  const can = (cap: string) => !!me?.member.capabilities.includes(cap as never);
  const canReadLessons = can("review") || can("approve") || can("publish");
  const nav = [
    ...(can("manage_reviewers") ? [["owner", "Owner dashboard", "◈"]] : []),
    ["queue", "Review queue", "▤"],
    ["legacy", "Existing lessons", "▧"],
    ["approved", "Approved", "✓"],
    ["published", "Published", "↗"],
    ...(can("request_generation") && can("review")
      ? [["generation", "AI requests", "✧"]]
      : []),
    ...(can("manage_reviewers") ? [["team", "Reviewers", "♧"], ["notifications", "Notifications", "✉"]] : []),
    ["settings", "Settings", "⚙"],
  ];
  const active = !!me?.member.approved_name && !me?.mfa_required;
  const journey = reviewJourney.current;
  const nextLesson = journey?.items[journey.index + 1];
  const previousLesson = journey?.items[journey.index - 1];
  return (
    <div className="workspace">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-mark" src="/one-concept-icon.png" width="43" height="43" alt="" />
          <div>
            One Concept<small>Review workspace</small>
          </div>
        </div>
        <p className="nav-label">WORKSPACE</p>
        <nav aria-label="Main navigation">
          {nav.map(([view, title, icon]) => (
            <button
              key={view}
              className={current.view === view ? "selected" : ""}
              onClick={() => navigate({ view })}
            >
              <span aria-hidden="true">{icon}</span>
              {title}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className="environment">● {environment}</span>
          <p>
            Better lessons.
            <br />
            One thoughtful review at a time.
          </p>
        </div>
      </aside>
      <div className="workspace-body">
        <header className="topbar">
          <span>
            Editorial /{" "}
            <strong>
              {nav.find((x) => x[0] === current.view)?.[1] || "Lesson review"}
            </strong>
          </span>
          <div className="top-actions">
            <span className="environment compact-environment">
              ● {environment}
            </span>
            <button
              className="icon-button"
              aria-label={
                theme === "light" ? "Use dark theme" : "Use light theme"
              }
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            >
              {theme === "light" ? "☾" : "☀"}
            </button>
            <span className="user-name">
              {me?.member.approved_name || session.user.email}
            </span>
            <button onClick={() => void signOut()}>Sign out</button>
          </div>
        </header>
        <main id="main" key={epoch}>
          {error && me && (
            <Notice error>
              Account access could not be refreshed. Your unsent work is
              preserved. {error}{" "}
              <button onClick={() => void reloadMe()}>
                Retry account check
              </button>
            </Notice>
          )}
          {error && !me ? (
            <div className="card narrow">
              <h1>Workspace unavailable</h1>
              <Notice error>{error}</Notice>
              <button
                onClick={() => {
                  void reloadMe();
                }}
              >
                Refresh account access
              </button>
            </div>
          ) : !me ? (
            <Notice>Checking your account…</Notice>
          ) : current.view === "settings" || !me.member.approved_name ? (
            <Settings
              auth={auth}
              api={api}
              me={me}
              reloadMe={reloadMe}
              environment={environment}
            />
          ) : me.mfa_required ? (
            <Mfa auth={auth} onVerified={() => void reloadMe()} />
          ) : active ? (
            <>
              {current.view === "owner" && can("manage_reviewers") ? (
                <OwnerDashboard api={api} environment={environment} canReview={can("review")} navigate={navigate} />
              ) : current.view === "notifications" && can("manage_reviewers") ? (
                <Notifications api={api} />
              ) : current.view === "team" && can("manage_reviewers") ? (
                <Team api={api} me={me} />
              ) : current.view === "generation" &&
                can("request_generation") &&
                can("review") ? (
                <Generation api={api} navigate={navigate} />
              ) : current.view === "review" && current.id && canReadLessons ? (
                <Review
                  key={current.kind + current.id}
                  api={api}
                  me={me}
                  id={current.id}
                  kind={current.kind || "revisions"}
                  backView={current.from || journey?.view}
                  nextLesson={nextLesson}
                  previousLesson={previousLesson}
                  position={journey ? { current: journey.index + 1, total: journey.items.length } : undefined}
                  onMove={(step) => {
                    const currentJourney = reviewJourney.current;
                    if (!currentJourney) return;
                    const item = currentJourney.items[currentJourney.index + step];
                    if (!item) return;
                    if (navigate({ view: "review", id: item.id, kind: currentJourney.kind,
                      from: currentJourney.view }))
                      currentJourney.index += step;
                  }}
                  navigate={navigate}
                  setDirty={(value) => {
                    dirty.current = value;
                  }}
                />
              ) : canReadLessons ? (
                <Queue
                  key={current.view}
                  api={api}
                  me={me}
                  view={current.view}
                  navigate={navigate}
                  initialState={queueStates.current[current.view]}
                  onStateChange={rememberQueue}
                  onOpen={(view, kind, items, index) => {
                    reviewJourney.current = { view, kind, items, index };
                  }}
                />
              ) : (
                <Notice>
                  Your account has no lesson access. Contact the workspace
                  owner.
                </Notice>
              )}
            </>
          ) : null}
        </main>
      </div>
    </div>
  );
}
