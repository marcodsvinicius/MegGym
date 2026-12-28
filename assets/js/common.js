/* Funções compartilhadas entre o site público e o admin. */
(function () {
  "use strict";

  const DATA_PATH = "data/exercises.json";

  const DIFFICULTIES = {
    iniciante: "Iniciante",
    intermediario: "Intermediário",
    avancado: "Avançado",
  };

  // Equipamentos (ids são usados nos exercícios e no perfil do usuário).
  const EQUIPMENT = {
    elastico: "Elásticos",
    anilha: "Anilhas",
    banco: "Banco",
    halter: "Halter",
    barra: "Barra reta",
    "barra-fixa": "Barra fixa",
    kettlebell: "Kettlebell",
    estacao: "Paralelas / estação",
    corda: "Corda de pular",
    "bola-suica": "Bola de Pilates / suíça",
    step: "Step",
    caneleira: "Caneleira",
    roldana: "Roldana de porta",
    "roda-abdominal": "Roda abdominal",
  };

  // Nomes de ícones do Material Symbols (https://fonts.google.com/icons).
  const EQUIPMENT_ICONS = {
    elastico: "gesture",
    anilha: "radio_button_checked",
    banco: "weekend",
    halter: "fitness_center",
    barra: "horizontal_rule",
    "barra-fixa": "door_front",
    kettlebell: "notifications",
    estacao: "precision_manufacturing",
    corda: "cable",
    "bola-suica": "sports_volleyball",
    step: "stairs",
    caneleira: "straighten",
    roldana: "settings_input_component",
    "roda-abdominal": "trip_origin",
  };

  // Ícone do Material Symbols. Valores que não são nomes de ícone (ex.: emoji antigo) viram texto.
  function icon(name, cls = "") {
    const value = String(name || "");
    if (/^[a-z0-9_]+$/.test(value)) return `<span class="mi ${cls}" aria-hidden="true">${value}</span>`;
    return `<span class="${cls}" aria-hidden="true">${escapeHtml(value)}</span>`;
  }

  /* Ícone de grupo muscular: recorte do mapa muscular (assets/js/bodymap.js) só na região do grupo,
     com o músculo na cor do grupo e os vizinhos esmaecidos. O mapa entra uma vez na página (<defs>)
     e cada ícone reaproveita com <use>. */
  function ensureBodySprite() {
    const map = window.MegBodyMap;
    if (!map || document.getElementById("bm-sprite")) return Boolean(map);
    const side = (id, data) =>
      `<g id="bm-${id}"><path class="bm-outline" d="${data.outline}"/>${Object.values(data.muscles)
        .flat()
        .map((d) => `<path class="bm-off" d="${d}"/>`)
        .join("")}</g>`;
    const sprite = `<svg id="bm-sprite" aria-hidden="true" focusable="false" class="bodymap-sprite"><defs>${side("front", map.sides.front)}${side("back", map.sides.back)}</defs></svg>`;
    (document.body || document.documentElement).insertAdjacentHTML("beforeend", sprite);
    return true;
  }

  function bodyIcon(groupId, cls = "") {
    const crop = window.MegBodyMap?.crops[groupId];
    if (!crop || !ensureBodySprite()) return "";
    const muscles = window.MegBodyMap.sides[crop.side].muscles;
    const on = crop.slugs.flatMap((slug) => muscles[slug] || []).map((d) => `<path d="${d}"/>`).join("");
    return `<svg class="body-icon ${cls}" viewBox="${crop.viewBox}" aria-hidden="true" focusable="false"><use href="#bm-${crop.side}"/><g class="bm-on">${on}</g></svg>`;
  }

  // Ícone do grupo: recorte do mapa muscular quando o grupo é conhecido; senão o ícone escolhido no cadastro.
  function groupIcon(group, cls = "") {
    return (group && bodyIcon(group.id, cls)) || icon(group?.icon || "fitness_center", cls);
  }

  // O usuário consegue fazer o exercício se tiver todos os equipamentos dele
  // (exercícios sem equipamento = peso do corpo, sempre disponíveis).
  // equipmentAny: basta ter um deles (ex.: roldana OU elástico).
  function canDo(exercise, userEquipment) {
    const needed = Array.isArray(exercise.equipment) ? exercise.equipment : [];
    const any = Array.isArray(exercise.equipmentAny) ? exercise.equipmentAny : [];
    const has = new Set(userEquipment || []);
    return needed.every((id) => has.has(id)) && (!any.length || any.some((id) => has.has(id)));
  }

  // Tipos de exercício: como cada série é medida.
  const EXERCISE_TYPES = {
    reps: ["Repetições", "repeat", "Séries contadas em repetições"],
    unilateral: ["Repetições por lado", "swap_horiz", "Repetições contadas em cada lado (braço/perna)"],
    tempo: ["Tempo", "timer", "Séries medidas em segundos, com cronômetro"],
  };

  // Padrões biomecânicos de movimento (usados na troca inteligente de exercícios).
  const PATTERNS = {
    "empurrar-h": "Empurrar horizontal",
    "empurrar-v": "Empurrar vertical",
    "puxar-h": "Puxar horizontal",
    "puxar-v": "Puxar vertical",
    joelho: "Dominante de joelho",
    "joelho-uni": "Unilateral de pernas",
    dobradica: "Dobradiça de quadril",
    "extensao-quadril": "Extensão de quadril",
    abducao: "Abdução de quadril",
    "flexao-joelho": "Flexão de joelho",
    "peito-iso": "Isolador de peito",
    "ombro-lateral": "Abdução de ombro",
    "ombro-posterior": "Posterior de ombro",
    "cotovelo-flexao": "Flexão de cotovelo",
    "cotovelo-extensao": "Extensão de cotovelo",
    panturrilha: "Panturrilhas",
    "core-antiextensao": "Core antiextensão",
    "core-antirrotacao": "Core antirrotação",
    "core-lateral": "Core lateral",
    "core-flexao": "Flexão de tronco",
    "core-extensao": "Extensão lombar",
    cardio: "Cardio",
  };

  function exerciseType(ex) {
    return EXERCISE_TYPES[ex?.type] ? ex.type : "reps";
  }

  // Equipamentos em que faz sentido registrar o peso usado.
  const WEIGHTED = ["halter", "anilha", "kettlebell", "barra", "caneleira", "roldana", "estacao"];

  // Cores comuns de elástico (da mais leve à mais pesada, varia por marca).
  const BAND_COLORS = {
    amarelo: ["Amarelo", "#f2c500"],
    laranja: ["Laranja", "#f07c1a"],
    vermelho: ["Vermelho", "#d93025"],
    rosa: ["Rosa", "#e85a9b"],
    verde: ["Verde", "#2e9e44"],
    azul: ["Azul", "#1e66d0"],
    roxo: ["Roxo", "#7b3fbf"],
    preto: ["Preto", "#222222"],
    cinza: ["Cinza", "#8a8a8a"],
  };

  function exerciseEquipment(ex) {
    return [...(ex.equipment || []), ...(ex.equipmentAny || []), ...(ex.equipmentOptional || [])];
  }

  function usesWeight(ex) {
    return exerciseEquipment(ex).some((id) => WEIGHTED.includes(id));
  }

  function usesBand(ex) {
    return exerciseEquipment(ex).includes("elastico");
  }

  // "12 kg · elástico vermelho"
  function loadText(load, ex) {
    if (!load) return "";
    const parts = [];
    if (load.weight && (!ex || usesWeight(ex))) parts.push(`${load.weight} kg`);
    if (load.band && BAND_COLORS[load.band] && (!ex || usesBand(ex))) parts.push(`elástico ${BAND_COLORS[load.band][0].toLowerCase()}`);
    return parts.join(" · ");
  }

  function equipmentLabels(list) {
    return (Array.isArray(list) ? list : []).map((id) => EQUIPMENT[id]).filter(Boolean);
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  const IMAGE_DIR = "images/";

  // Aceita links http(s) ou arquivos enviados pelo admin para a pasta images/.
  // Bloqueia qualquer outra coisa (ex.: "javascript:") em src/href.
  function safeUrl(value) {
    if (!value) return "";
    const text = String(value).trim();
    if (/^images\/[\w.-]+$/.test(text) && !text.includes("..")) return text;
    try {
      const url = new URL(text);
      return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
    } catch {
      return "";
    }
  }

  function safeColor(value) {
    return /^#[0-9a-f]{3,8}$/i.test(String(value || "").trim()) ? String(value).trim() : "#ff5a1f";
  }

  function slugify(text) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
  }

  function uniqueId(text, existingIds) {
    const base = slugify(text) || "item";
    let id = base;
    let n = 2;
    while (existingIds.has(id)) id = `${base}-${n++}`;
    return id;
  }

  function youtubeId(value) {
    const url = safeUrl(value);
    if (!url) return "";
    const u = new URL(url);
    const host = u.hostname.replace(/^www\.|^m\./, "");
    if (host === "youtu.be") return u.pathname.slice(1).split("/")[0];
    if (host === "youtube.com" || host === "youtube-nocookie.com") {
      if (u.searchParams.get("v")) return u.searchParams.get("v");
      const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/);
      if (m) return m[1];
    }
    return "";
  }

  function difficultyBadge(level) {
    if (!DIFFICULTIES[level]) return "";
    return `<span class="badge badge-${level}">${DIFFICULTIES[level]}</span>`;
  }

  function normalizeData(raw) {
    const data = raw && typeof raw === "object" ? raw : {};
    return {
      groups: Array.isArray(data.groups) ? data.groups : [],
      exercises: Array.isArray(data.exercises) ? data.exercises : [],
    };
  }

  // Linhas do banco (group_id) → formato usado pelas telas (group).
  function fromRows(groups, exercises) {
    return {
      groups: (groups || []).map(({ id, name, icon, color, position }) => ({ id, name, icon, color, position })),
      exercises: (exercises || []).map((e) => ({
        id: e.id,
        group: e.group_id,
        name: e.name,
        description: e.description || "",
        sets: e.sets || "",
        reps: e.reps || "",
        rest: e.rest || "",
        difficulty: e.difficulty || "",
        type: EXERCISE_TYPES[e.type] ? e.type : "reps",
        equipment: Array.isArray(e.equipment) ? e.equipment : [],
        equipmentAny: Array.isArray(e.equipment_any || e.equipmentAny) ? e.equipment_any || e.equipmentAny : [],
        equipmentOptional: Array.isArray(e.equipment_optional || e.equipmentOptional) ? e.equipment_optional || e.equipmentOptional : [],
        timePerSide: Boolean(e.time_per_side ?? e.timePerSide),
        groups: Array.isArray(e.groups) ? e.groups : [],
        pattern: e.pattern || "",
        muscles: e.muscles && typeof e.muscles === "object" ? e.muscles : null,
        joints: e.joints && typeof e.joints === "object" ? e.joints : {},
        position: e.position,
        complexity: e.complexity,
        impact: e.impact,
        easier: e.easier || "",
        harder: e.harder || "",
        image: e.image || "",
        video: e.video || "",
      })),
    };
  }

  async function loadFromSupabase() {
    const [groups, exercises] = await Promise.all([
      window.Supa.db("groups?select=*&order=position.asc,name.asc"),
      window.Supa.db("exercises?select=*&order=position.asc,created_at.asc"),
    ]);
    return fromRows(groups, exercises);
  }

  async function loadFromJson() {
    const res = await fetch(DATA_PATH, { cache: "no-cache" });
    if (!res.ok) throw new Error(`Não foi possível carregar os exercícios (HTTP ${res.status}).`);
    return normalizeData(await res.json());
  }

  // No modo "supabase", lê do banco e usa o JSON do repositório como reserva se ele falhar.
  // No modo "github", lê só o JSON.
  async function loadData() {
    if (window.MEGGYM_CONFIG?.BACKEND === "supabase" && window.Supa) {
      try {
        const data = await loadFromSupabase();
        if (data.groups.length) return data;
      } catch (err) {
        console.warn("Supabase indisponível, usando data/exercises.json:", err.message);
      }
    }
    return loadFromJson();
  }

  function normalizeText(text) {
    return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  }

  window.MegGym = {
    DATA_PATH,
    IMAGE_DIR,
    DIFFICULTIES,
    EQUIPMENT,
    EQUIPMENT_ICONS,
    icon,
    bodyIcon,
    groupIcon,
    canDo,
    BAND_COLORS,
    EXERCISE_TYPES,
    PATTERNS,
    exerciseType,
    usesWeight,
    usesBand,
    loadText,
    equipmentLabels,
    escapeHtml,
    safeUrl,
    safeColor,
    slugify,
    uniqueId,
    youtubeId,
    difficultyBadge,
    normalizeData,
    normalizeText,
    loadData,
    loadFromSupabase,
    fromRows,
  };
})();

