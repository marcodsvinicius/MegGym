/* Sincronização offline-first entre o armazenamento local (MegStore) e o Supabase.
   Ativa somente quando MEGGYM_CONFIG.BACKEND === "supabase" e há sessão autenticada. */
(function () {
  "use strict";

  const QUEUE_PREFIX = "meggym.syncQueue.";
  const META_PREFIX = "meggym.syncMeta.";
  const MEGGYM = "meggym";

  const listeners = new Set();
  const rankingCache = new Map();
  let syncing = false;
  let flushTimer = null;
  let lastError = "";
  let inFlight = null;

  function enabled() {
    return window.MEGGYM_CONFIG?.BACKEND === "supabase" && Boolean(window.Supa);
  }

  function authUserId() {
    return window.Supa?.session?.user_id || "";
  }

  function emptyQueue() {
    return {
      profile: false,
      appState: false,
      workouts: [],
      deletedWorkouts: [],
      structures: [],
      deletedStructures: [],
      customExercises: [],
      deletedExercises: [],
      history: [],
      deletedHistory: [],
    };
  }

  function readQueue(uid) {
    if (!uid) return emptyQueue();
    try {
      const raw = JSON.parse(localStorage.getItem(QUEUE_PREFIX + uid) || "null");
      if (!raw || typeof raw !== "object") return emptyQueue();
      return { ...emptyQueue(), ...raw };
    } catch {
      return emptyQueue();
    }
  }

  function writeQueue(uid, q) {
    if (!uid) return;
    try {
      localStorage.setItem(QUEUE_PREFIX + uid, JSON.stringify(q));
    } catch {}
  }

  function readMeta(uid) {
    if (!uid) return { lastSyncAt: null };
    try {
      return JSON.parse(localStorage.getItem(META_PREFIX + uid) || "null") || { lastSyncAt: null };
    } catch {
      return { lastSyncAt: null };
    }
  }

  function writeMeta(uid, meta) {
    if (!uid) return;
    try {
      localStorage.setItem(META_PREFIX + uid, JSON.stringify(meta));
    } catch {}
  }

  function pendingCount(q = readQueue(authUserId())) {
    return (
      (q.profile ? 1 : 0) +
      (q.appState ? 1 : 0) +
      q.workouts.length +
      q.deletedWorkouts.length +
      q.structures.length +
      q.deletedStructures.length +
      q.customExercises.length +
      q.deletedExercises.length +
      q.history.length +
      q.deletedHistory.length
    );
  }

  function notify() {
    listeners.forEach((fn) => {
      try {
        fn(status());
      } catch {}
    });
  }

  function status() {
    const uid = authUserId();
    const meta = readMeta(uid);
    return {
      enabled: enabled(),
      authenticated: Boolean(uid),
      syncing,
      pendingCount: pendingCount(),
      lastSyncAt: meta.lastSyncAt || null,
      lastError,
      online: typeof navigator === "undefined" ? true : navigator.onLine !== false,
    };
  }

  function addUnique(arr, id) {
    if (id && !arr.includes(id)) arr.push(id);
  }

  function removeItem(arr, id) {
    return arr.filter((x) => x !== id);
  }

  function enqueue(kind, id, userId) {
    if (!enabled()) return;
    const uid = authUserId();
    if (!uid || (userId && userId !== uid)) return;
    const q = readQueue(uid);
    if (kind === "full") {
      enqueueAll(uid);
      return;
    }
    if (kind === "profile") q.profile = true;
    else if (kind === "appState") q.appState = true;
    else if (kind === "workout" && id) {
      q.deletedWorkouts = removeItem(q.deletedWorkouts, id);
      addUnique(q.workouts, id);
    } else if (kind === "workout:delete" && id) {
      q.workouts = removeItem(q.workouts, id);
      addUnique(q.deletedWorkouts, id);
    } else if (kind === "structure" && id) {
      q.deletedStructures = removeItem(q.deletedStructures, id);
      addUnique(q.structures, id);
    } else if (kind === "structure:delete" && id) {
      q.structures = removeItem(q.structures, id);
      addUnique(q.deletedStructures, id);
    } else if (kind === "customExercise" && id) {
      q.deletedExercises = removeItem(q.deletedExercises, id);
      addUnique(q.customExercises, id);
    } else if (kind === "customExercise:delete" && id) {
      q.customExercises = removeItem(q.customExercises, id);
      addUnique(q.deletedExercises, id);
    } else if (kind === "history" && id) {
      q.deletedHistory = removeItem(q.deletedHistory, id);
      addUnique(q.history, id);
      rankingCache.clear();
    } else if (kind === "history:delete" && id) {
      q.history = removeItem(q.history, id);
      addUnique(q.deletedHistory, id);
      rankingCache.clear();
    }
    if (kind === "profile") rankingCache.clear();
    writeQueue(uid, q);
    notify();
    scheduleFlush(kind === "history" || kind === "workout" || kind === "structure" || kind === "profile" ? 150 : 600);
  }

  function enqueueAll(uid = authUserId()) {
    if (!enabled() || !uid || !window.MegStore) return;
    const Store = window.MegStore;
    const q = readQueue(uid);
    q.profile = true;
    q.appState = true;
    Store.workouts()
      .filter((w) => Store.ownerOf(w) === uid)
      .forEach((w) => addUnique(q.workouts, w.id));
    Store.structures()
      .filter((s) => Store.ownerOf(s) === uid)
      .forEach((s) => addUnique(q.structures, s.id));
    Store.customExercises()
      .filter((e) => e.ownerId === uid)
      .forEach((e) => addUnique(q.customExercises, e.id));
    Store.history(uid).forEach((h) => addUnique(q.history, h.id));
    rankingCache.clear();
    writeQueue(uid, q);
    notify();
    scheduleFlush(100);
  }

  function scheduleFlush(delay = 400) {
    clearTimeout(flushTimer);
    if (!enabled() || !authUserId()) return;
    flushTimer = setTimeout(() => {
      flush().catch(() => {});
    }, delay);
  }

  /* ---------- Mapeadores app ↔ banco PostgreSQL ---------- */

  function profileToRow(u, uid) {
    return {
      id: uid,
      display_name: u.name || "",
      age: u.age ?? null,
      sex: u.sex || "",
      equipment: Array.isArray(u.equipment) ? u.equipment : [],
      style: ["energia", "esportivo", "pink-money", "arcade"].includes(u.style) ? u.style : "energia",
      ranking_opt_in: u.rankingOptIn !== false,
      onboarded: Boolean(u.onboarded),
      tour_done: Boolean(u.tourDone),
      last_backup_at: u.lastBackupAt || null,
      updated_at: new Date().toISOString(),
    };
  }

  function rowToProfile(row, email = "") {
    if (!row) return null;
    return {
      id: row.id,
      name: row.display_name || "",
      age: row.age ?? null,
      sex: row.sex || "",
      equipment: Array.isArray(row.equipment) ? row.equipment : [],
      style: row.style || "energia",
      rankingOptIn: row.ranking_opt_in !== false,
      onboarded: Boolean(row.onboarded),
      tourDone: Boolean(row.tour_done),
      lastBackupAt: row.last_backup_at || null,
      email: email || "",
      remote: true,
      createdAt: row.created_at || new Date().toISOString(),
      updatedAt: row.updated_at || new Date().toISOString(),
    };
  }

  function workoutToRow(w, uid) {
    return {
      id: w.id,
      owner_id: uid,
      created_by: w.createdBy || "",
      visibility: w.visibility === "public" ? "public" : "private",
      name: w.name,
      description: w.description || "",
      notes: w.notes || "",
      rest_seconds: Number(w.restSeconds) || 60,
      items: Array.isArray(w.items) ? w.items : [],
      groups: Array.isArray(w.groups) ? w.groups : [],
      copied_from: w.copiedFrom || null,
      copied_from_name: w.copiedFromName || null,
      copied_from_author: w.copiedFromAuthor || null,
      created_at: w.createdAt || new Date().toISOString(),
      updated_at: w.updatedAt || new Date().toISOString(),
    };
  }

  function rowToWorkout(r) {
    return {
      id: r.id,
      ownerId: r.owner_id || MEGGYM,
      createdBy: r.created_by || "MegGym",
      visibility: r.visibility === "private" ? "private" : "public",
      name: r.name,
      description: r.description || "",
      notes: r.notes || "",
      restSeconds: r.rest_seconds || 60,
      items: Array.isArray(r.items) ? r.items : [],
      groups: Array.isArray(r.groups) ? r.groups : [],
      ...(r.copied_from ? { copiedFrom: r.copied_from, copiedFromName: r.copied_from_name || "", copiedFromAuthor: r.copied_from_author || "" } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  function structureToRow(s, uid) {
    return {
      id: s.id,
      owner_id: uid,
      created_by: s.createdBy || "",
      visibility: s.visibility === "public" ? "public" : "private",
      name: s.name,
      description: s.description || "",
      duration: s.duration != null && s.duration !== "" ? Number(s.duration) : null,
      workout_ids: Array.isArray(s.workoutIds) ? s.workoutIds : [],
      copied_from: s.copiedFrom || null,
      copied_from_name: s.copiedFromName || null,
      copied_from_author: s.copiedFromAuthor || null,
      created_at: s.createdAt || new Date().toISOString(),
      updated_at: s.updatedAt || new Date().toISOString(),
    };
  }

  function rowToStructure(r) {
    return {
      id: r.id,
      ownerId: r.owner_id || MEGGYM,
      createdBy: r.created_by || "MegGym",
      visibility: r.visibility === "private" ? "private" : "public",
      name: r.name,
      description: r.description || "",
      duration: r.duration ?? null,
      workoutIds: Array.isArray(r.workout_ids) ? r.workout_ids : [],
      ...(r.copied_from ? { copiedFrom: r.copied_from, copiedFromName: r.copied_from_name || "", copiedFromAuthor: r.copied_from_author || "" } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  function customExerciseToRow(e, uid) {
    return {
      id: e.id,
      owner_id: uid,
      created_by: e.createdBy || "",
      group_id: e.group,
      name: e.name,
      description: e.description || "",
      sets: e.sets || null,
      reps: e.reps || null,
      rest: e.rest || null,
      difficulty: e.difficulty || null,
      type: ["reps", "unilateral", "tempo"].includes(e.type) ? e.type : "reps",
      equipment: Array.isArray(e.equipment) ? e.equipment : [],
      equipment_any: Array.isArray(e.equipmentAny) ? e.equipmentAny : [],
      equipment_optional: Array.isArray(e.equipmentOptional) ? e.equipmentOptional : [],
      time_per_side: Boolean(e.timePerSide),
      image: e.image || null,
      video: e.video || null,
      created_at: e.createdAt || new Date().toISOString(),
      updated_at: e.updatedAt || new Date().toISOString(),
    };
  }

  function rowToCustomExercise(r) {
    return {
      id: r.id,
      ownerId: r.owner_id,
      custom: true,
      createdBy: r.created_by || "",
      group: r.group_id,
      name: r.name,
      description: r.description || "",
      sets: r.sets || "",
      reps: r.reps || "",
      rest: r.rest || "",
      difficulty: r.difficulty || "",
      type: r.type || "reps",
      equipment: Array.isArray(r.equipment) ? r.equipment : [],
      equipmentAny: Array.isArray(r.equipment_any) ? r.equipment_any : [],
      equipmentOptional: Array.isArray(r.equipment_optional) ? r.equipment_optional : [],
      timePerSide: Boolean(r.time_per_side),
      image: r.image || "",
      video: r.video || "",
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  function historyToRow(h, uid) {
    return {
      id: h.id,
      user_id: uid,
      session_id: h.sessionId || `${uid}:${h.startedAt || h.id}`,
      workout_id: h.workoutId,
      workout_name: h.workoutName,
      workout_description: h.workoutDescription || "",
      exercise_count: Number(h.exerciseCount) || 0,
      note: h.note || "",
      exercises: Array.isArray(h.exercises) ? h.exercises : [],
      started_at: h.startedAt || h.finishedAt,
      finished_at: h.finishedAt,
      updated_at: h.updatedAt || new Date().toISOString(),
    };
  }

  function rowToHistory(r, userName = "") {
    return {
      id: r.id,
      sessionId: r.session_id,
      userId: r.user_id,
      userName,
      workoutId: r.workout_id,
      workoutName: r.workout_name,
      workoutDescription: r.workout_description || "",
      exerciseCount: Number(r.exercise_count) || 0,
      note: r.note || "",
      exercises: Array.isArray(r.exercises) ? r.exercises : [],
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      updatedAt: r.updated_at,
    };
  }

  /* ---------- Push (fila offline → Supabase) ---------- */

  async function flush() {
    if (!enabled()) return false;
    const uid = authUserId();
    if (!uid) return false;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
    const Store = window.MegStore;
    const Supa = window.Supa;
    const q = readQueue(uid);
    if (!pendingCount(q)) return true;

    syncing = true;
    lastError = "";
    notify();

    try {
      const u = Store.users().find((x) => x.id === uid);
      if (q.profile && u) {
        await Supa.db("profiles?on_conflict=id", { method: "POST", body: profileToRow(u, uid), auth: true, upsert: true, returning: false });
        q.profile = false;
        writeQueue(uid, q);
      }

      if (q.workouts.length) {
        const rows = q.workouts
          .map((id) => Store.getWorkout(id))
          .filter((w) => w && Store.ownerOf(w) === uid)
          .map((w) => workoutToRow(w, uid));
        if (rows.length) {
          await Supa.db("workouts?on_conflict=id", { method: "POST", body: rows, auth: true, upsert: true, returning: false });
        }
        q.workouts = [];
        writeQueue(uid, q);
      }

      for (const id of [...q.deletedWorkouts]) {
        await Supa.db(`workouts?id=eq.${encodeURIComponent(id)}&owner_id=eq.${encodeURIComponent(uid)}`, { method: "DELETE", auth: true, returning: false });
        q.deletedWorkouts = removeItem(q.deletedWorkouts, id);
        writeQueue(uid, q);
      }

      if (q.structures.length) {
        const rows = q.structures
          .map((id) => Store.getStructure(id))
          .filter((s) => s && Store.ownerOf(s) === uid)
          .map((s) => structureToRow(s, uid));
        if (rows.length) {
          await Supa.db("structures?on_conflict=id", { method: "POST", body: rows, auth: true, upsert: true, returning: false });
        }
        q.structures = [];
        writeQueue(uid, q);
      }

      for (const id of [...q.deletedStructures]) {
        await Supa.db(`structures?id=eq.${encodeURIComponent(id)}&owner_id=eq.${encodeURIComponent(uid)}`, { method: "DELETE", auth: true, returning: false });
        q.deletedStructures = removeItem(q.deletedStructures, id);
        writeQueue(uid, q);
      }

      if (q.customExercises.length) {
        const allCustom = Store.customExercises();
        const rows = q.customExercises
          .map((id) => allCustom.find((e) => e.id === id))
          .filter((e) => e && e.ownerId === uid)
          .map((e) => customExerciseToRow(e, uid));
        if (rows.length) {
          await Supa.db("custom_exercises?on_conflict=id", { method: "POST", body: rows, auth: true, upsert: true, returning: false });
        }
        q.customExercises = [];
        writeQueue(uid, q);
      }

      for (const id of [...q.deletedExercises]) {
        await Supa.db(`custom_exercises?id=eq.${encodeURIComponent(id)}&owner_id=eq.${encodeURIComponent(uid)}`, { method: "DELETE", auth: true, returning: false });
        q.deletedExercises = removeItem(q.deletedExercises, id);
        writeQueue(uid, q);
      }

      if (q.history.length) {
        const rows = q.history
          .map((id) => Store.getHistory(id))
          .filter((h) => h && h.userId === uid)
          .map((h) => historyToRow(h, uid));
        if (rows.length) {
          await Supa.db("workout_history?on_conflict=user_id,session_id", { method: "POST", body: rows, auth: true, upsert: true, returning: false });
        }
        q.history = [];
        writeQueue(uid, q);
      }

      for (const id of [...q.deletedHistory]) {
        await Supa.db(`workout_history?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(uid)}`, { method: "DELETE", auth: true, returning: false });
        q.deletedHistory = removeItem(q.deletedHistory, id);
        writeQueue(uid, q);
      }

      if (q.appState) {
        const stateRow = { user_id: uid, ...Store.readAppState(uid), updated_at: new Date().toISOString() };
        await Supa.db("user_app_state?on_conflict=user_id", { method: "POST", body: stateRow, auth: true, upsert: true, returning: false });
        q.appState = false;
        writeQueue(uid, q);
      }

      writeMeta(uid, { lastSyncAt: new Date().toISOString() });
      return true;
    } catch (err) {
      lastError = err instanceof TypeError ? "Sem conexão com o servidor." : err.message || "Falha ao sincronizar.";
      return false;
    } finally {
      syncing = false;
      notify();
    }
  }

  /* ---------- Pull (Supabase → cache local MegStore) ---------- */

  async function pull() {
    if (!enabled()) return false;
    const uid = authUserId();
    if (!uid) return false;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
    const Store = window.MegStore;
    const Supa = window.Supa;
    const q = readQueue(uid);

    syncing = true;
    lastError = "";
    notify();

    try {
      const [profiles, states, workouts, structures, customExercises, history] = await Promise.all([
        Supa.db(`profiles?id=eq.${encodeURIComponent(uid)}&select=*`, { auth: true }),
        Supa.db(`user_app_state?user_id=eq.${encodeURIComponent(uid)}&select=*`, { auth: true }),
        Supa.db("workouts?select=*&order=created_at.asc", { auth: true }),
        Supa.db("structures?select=*&order=created_at.asc", { auth: true }),
        Supa.db(`custom_exercises?owner_id=eq.${encodeURIComponent(uid)}&select=*&order=created_at.asc`, { auth: true }),
        Supa.db(`workout_history?user_id=eq.${encodeURIComponent(uid)}&select=*&order=finished_at.desc`, { auth: true }),
      ]);

      const email = Supa.session?.email || "";
      const profile = rowToProfile(profiles?.[0], email);
      const userName = profile?.name || Store.users().find((u) => u.id === uid)?.name || "";
      const snapshot = {
        profile,
        appState: states?.[0] || null,
        workouts: Array.isArray(workouts) ? workouts.map(rowToWorkout) : null,
        structures: Array.isArray(structures) ? structures.map(rowToStructure) : null,
        customExercises: Array.isArray(customExercises) ? customExercises.map(rowToCustomExercise) : null,
        history: Array.isArray(history) ? history.map((r) => rowToHistory(r, userName)) : null,
      };
      Store.applyRemoteSnapshot(uid, snapshot, q);
      writeMeta(uid, { lastSyncAt: new Date().toISOString() });
      return true;
    } catch (err) {
      lastError = err instanceof TypeError ? "Sem conexão com o servidor." : err.message || "Falha ao sincronizar.";
      return false;
    } finally {
      syncing = false;
      notify();
    }
  }

  async function syncNow() {
    if (!enabled() || !authUserId()) return false;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const pushed = await flush();
      const pulled = await pull();
      return pushed && pulled;
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  // Garante perfil local para a sessão Supabase ativa e tenta sincronizar (funciona offline com cache).
  async function bootstrapSession(fallbackName = "") {
    const sess = window.Supa?.session;
    if (!enabled() || !sess?.user_id) return null;
    const Store = window.MegStore;
    const existing = Store.users().find((u) => u.id === sess.user_id);
    if (!existing) {
      Store.upsertUser({
        id: sess.user_id,
        name: fallbackName || (sess.email ? sess.email.split("@")[0] : ""),
        email: sess.email || "",
        onboarded: false,
        remote: true,
      });
    } else {
      Store.upsertUser({ id: sess.user_id, email: sess.email || existing.email || "", remote: true });
    }
    await syncNow();
    return Store.users().find((u) => u.id === sess.user_id) || Store.currentUser();
  }

  /* ---------- Ranking de consistência ---------- */

  async function fetchRanking(period = "week", { force = false } = {}) {
    if (!enabled() || !authUserId()) return [];
    const key = ["week", "month", "all"].includes(period) ? period : "week";
    const cached = rankingCache.get(key);
    if (!force && cached && Date.now() - cached.at < 20000) return cached.rows;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Sao_Paulo";
    const rows = await window.Supa.rpc("get_ranking", { p_period: key, p_tz: tz }, { auth: true });
    const list = Array.isArray(rows) ? rows : [];
    rankingCache.set(key, { at: Date.now(), rows: list });
    return list;
  }

  function clearRankingCache() {
    rankingCache.clear();
  }

  window.addEventListener("meggym:store-change", (event) => {
    const { kind, id, userId } = event.detail || {};
    enqueue(kind, id, userId);
  });

  window.addEventListener("online", () => {
    notify();
    if (enabled() && authUserId()) syncNow().catch(() => {});
  });

  window.addEventListener("offline", notify);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && enabled() && authUserId()) {
      flush().catch(() => {});
    }
  });

  window.MegSync = {
    enabled,
    status,
    pendingCount,
    enqueueAll,
    flush,
    pull,
    syncNow,
    bootstrapSession,
    fetchRanking,
    clearRankingCache,
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})();
