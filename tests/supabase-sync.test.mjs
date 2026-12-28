// Testes completos do modo Supabase (Auth, migração local, sincronização offline-first,
// comunidade Explorar com RLS, Ranking de consistência e acessibilidade WCAG A/AA).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { startServer, openApp, ROOT } from "./helpers.mjs";

const axeSrc = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const catalog = JSON.parse(await readFile(new URL("../data/exercises.json", import.meta.url), "utf8"));
const workoutsSeed = JSON.parse(await readFile(new URL("../data/workouts.json", import.meta.url), "utf8"));

function fakeJwt(sub, email) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub, email, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}

// Servidor mock em memória emulando Auth GoTrue, PostgREST (com RLS) e RPC get_ranking.
async function startSupabaseMock() {
  const db = {
    users: new Map(), // email -> { id, email, password, display_name }
    tokens: new Map(), // access_token -> user
    profiles: new Map(), // id -> row
    workouts: new Map(), // id -> row
    structures: new Map(), // id -> row
    custom_exercises: new Map(), // id -> row
    workout_history: new Map(), // id -> row
    user_app_state: new Map(), // user_id -> row
    groups: catalog.groups.map((g, position) => ({ ...g, position })),
    exercises: catalog.exercises.map((e, position) => ({
      ...e,
      group_id: e.group,
      equipment_any: e.equipmentAny || [],
      equipment_optional: e.equipmentOptional || [],
      time_per_side: Boolean(e.timePerSide),
      position,
    })),
    recoveries: [],
  };

  // Popula treinos e divisões de fábrica (owner_id = null)
  workoutsSeed.workouts.forEach((w) =>
    db.workouts.set(w.id, {
      id: w.id,
      owner_id: null,
      created_by: "MegGym",
      visibility: "public",
      name: w.name,
      description: w.description || "",
      notes: w.notes || "",
      rest_seconds: w.restSeconds || 60,
      items: w.items || [],
      groups: w.groups || [],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    })
  );
  (workoutsSeed.structures || []).forEach((s) =>
    db.structures.set(s.id, {
      id: s.id,
      owner_id: null,
      created_by: "MegGym",
      visibility: "public",
      name: s.name,
      description: s.description || "",
      duration: s.duration ?? null,
      workout_ids: s.workoutIds || [],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    })
  );

  let uuidSeq = 1;
  const nextUuid = () => `00000000-0000-4000-8000-${String(uuidSeq++).padStart(12, "0")}`;
  let offline = false;

  const readBody = (req) =>
    new Promise((resolve) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      });
    });

  const send = (res, status, data) => {
    res.writeHead(status, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
    });
    res.end(data === null ? "" : JSON.stringify(data));
  };

  const authUser = (req) => {
    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : "";
    return db.tokens.get(token) || null;
  };

  function computeRanking(period, currentUid) {
    const now = new Date();
    const todayIso = now.toISOString().slice(0, 10);
    const startOfWeek = new Date(now);
    const day = (startOfWeek.getUTCDay() + 6) % 7;
    startOfWeek.setUTCDate(startOfWeek.getUTCDate() - day);
    const since =
      period === "week"
        ? startOfWeek.toISOString().slice(0, 10)
        : period === "month"
          ? `${todayIso.slice(0, 7)}-01`
          : "1970-01-01";

    const scored = [];
    for (const p of db.profiles.values()) {
      if (!p.ranking_opt_in || !p.onboarded || !String(p.display_name || "").trim()) continue;
      const hist = [...db.workout_history.values()].filter((h) => h.user_id === p.id && h.exercise_count > 0);
      const inPeriod = hist.filter((h) => h.finished_at.slice(0, 10) >= since);
      const activeDays = new Set(inPeriod.map((h) => h.finished_at.slice(0, 10))).size;
      const sessionsCount = inPeriod.length;
      const allDays = [...new Set(hist.map((h) => h.finished_at.slice(0, 10)))].sort().reverse();
      let streakDays = 0;
      if (allDays.length) {
        const diffFromToday = Math.floor((Date.parse(todayIso) - Date.parse(allDays[0])) / 86400000);
        if (diffFromToday <= 1) {
          streakDays = 1;
          for (let i = 1; i < allDays.length; i++) {
            const gap = Math.floor((Date.parse(allDays[i - 1]) - Date.parse(allDays[i])) / 86400000);
            if (gap === 1) streakDays++;
            else break;
          }
        }
      }
      const points = activeDays * 10 + Math.min(sessionsCount, activeDays * 2) * 2 + (activeDays > 0 ? Math.min(streakDays, 30) * 3 : 0);
      if (sessionsCount > 0 || p.id === currentUid) {
        scored.push({
          id: p.id,
          display_name: p.display_name,
          is_me: p.id === currentUid,
          points,
          sessions_count: sessionsCount,
          active_days: activeDays,
          streak_days: streakDays,
        });
      }
    }
    scored.sort((a, b) => b.points - a.points || b.active_days - a.active_days || b.streak_days - a.streak_days || b.sessions_count - a.sessions_count);
    return scored.map((r, i) => ({
      rank_pos: i + 1,
      display_name: r.display_name,
      is_me: r.is_me,
      points: r.points,
      sessions_count: r.sessions_count,
      active_days: r.active_days,
      streak_days: r.streak_days,
    }));
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") return send(res, 204, null);
    if (offline) {
      res.destroy();
      return;
    }

    const u = new URL(req.url, "http://127.0.0.1");
    const path = u.pathname;
    const body = ["POST", "PATCH", "PUT"].includes(req.method) ? await readBody(req) : {};

    // Auth GoTrue
    if (path === "/auth/v1/signup" && req.method === "POST") {
      const email = String(body.email || "").toLowerCase();
      if (db.users.has(email)) return send(res, 400, { error_code: "user_already_exists", msg: "User already registered" });
      const id = nextUuid();
      const displayName = body.data?.display_name || email.split("@")[0];
      const account = { id, email, password: body.password, display_name: displayName };
      db.users.set(email, account);
      db.profiles.set(id, {
        id,
        display_name: displayName,
        age: null,
        sex: "",
        equipment: [],
        style: "energia",
        ranking_opt_in: true,
        onboarded: false,
        tour_done: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      const token = fakeJwt(id, email);
      db.tokens.set(token, account);
      return send(res, 200, { access_token: token, refresh_token: `ref-${id}`, expires_in: 3600, user: { id, email } });
    }

    if (path === "/auth/v1/token" && req.method === "POST") {
      const grant = u.searchParams.get("grant_type");
      if (grant === "password") {
        const email = String(body.email || "").toLowerCase();
        const account = db.users.get(email);
        if (!account || account.password !== body.password) {
          return send(res, 400, { error_code: "invalid_credentials", msg: "Invalid login credentials" });
        }
        const token = fakeJwt(account.id, account.email);
        db.tokens.set(token, account);
        return send(res, 200, { access_token: token, refresh_token: `ref-${account.id}`, expires_in: 3600, user: { id: account.id, email: account.email } });
      }
      return send(res, 400, { msg: "Unsupported grant" });
    }

    if (path === "/auth/v1/recover" && req.method === "POST") {
      db.recoveries.push(body.email);
      return send(res, 200, {});
    }

    if (path === "/auth/v1/logout" && req.method === "POST") {
      return send(res, 204, null);
    }

    // RPC
    if (path === "/rest/v1/rpc/get_ranking" && req.method === "POST") {
      const me = authUser(req);
      if (!me) return send(res, 401, { msg: "Unauthorized" });
      return send(res, 200, computeRanking(body.p_period || "week", me.id));
    }

    // PostgREST
    if (path === "/rest/v1/groups" && req.method === "GET") return send(res, 200, db.groups);
    if (path === "/rest/v1/exercises" && req.method === "GET") return send(res, 200, db.exercises);

    const me = authUser(req);
    if (!me) return send(res, 401, { msg: "Unauthorized" });

    if (path === "/rest/v1/profiles") {
      if (req.method === "GET") {
        const row = db.profiles.get(me.id);
        return send(res, 200, row ? [row] : []);
      }
      if (req.method === "POST") {
        const row = { ...(db.profiles.get(me.id) || {}), ...body, id: me.id };
        db.profiles.set(me.id, row);
        return send(res, 200, [row]);
      }
    }

    if (path === "/rest/v1/user_app_state") {
      if (req.method === "GET") {
        const row = db.user_app_state.get(me.id);
        return send(res, 200, row ? [row] : []);
      }
      if (req.method === "POST") {
        const row = { ...body, user_id: me.id };
        db.user_app_state.set(me.id, row);
        return send(res, 200, [row]);
      }
    }

    if (path === "/rest/v1/workouts") {
      if (req.method === "GET") {
        const visible = [...db.workouts.values()].filter((w) => w.visibility === "public" || w.owner_id === null || w.owner_id === me.id);
        return send(res, 200, visible);
      }
      if (req.method === "POST") {
        const rows = Array.isArray(body) ? body : [body];
        rows.forEach((r) => db.workouts.set(r.id, { ...r, owner_id: me.id }));
        return send(res, 200, rows);
      }
      if (req.method === "DELETE") {
        const id = (u.searchParams.get("id") || "").replace(/^eq\./, "");
        const row = db.workouts.get(id);
        if (row && row.owner_id === me.id) db.workouts.delete(id);
        return send(res, 204, null);
      }
    }

    if (path === "/rest/v1/structures") {
      if (req.method === "GET") {
        const visible = [...db.structures.values()].filter((s) => s.visibility === "public" || s.owner_id === null || s.owner_id === me.id);
        return send(res, 200, visible);
      }
      if (req.method === "POST") {
        const rows = Array.isArray(body) ? body : [body];
        rows.forEach((r) => db.structures.set(r.id, { ...r, owner_id: me.id }));
        return send(res, 200, rows);
      }
      if (req.method === "DELETE") {
        const id = (u.searchParams.get("id") || "").replace(/^eq\./, "");
        const row = db.structures.get(id);
        if (row && row.owner_id === me.id) db.structures.delete(id);
        return send(res, 204, null);
      }
    }

    if (path === "/rest/v1/custom_exercises") {
      if (req.method === "GET") return send(res, 200, [...db.custom_exercises.values()].filter((e) => e.owner_id === me.id));
      if (req.method === "POST") {
        const rows = Array.isArray(body) ? body : [body];
        rows.forEach((r) => db.custom_exercises.set(r.id, { ...r, owner_id: me.id }));
        return send(res, 200, rows);
      }
    }

    if (path === "/rest/v1/workout_history") {
      if (req.method === "GET") {
        const rows = [...db.workout_history.values()]
          .filter((h) => h.user_id === me.id)
          .sort((a, b) => b.finished_at.localeCompare(a.finished_at));
        return send(res, 200, rows);
      }
      if (req.method === "POST") {
        const rows = Array.isArray(body) ? body : [body];
        rows.forEach((r) => {
          const existing = [...db.workout_history.values()].find((x) => x.user_id === me.id && x.session_id === r.session_id);
          const id = existing ? existing.id : r.id;
          db.workout_history.set(id, { ...r, id, user_id: me.id });
        });
        return send(res, 200, rows);
      }
      if (req.method === "DELETE") {
        const id = (u.searchParams.get("id") || "").replace(/^eq\./, "");
        const row = db.workout_history.get(id);
        if (row && row.user_id === me.id) db.workout_history.delete(id);
        return send(res, 204, null);
      }
    }

    send(res, 404, { msg: `Not found: ${path}` });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    db,
    setOffline: (v) => (offline = v),
    seedUser(email, password, profile, workouts = [], history = []) {
      const id = nextUuid();
      const account = { id, email, password, display_name: profile.display_name };
      db.users.set(email, account);
      db.profiles.set(id, {
        id,
        display_name: profile.display_name,
        age: 30,
        sex: "masculino",
        equipment: ["halter"],
        style: "energia",
        ranking_opt_in: profile.ranking_opt_in !== false,
        onboarded: true,
        tour_done: true,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      });
      workouts.forEach((w) => db.workouts.set(w.id, { ...w, owner_id: id, created_by: profile.display_name }));
      history.forEach((h) => db.workout_history.set(h.id, { ...h, user_id: id }));
      return id;
    },
    close: () => (server.closeAllConnections(), server.close()),
  };
}

test("Supabase Auth: cadastro aberto, erro de login, recuperação de senha e onboarding sincronizado", async () => {
  const mock = await startSupabaseMock();
  const server = await startServer({ backend: "supabase", supabaseUrl: mock.url });
  const { browser, page, errors } = await openApp(server.url);
  try {
    await page.waitForSelector("#auth-login-form");

    // Erro de login com senha/conta inexistente
    await page.fill("#auth-email", "naoexiste@teste.com");
    await page.fill("#auth-password", "12345678");
    await page.click("#auth-submit");
    await page.waitForSelector(".auth-notice-error");
    assert.match(await page.textContent(".auth-notice-error"), /incorretos/i);

    // Recuperação de senha
    await page.click('[data-auth-switch="forgot"]');
    await page.fill("#auth-email", "marco@teste.com");
    await page.click("#auth-submit");
    await page.waitForSelector(".auth-notice-ok");
    assert.deepEqual(mock.db.recoveries, ["marco@teste.com"]);

    // Criar conta aberta
    await page.click('[data-auth-switch="login"]');
    await page.click('[data-auth-switch="signup"]');
    await page.fill("#auth-name", "Marco Vinicius");
    await page.fill("#auth-email", "marco@teste.com");
    await page.fill("#auth-password", "SenhaForte123");
    await page.fill("#auth-password2", "SenhaForte123");
    await page.click("#auth-submit");

    // Onboarding complementar
    await page.waitForSelector("#ob-profile");
    await page.fill("#pf-age", "31");
    await page.click('label.radio-chip:has-text("Masculino")');
    await page.click('#ob-profile button[type="submit"]');
    await page.waitForSelector("#ob-equipment");
    await page.click('#ob-equipment button[type="submit"]');
    await page.waitForSelector("#ob-style");
    assert.ok(await page.isChecked("#ob-ranking-optin"), "ranking opt-in começa marcado");
    await page.click('#ob-style button[type="submit"]');

    await page.waitForSelector("#app-shell:not(.hidden)");
    await page.waitForTimeout(400);

    // Verifica perfil persistido no banco mock
    const savedProfile = [...mock.db.profiles.values()].find((p) => p.display_name === "Marco Vinicius");
    assert.ok(savedProfile?.onboarded, "perfil sincronizado no Supabase");
    assert.equal(savedProfile.age, 31);
    assert.equal(savedProfile.ranking_opt_in, true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
    mock.close();
  }
});

test("Migração de dados locais no 1º login, modo offline com fila de sync, Explorar com RLS e Ranking", async () => {
  const mock = await startSupabaseMock();
  const today = new Date().toISOString();
  const yesterday = new Date(Date.now() - 86400000).toISOString();

  // Outro usuário na comunidade com 1 treino público, 1 privado e 2 dias seguidos no ranking
  mock.seedUser(
    "ana@teste.com",
    "SenhaAna123",
    { display_name: "Ana Paula" },
    [
      {
        id: "w-ana-publico",
        visibility: "public",
        name: "Full Body da Ana",
        description: "Treino público da comunidade",
        notes: "",
        rest_seconds: 60,
        items: [{ exerciseId: "flexao", sets: "3", reps: "12" }],
        groups: ["peito"],
        created_at: today,
        updated_at: today,
      },
      {
        id: "w-ana-privado",
        visibility: "private",
        name: "Segredo Privado da Ana",
        description: "",
        notes: "",
        rest_seconds: 60,
        items: [{ exerciseId: "flexao", sets: "3", reps: "12" }],
        groups: ["peito"],
        created_at: today,
        updated_at: today,
      },
    ],
    [
      { id: "h-ana-1", session_id: "s-ana-1", workout_id: "w-ana-publico", workout_name: "Full Body da Ana", exercise_count: 1, started_at: yesterday, finished_at: yesterday, exercises: [] },
      { id: "h-ana-2", session_id: "s-ana-2", workout_id: "w-ana-publico", workout_name: "Full Body da Ana", exercise_count: 1, started_at: today, finished_at: today, exercises: [] },
    ]
  );

  // Conta do usuário atual já criada no Supabase (sem histórico ainda)
  const joaoId = mock.seedUser("joao@teste.com", "SenhaJoao123", { display_name: "João Silva" });

  const server = await startServer({ backend: "supabase", supabaseUrl: mock.url });
  const { browser, page, errors } = await openApp(server.url);
  try {
    // Simula dados locais pré-existentes no aparelho (antes do Supabase)
    await page.evaluate((nowIso) => {
      const u = window.MegStore.createUser({ name: "João Local", age: 29, sex: "masculino", equipment: ["halter"] });
      window.MegStore.updateUser(u.id, { tourDone: true });
      const w = window.MegStore.saveWorkout({ name: "Meu Treino Antigo", items: [{ exerciseId: "flexao", sets: "3", reps: "10" }], visibility: "private" }, u);
      window.MegStore.startSession(u.id, w.id);
      window.MegStore.finishSession(u, w, 1, [{ exerciseId: "flexao", name: "Flexão de braço", group: "peito", setLog: [{ reps: "10", done: true }] }]);
      window.MegStore.logout();
    }, today);

    await page.reload();
    await page.waitForSelector("#auth-login-form");
    assert.match(await page.textContent("#onboarding"), /Encontramos dados salvos neste aparelho/i);

    // Login na conta Supabase
    await page.fill("#auth-email", "joao@teste.com");
    await page.fill("#auth-password", "SenhaJoao123");
    await page.click("#auth-submit");

    // Deve oferecer tela de migração local
    await page.waitForSelector("[data-migrate-local]");
    await page.click("[data-migrate-local]");
    await page.waitForSelector("#app-shell:not(.hidden)");
    await page.waitForTimeout(400);

    // Verifica que o histórico e treino antigos foram migrados e enviados para o Supabase
    const joaoHistory = [...mock.db.workout_history.values()].filter((h) => h.user_id === joaoId);
    assert.equal(joaoHistory.length, 1, "histórico local migrado para a nuvem");
    const joaoWorkouts = [...mock.db.workouts.values()].filter((w) => w.owner_id === joaoId);
    assert.ok(joaoWorkouts.some((w) => w.name === "Meu Treino Antigo"), "ficha local migrada para a nuvem");

    // Comunidade Explorar: vê treino público da Ana, mas NÃO o privado
    await page.goto(server.url + "#/treinos?aba=explorar");
    await page.waitForSelector('[data-ex-kind="treinos"]');
    await page.click('[data-ex-kind="treinos"]');
    await page.waitForSelector(".workout-card");
    const exploreText = await page.textContent("#app");
    assert.match(exploreText, /Full Body da Ana/);
    assert.doesNotMatch(exploreText, /Segredo Privado da Ana/);

    // Ranking: Ana (2 dias seguidos = 30 pts) na frente de João (1 dia = 15 pts)
    await page.goto(server.url + "#/atividade?aba=ranking");
    await page.waitForSelector(".ranking-list");
    const rankingText = await page.textContent("#ranking-content");
    assert.match(rankingText, /Ana Paula/);
    assert.match(rankingText, /João Silva/);
    assert.match(rankingText, /2º lugar/);

    // Troca período para Mês e Geral sem erro
    await page.click('[data-ranking-period="month"]');
    await page.waitForTimeout(150);
    await page.click('[data-ranking-period="all"]');
    await page.waitForTimeout(150);

    // Modo offline: derruba o servidor mock, registra nota e verifica fila pendente; ao voltar online, sincroniza
    mock.setOffline(true);
    await page.goto(server.url + "#/atividade/configuracoes");
    await page.waitForSelector("#ranking-toggle-btn");
    await page.click("#ranking-toggle-btn"); // fica oculto no ranking offline
    await page.waitForTimeout(300);
    assert.ok((await page.evaluate(() => window.MegSync.pendingCount())) > 0, "alteração offline fica na fila");

    // Aba ranking mostra estado de opt-out
    await page.goto(server.url + "#/atividade?aba=ranking");
    await page.waitForSelector("#ranking-join-btn");

    // Volta online e sincroniza
    mock.setOffline(false);
    await page.evaluate(() => window.MegSync.syncNow());
    assert.equal(await page.evaluate(() => window.MegSync.pendingCount()), 0, "fila esvaziada após reconectar");
    assert.equal(mock.db.profiles.get(joaoId).ranking_opt_in, false, "privacidade do ranking sincronizada no servidor");

    // Reativa ranking pelo botão da própria aba
    await page.click("#ranking-join-btn");
    await page.waitForSelector(".ranking-list");
    assert.equal(mock.db.profiles.get(joaoId).ranking_opt_in, true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
    mock.close();
  }
});

test("Acessibilidade (axe-core WCAG A/AA): Login e Ranking nos 4 estilos, claro e escuro", async () => {
  const mock = await startSupabaseMock();
  const today = new Date().toISOString();
  mock.seedUser("ana@teste.com", "SenhaAna123", { display_name: "Ana Paula" }, [], [
    { id: "h-a1", session_id: "sa1", workout_id: "legs", workout_name: "Pernas", exercise_count: 3, started_at: today, finished_at: today, exercises: [] },
  ]);
  mock.seedUser("carlos@teste.com", "SenhaCarlos123", { display_name: "Carlos Lima" }, [], [
    { id: "h-c1", session_id: "sc1", workout_id: "legs", workout_name: "Pernas", exercise_count: 3, started_at: today, finished_at: today, exercises: [] },
  ]);

  const server = await startServer({ backend: "supabase", supabaseUrl: mock.url });
  const { browser, page } = await openApp(server.url);
  try {
    await page.waitForSelector("#auth-login-form");
    const problems = [];
    const checkAxe = async (label) => {
      await page.addScriptTag({ content: axeSrc });
      const v = await page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa"] })).violations.map((x) => `${x.id}: ${x.nodes[0]?.target.join(" ")}`));
      v.forEach((x) => problems.push(`${label} → ${x}`));
    };

    for (const style of ["energia", "esportivo", "pink-money", "arcade"]) {
      for (const theme of ["light", "dark"]) {
        await page.evaluate(([st, th]) => (MegTheme.setStyle(st), MegTheme.set(th)), [style, theme]);
        await checkAxe(`login ${style}/${theme}`);
      }
    }

    await page.fill("#auth-email", "ana@teste.com");
    await page.fill("#auth-password", "SenhaAna123");
    await page.click("#auth-submit");
    await page.waitForSelector("#app-shell:not(.hidden)");
    await page.goto(server.url + "#/atividade?aba=ranking");
    await page.waitForSelector(".ranking-list");

    for (const style of ["energia", "esportivo", "pink-money", "arcade"]) {
      for (const theme of ["light", "dark"]) {
        await page.evaluate(([st, th]) => (MegTheme.setStyle(st), MegTheme.set(th)), [style, theme]);
        await page.waitForTimeout(80);
        await checkAxe(`ranking ${style}/${theme}`);
      }
    }
    assert.deepEqual(problems, []);
  } finally {
    await browser.close();
    server.close();
    mock.close();
  }
});
