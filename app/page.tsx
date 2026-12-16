"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
type User = { name: string; id: string; role: string; roles: string[] };
type Task = {
  id: number;
  status: number;
  version: number;
  returns: number;
  approved: number;
  spec: {
    title: string;
    project: string;
    goal: string;
    acceptance: string;
    assignee: string;
    days: number;
    due: string;
    priority: string;
    difficulty: string;
    projectId?: string;
  };
  history: {
    actor: string;
    kind: string;
    at: string;
    detail: { note: string; tests?: string; revision?: string };
  }[];
};
type Board = {
  me: User;
  users: User[];
  projects: { id: string; name: string; owner: string }[];
  tasks: Task[];
};
type AuthConfig = { mode: "local" | "supabase"; url: string; anonKey: string };
const labels: Record<string, string> = {
  assign: "派发",
  claim: "领取",
  progress: "同步进度",
  submit: "提交验收",
  pass: "初审通过",
  fail: "初审打回",
  reject: "打回",
  accept: "验收通过",
};
const stages = ["待办", "开发中", "验收中", "已完成"];
export default function Page() {
  const [key, setKey] = useState(""),
    [board, setBoard] = useState<Board>(),
    [id, select] = useState<number>(),
    [err, error] = useState(""),
    [busy, setBusy] = useState(false);
  const [owner, setOwner] = useState("lin");
  const [viewAll, setViewAll] = useState(false);
  const [mode, setMode] = useState<AuthConfig["mode"] | null>(null);
  const supabase = useRef<SupabaseClient | null>(null),
    loaded = useRef(""),
    org = useRef("");
  // 登录身份变化时整体重置客户端状态，避免残留前一账号的看板缓存。
  function resetAll(message = "") {
    loaded.current = "";
    org.current = "";
    setBoard(undefined);
    select(undefined);
    setOwner("lin");
    setViewAll(false);
    error(message);
  }
  const task = board?.tasks.find((t) => t.id === id),
    roles = board?.me.roles ?? [],
    isDev = roles.includes("dev"),
    isReview = roles.includes("review"),
    isTl = roles.includes("tl");
  // 看板聚合：全部计数（列头、团队负载、待审角标）都基于同一份可见列表，保证一致
  const devScoped = isDev && !isTl,
    visible = board
      ? board.tasks.filter(
          (t) => !devScoped || viewAll || t.spec.assignee === board.me.id,
        )
      : [],
    pending = visible.filter((t) => t.status === 2).length,
    workload = isTl
      ? (board?.users ?? []).map((u) => {
          const list = visible.filter((t) => t.spec.assignee === u.id);
          return {
            id: u.id,
            name: u.name,
            counts: [0, 1, 2, 3].map(
              (s) => list.filter((t) => t.status === s).length,
            ),
            pending: list.filter((t) => t.status === 2).length,
          };
        })
      : [];
  const name = (id: string) => board?.users.find((u) => u.id === id)?.name;
  async function load(path = "", data?: object, override?: string) {
    setBusy(true);
    error("");
    try {
      const request = async (suffix: string, payload?: object) => {
        const send = (token: string) =>
          fetch("/api/tasks" + suffix, {
            method: payload ? "POST" : "GET",
            headers: {
              Authorization: "Bearer " + token,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
          });
        let res = await send((override ?? key).trim());
        // 会话过期时先用刷新令牌续期，再重试一次原请求
        if (res.status === 401 && supabase.current && !override) {
          const { data } = await supabase.current.auth.refreshSession();
          if (data.session) {
            setKey(data.session.access_token);
            res = await send(data.session.access_token);
          }
        }
        const result = await res.json();
        if (!res.ok)
          throw Object.assign(Error(result.error), { status: res.status });
        return result;
      };
      if (data) await request(path, data);
      const next = await request("");
      // 组织变化（换账号或被调整组织）时重置选择与过滤，不残留上一组织的数据
      if (org.current && org.current !== next.me.orgName) {
        select(undefined);
        setOwner("lin");
        setViewAll(false);
      }
      org.current = next.me.orgName;
      setBoard(next);
      if (data) select(undefined);
    } catch (e) {
      if ((e as { status?: number }).status === 401 && supabase.current) {
        resetAll("登录已过期，请重新登录");
        try {
          await supabase.current.auth.signOut();
        } catch {
          // 忽略退出时的网络错误，本地状态已清理
        }
      } else error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    if (task) {
      const kind = (e.nativeEvent as SubmitEvent).submitter?.getAttribute(
        "value",
      );
      if (kind === "progress") {
        delete fields.revision;
        delete fields.tests;
      }
      if (kind)
        void load("/" + id + "/" + kind, { ...fields, version: task.version });
    } else void load("", { ...fields, days: Number(fields.days) });
  }
  useEffect(() => {
    let cancelled = false,
      unsubscribe: (() => void) | undefined;
    void (async () => {
      const cfg = (await fetch("/api/auth/config").then((r) =>
        r.json(),
      )) as AuthConfig;
      if (cancelled) return;
      setMode(cfg.mode);
      if (cfg.mode !== "supabase" || !cfg.url || !cfg.anonKey) return;
      const client = createClient(cfg.url, cfg.anonKey);
      supabase.current = client;
      // OAuth 回跳后在此恢复会话；退出或换账号时清空全部看板状态
      const { data } = client.auth.onAuthStateChange((event, session) => {
        if (cancelled) return;
        if (event === "SIGNED_OUT") {
          resetAll();
          return;
        }
        if (!session) return;
        setKey(session.access_token);
        if (
          (event === "INITIAL_SESSION" || event === "SIGNED_IN") &&
          loaded.current !== session.access_token
        ) {
          loaded.current = session.access_token;
          resetAll();
          void load("", undefined, session.access_token);
        }
      });
      unsubscribe = () => data.subscription.unsubscribe();
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);
  async function signIn() {
    if (!supabase.current) return;
    setBusy(true);
    error("");
    // 保留登录前的完整页面地址，Google 回跳后回到原页面
    const { error: oauth } = await supabase.current.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.href },
    });
    if (oauth) {
      setBusy(false);
      error(oauth.message);
    }
  }
  async function logout() {
    if (mode !== "supabase") {
      location.reload();
      return;
    }
    setBusy(true);
    try {
      // 服务端先撤销当前会话，旧凭据立即失效
      if (key.trim())
        await fetch("/api/auth/logout", {
          method: "POST",
          headers: { Authorization: "Bearer " + key.trim() },
        });
      if (supabase.current) await supabase.current.auth.signOut();
    } catch {
      // 忽略网络错误，本地会话仍需清理
    }
    setKey("");
    resetAll();
    setBusy(false);
  }
  const actions =
    isDev
      ? [["claim"], ["progress", "submit"], [], []][task?.status ?? 0]
      : task?.status !== 2
        ? []
        : isReview
          ? task.approved
            ? []
            : ["pass", "fail"]
          : isTl
            ? task.approved
              ? ["accept", "reject"]
              : ["reject"]
            : [];
  return (
    <main>
      <header>
        <strong>
          <i>↗</i> Xteam
        </strong>
        {board && (
          <div>
            {board.me.name}　
            <button disabled={busy} onClick={() => load()}>
              刷新
            </button>{" "}
            <button onClick={() => void logout()}>退出</button>
          </div>
        )}
      </header>
      {err && <p role="alert">{err}</p>}
      {!board ? (
        <form
          className="login"
          onSubmit={(e) => {
            e.preventDefault();
            load();
          }}
        >
          <small>XTEAM / {mode === "supabase" ? "CLOUD" : "LOCAL"}</small>
          <h1>进入团队工作台</h1>
          {mode === "supabase" ? (
            <button
              type="button"
              disabled={busy}
              className="primary"
              onClick={() => void signIn()}
            >
              使用 Google 登录 →
            </button>
          ) : mode === "local" ? (
            <>
              <label>
                个人访问凭据
                <input
                  type="password"
                  required
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder="输入本地演示凭据"
                />
              </label>
              <button disabled={busy} className="primary">
                进入工作台 →
              </button>
            </>
          ) : (
            <p>正在连接…</p>
          )}
        </form>
      ) : (
        <>
          <section>
            <div>
              <small>WORKSPACE / 01</small>
              <h1>交付看板</h1>
            </div>
            <div>
              {devScoped && (
                <button
                  onClick={() => setViewAll(!viewAll)}
                  disabled={busy}
                  className={viewAll ? undefined : "primary"}
                >
                  {viewAll ? "只看本人" : "看全部可见"}
                </button>
              )}
              {isTl && (
                <button
                  className="primary"
                  onClick={() => {
                    select(0);
                    setOwner(board.projects[0].owner);
                  }}
                >
                  ＋ 派发需求
                </button>
              )}
            </div>
          </section>
          {isTl && (
            <div className="workload">
              <div>
                <small>TEAM LOAD / 团队负载（与看板可见列表一致）</small>
                {pending > 0 && <em className="badge">待审 {pending}</em>}
              </div>
              <ul>
                {workload.map((w) => (
                  <li className={w.pending ? "review" : undefined} key={w.id}>
                    <strong>{w.name}</strong>
                    <span>待办 {w.counts[0]}</span>
                    <span>开发中 {w.counts[1]}</span>
                    <span>验收中 {w.counts[2]}</span>
                    <span>已完成 {w.counts[3]}</span>
                    {w.pending > 0 && <em className="badge">待审 {w.pending}</em>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="grid">
            {stages.map((s, index) => {
              const list = visible.filter((t) => t.status === index);
              // TL 视角：验收列里待独立审核的排在前，待审项置顶
              if (isTl && index === 2)
                list.sort((a, b) => Number(a.approved) - Number(b.approved));
              return (
                <article
                  key={s}
                  className={
                    isTl && index === 2 && pending > 0 ? "attention" : undefined
                  }
                >
                  <h3>
                    {s}　<small>{list.length}</small>
                  </h3>
                  {list.length === 0 && <p>暂无任务</p>}
                  {list.map(({ id, spec, returns, approved }) => (
                    <button
                      key={id}
                      className="card"
                      onClick={() => select(id)}
                    >
                      <small>
                        #{id} · {spec.project}　{spec.priority}
                      </small>
                      <h3>{spec.title}</h3>
                      {returns > 0 && <p>打回 {returns} 次</p>}
                      {index === 2 && (
                        <p>{approved ? "待 TL 确认" : "待独立审核"}</p>
                      )}
                      <footer>
                        {name(spec.assignee)}　T+{spec.days}　{spec.due}
                      </footer>
                    </button>
                  ))}
                </article>
              );
            })}
          </div>
          {(id === 0 || task) && (
            <aside>
              <form key={id} onSubmit={submit}>
                <section>
                  <h2>
                    {task ? "#" + task.id + " " + task.spec.title : "派发需求"}
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      select(undefined);
                      error("");
                    }}
                  >
                    关闭
                  </button>
                </section>
                {!task ? (
                  <>
                    <label>
                      需求标题
                      <input required name="title" maxLength={120} />
                    </label>
                    <label>
                      业务目标
                      <textarea required name="goal" />
                    </label>
                    <label>
                      验收标准
                      <textarea required name="acceptance" />
                    </label>
                    <label>
                      项目
                      <select
                        name="project"
                        onChange={(e) =>
                          setOwner(board.projects[e.target.selectedIndex].owner)
                        }
                      >
                        {board.projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      负责人
                      <select
                        name="assignee"
                        value={owner}
                        onChange={(e) => setOwner(e.target.value)}
                      >
                        {board.users
                          .filter((u) => u.roles.includes("dev"))
                          .map((u) => (
                            <option value={u.id} key={u.id}>
                              {u.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <section>
                      {[
                        ["priority", "优先级", "P1", "P0", "P2", "P3"],
                        [
                          "difficulty",
                          "难度",
                          "简单",
                          "中等",
                          "复杂",
                          "高复杂",
                        ],
                        ["days", "工期", "1", "0", "2", "3"],
                      ].map(([field, title, ...values]) => (
                        <label key={field}>
                          {title}
                          <select name={field}>
                            {values.map((v) => (
                              <option key={v} value={v}>
                                {field === "days" ? "T+" : ""}
                                {v}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </section>
                    <label>
                      交付日期
                      <input required type="date" name="due" />
                    </label>
                    <button disabled={busy} className="primary">
                      确认派发
                    </button>
                  </>
                ) : (
                  <>
                    <small>
                      {name(task.spec.assignee)} · {stages[task.status]} ·{" "}
                      {task.spec.difficulty} · {task.spec.due}
                    </small>
                    <h3>业务目标</h3>
                    <p>{task.spec.goal}</p>
                    <h3>验收标准</h3>
                    <p>{task.spec.acceptance}</p>
                    <h3>活动记录</h3>
                    {task.history.map(({ actor, kind, at, detail }, i) => (
                      <div className="event" key={i}>
                        <small>
                          {name(actor)} · {labels[kind]} · {at} UTC
                        </small>
                        <p>{detail.note}</p>
                        {detail.revision && (
                          <p>
                            版本 {detail.revision}　测试 {detail.tests}
                          </p>
                        )}
                      </div>
                    ))}
                    {!!actions.length && (
                      <>
                        <label>
                          操作说明
                          <textarea required name="note" />
                        </label>
                        {actions.includes("submit") && (
                          <>
                            <label>
                              交付版本（提交验收时必填）
                              <input name="revision" />
                            </label>
                            <label>
                              测试结果
                              <input name="tests" />
                            </label>
                          </>
                        )}
                        {actions.map((a) => (
                          <button
                            disabled={busy}
                            key={a}
                            className="primary"
                            value={a}
                          >
                            {labels[a]}
                          </button>
                        ))}
                      </>
                    )}
                  </>
                )}
                {err && <p role="alert">{err}</p>}
              </form>
            </aside>
          )}
        </>
      )}
    </main>
  );
}
