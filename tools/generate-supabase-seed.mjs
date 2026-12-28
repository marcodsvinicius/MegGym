// Gera supabase/seed-catalog.sql a partir de data/exercises.json e data/workouts.json.
// Uso: node tools/generate-supabase-seed.mjs
import { readFile, writeFile } from "node:fs/promises";

const root = new URL("..", import.meta.url);
const readJson = async (p) => JSON.parse(await readFile(new URL(p, root), "utf8"));

const sqlStr = (v) => (v == null ? "null" : `'${String(v).replaceAll("'", "''")}'`);
const sqlArr = (arr) =>
  Array.isArray(arr) && arr.length
    ? `array[${arr.map((x) => sqlStr(x)).join(", ")}]::text[]`
    : `'{}'::text[]`;
const sqlJson = (v) => (v == null ? "null" : `${sqlStr(JSON.stringify(v))}::jsonb`);
const sqlInt = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? "null" : String(Math.round(Number(v))));
const sqlBool = (v) => (v ? "true" : "false");

export async function buildSeedSql() {
  const catalog = await readJson("data/exercises.json");
  const workoutsSeed = await readJson("data/workouts.json");

  const lines = [
    "-- =====================================================================",
    "-- MegGym — catálogo completo e fichas de fábrica para o Supabase",
    "-- GERADO por: node tools/generate-supabase-seed.mjs",
    `-- Contém ${catalog.groups.length} grupos, ${catalog.exercises.length} exercícios, ${workoutsSeed.workouts.length} treinos e ${(workoutsSeed.structures || []).length} divisões.`,
    "-- Rode DEPOIS do supabase/schema.sql. Pode rodar novamente sem duplicar.",
    "-- =====================================================================",
    "",
    "begin;",
    "",
    "-- 1) Grupos musculares",
  ];

  const groupRows = catalog.groups.map(
    (g, i) => `  (${sqlStr(g.id)}, ${sqlStr(g.name)}, ${sqlStr(g.icon || "fitness_center")}, ${sqlStr(g.color || "#ff5a1f")}, ${i})`
  );
  lines.push(
    "insert into public.groups (id, name, icon, color, position) values",
    groupRows.join(",\n"),
    "on conflict (id) do update set",
    "  name = excluded.name,",
    "  icon = excluded.icon,",
    "  color = excluded.color,",
    "  position = excluded.position;",
    "",
    "-- 2) Exercícios"
  );

  const exRows = catalog.exercises.map((e, i) => {
    const diff = ["iniciante", "intermediario", "avancado"].includes(e.difficulty) ? e.difficulty : null;
    const type = ["reps", "unilateral", "tempo"].includes(e.type) ? e.type : "reps";
    return `  (${[
      sqlStr(e.id),
      sqlStr(e.group),
      sqlStr(e.name),
      sqlStr(e.description || ""),
      sqlStr(e.sets || null),
      sqlStr(e.reps || "10-12"),
      sqlStr(e.rest || null),
      sqlStr(diff),
      sqlStr(type),
      sqlArr(e.equipment),
      sqlArr(e.equipmentAny),
      sqlArr(e.equipmentOptional),
      sqlBool(e.timePerSide),
      sqlArr(e.groups),
      sqlStr(e.pattern || null),
      sqlJson(e.muscles || null),
      sqlJson(e.joints || {}),
      sqlInt(e.complexity),
      sqlStr(e.impact || null),
      sqlStr(e.easier || null),
      sqlStr(e.harder || null),
      sqlStr(e.image || null),
      sqlStr(e.video || null),
      String(i),
    ].join(", ")})`;
  });

  lines.push(
    "insert into public.exercises (id, group_id, name, description, sets, reps, rest, difficulty, type, equipment, equipment_any, equipment_optional, time_per_side, groups, pattern, muscles, joints, complexity, impact, easier, harder, image, video, position) values",
    exRows.join(",\n"),
    "on conflict (id) do update set",
    "  group_id = excluded.group_id,",
    "  name = excluded.name,",
    "  description = excluded.description,",
    "  sets = excluded.sets,",
    "  reps = excluded.reps,",
    "  rest = excluded.rest,",
    "  difficulty = excluded.difficulty,",
    "  type = excluded.type,",
    "  equipment = excluded.equipment,",
    "  equipment_any = excluded.equipment_any,",
    "  equipment_optional = excluded.equipment_optional,",
    "  time_per_side = excluded.time_per_side,",
    "  groups = excluded.groups,",
    "  pattern = excluded.pattern,",
    "  muscles = excluded.muscles,",
    "  joints = excluded.joints,",
    "  complexity = excluded.complexity,",
    "  impact = excluded.impact,",
    "  easier = excluded.easier,",
    "  harder = excluded.harder,",
    "  image = excluded.image,",
    "  video = excluded.video,",
    "  position = excluded.position;",
    "",
    "-- 3) Treinos de fábrica (owner_id = null, públicos)"
  );

  const workoutRows = workoutsSeed.workouts.map(
    (w) =>
      `  (${[
        sqlStr(w.id),
        "null",
        sqlStr(w.createdBy || "MegGym"),
        sqlStr(w.visibility === "private" ? "private" : "public"),
        sqlStr(w.name),
        sqlStr(w.description || ""),
        sqlStr(w.notes || ""),
        sqlInt(w.restSeconds || 60),
        sqlJson(w.items || []),
        sqlArr(w.groups),
      ].join(", ")})`
  );

  lines.push(
    "insert into public.workouts (id, owner_id, created_by, visibility, name, description, notes, rest_seconds, items, groups) values",
    workoutRows.join(",\n"),
    "on conflict (id) do update set",
    "  name = excluded.name,",
    "  description = excluded.description,",
    "  notes = excluded.notes,",
    "  rest_seconds = excluded.rest_seconds,",
    "  items = excluded.items,",
    "  groups = excluded.groups,",
    "  visibility = excluded.visibility",
    "where public.workouts.owner_id is null;",
    "",
    "-- 4) Divisões de fábrica (owner_id = null, públicas)"
  );

  const structureRows = (workoutsSeed.structures || []).map(
    (st) =>
      `  (${[
        sqlStr(st.id),
        "null",
        sqlStr(st.createdBy || "MegGym"),
        sqlStr(st.visibility === "private" ? "private" : "public"),
        sqlStr(st.name),
        sqlStr(st.description || ""),
        sqlInt(st.duration),
        sqlArr(st.workoutIds),
      ].join(", ")})`
  );

  lines.push(
    "insert into public.structures (id, owner_id, created_by, visibility, name, description, duration, workout_ids) values",
    structureRows.join(",\n"),
    "on conflict (id) do update set",
    "  name = excluded.name,",
    "  description = excluded.description,",
    "  duration = excluded.duration,",
    "  workout_ids = excluded.workout_ids,",
    "  visibility = excluded.visibility",
    "where public.structures.owner_id is null;",
    "",
    "commit;",
    ""
  );

  return lines.join("\n");
}

if (process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url) {
  const sql = await buildSeedSql();
  const target = new URL("supabase/seed-catalog.sql", root);
  await writeFile(target, sql, "utf8");
  console.log("supabase/seed-catalog.sql gerado com sucesso.");
}
