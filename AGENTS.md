---
description: Contexto arquitetural, regras do dono, decisões de produto, mapa de código e convenções de engenharia do MegGym.
---

# MegGym — Contexto do Projeto e Arquitetura (`AGENTS.md`)

Este é o documento único de contexto técnico e funcional do repositório **MegGym** para desenvolvedores e agentes de IA. Consulte também [`docs/design-system.md`](docs/design-system.md) para o contrato visual detalhado.

---

## 1. Visão Geral do Produto

- **O que é:** PWA (*Progressive Web App*) mobile-first, offline-first e 100% em português do Brasil para planejamento, execução e acompanhamento de treinos em casa (sem máquinas de academia), com sincronização em nuvem no **Supabase (Free Tier)**, login/senha por usuário e ranking de consistência.
- **Hospedagem:** Estática no GitHub Pages (`https://marcodsvinicius.github.io/MegGym/`), com backend **Supabase** (`BACKEND: "supabase"`) e zero dependências `npm` em produção.
- **Versão atual:** Cache/assets `v69` · Seed de fichas `version: 6` · Catálogo com **12 grupos musculares** (inclui Cardio) e **172 exercícios**.
- **Entrypoints HTML independentes:**
  - `index.html`: Aplicativo principal do praticante (SPA com rotas por hash `#/...`).
  - `admin.html`: Painel administrativo de exercícios/grupos (carrega `admin.js` no modo `"supabase"` ou `admin-github.js` no modo `"github"`).
  - `design-system.html`: Galeria viva e isolada do design system (`noindex`, não carrega `store.js` nem altera dados do usuário).

---

## 2. Regras Inegociáveis do Dono (Seguir Sempre)

1. **Segurança em repositório público:** Nunca commitar chaves secretas (`service_role` / `secret`) do Supabase, tokens do GitHub ou códigos de convite reais. Apenas a chave `publishable` pública pode residir em `assets/js/config.js`.
2. **Testes isolados do Supabase real:** Manter `BACKEND: "supabase"` em `assets/js/config.js`, mas **nunca rodar testes automatizados contra a instância real** — os testes usam mock local (`tests/supabase-sync.test.mjs`) ou modo offline (`tests/helpers.mjs`).
3. **Treinador automático arquivado:** O antigo gerador automático de fichas foi removido na v53 e preservado em `archive/treinador/restaurar-v52.patch`. A criação de treinos é manual (`#/treinos/novo`). Não reativar sem pedido expresso do dono.
4. **Sem emojis na interface:** Proibido usar emojis na UI; usar exclusivamente ícones `icon("nome")` da fonte local Material Symbols Rounded. A única exceção permitida é `"Olá 👋"`.
5. **Idioma e nomenclatura:** Interface e comentários em português do Brasil. Nomes de exercícios como são chamados no Brasil; termos em inglês amplamente reconhecidos podem ficar (*Leg press*, *Stiff*, *Hip thrust*, *Burpee*, *Mountain climber*).
6. **Ilustrações anatômicas:** O dono rejeitou SVGs desenhados à mão. Os ícones de grupos musculares usam exclusivamente os recortes de `assets/js/bodymap.js` (`react-native-body-highlighter`, licença MIT) e **só aparecem em cards** (em tags e textos em linha fica apenas o nome; o ícone do Cardio é o corpo da cabeça às coxas com os músculos em destaque). Como os SVGs usam `<use>`, seletores CSS do mapa corporal precisam mirar `#bm-sprite ...`.
7. **Vídeos de execução:** Não reutilizar demonstrações do YouTube de uma variante diferente para cobrir variantes novas que ainda aguardam vídeo específico.

---

## 3. Arquitetura de Módulos JavaScript

Todos os scripts de produção ficam em `assets/js/`, escritos em JS puro (IIFEs em `"use strict"`, sem bundler JS) e expostos via namespaces em `window`:

| Arquivo | Global | Linhas | Responsabilidade |
| :--- | :--- | :---: | :--- |
| `theme.js` | `window.MegTheme` | ~85 | Carregado no `<head>` após `style.css` e antes do `<body>`. Aplica `data-style` (`energia` [padrão], `esportivo`, `pink-money`, `arcade`; perfis antigos em `suave` migram para `energia`), `data-theme` (`light`/`dark` explícito) e `data-color-scheme` (modo efetivo), sincroniza `<meta name="theme-color">` e lê tokens via `MegTheme.token("--...")`. |
| `config.js` | `window.MEGGYM_CONFIG` | ~20 | Configuração estática: `BACKEND` (`"supabase"` ativo, ou `"github"`), `HOME_BACKGROUND`, `SUPABASE_URL`, `SUPABASE_KEY` e `IMAGE_BUCKET`. |
| `supabase.js` | `window.Supa` | ~245 | Cliente leve sem SDK para PostgREST (`Supa.db`), RPC (`Supa.rpc`), GoTrue Auth (login, signup aberto ou com convite de admin, recovery por hash URL, refresh concorrente de JWT, extração de `user_id`) e Storage (`uploadImage`). |
| `bodymap.js` | `window.MegBodyMap` | ~27 | Arquivo gerado (MIT) com vetores frente/costas e `crops` (`viewBox` + slugs musculares) dos 12 grupos. |
| `common.js` | `window.MegGym` | ~345 | Catálogos (`EQUIPMENT`, `EQUIPMENT_ICONS`, `EXERCISE_TYPES`, `PATTERNS`, `BAND_COLORS`, `DIFFICULTIES`), sprite SVG `<svg id="bm-sprite">` (`bodyIcon`, `groupIcon`), filtro `canDo()`, sanitização XSS (`escapeHtml`, `safeUrl`, `safeColor`), `youtubeId()` e `loadData()` (Supabase com fallback para `data/exercises.json`). |
| `store.js` | `window.MegStore` | ~1.040 | Persistência local multi-perfil em `localStorage`, gravação atômica com rollback (`writeBatch`), dono/visibilidade/salvos, sessões congeladas, seed versionado (`applySeed`), reconciliação de cargas (`weightLog` / `manualWeightLog`), leitura pura para análise (`analysisData`), migração de perfil local → conta Supabase (`migrateLocalProfile`), merge remoto (`applyRemoteSnapshot`) e backup validado (`exportBackup`, `validateBackup`, `importBackup`). |
| `sync.js` | `window.MegSync` | ~425 | Camada offline-first de sincronização bidirecional entre `MegStore` e Supabase: fila persistente (`meggym.syncQueue.<uid>`), push/pull idempotente preservando pendências offline, reconexão automática (`online`/`visibilitychange`) e consulta cacheada do ranking (`fetchRanking`). |
| `pwa.js` | `window.MegPWA` | ~111 | Registro de `sw.js`, captura de `beforeinstallprompt`, detecção iOS/standalone, polling de atualização (30 min + `visibilitychange`) e troca controlada (`SKIP_WAITING` + `controllerchange`). |
| `export.js` | `window.MegExport` | ~206 | Transformação pura (sem escrita nem alteração no timestamp de backup) de `MegStore.analysisData` em JSON (`build`), relatório TXT (`report`) e CSV UTF-8 BOM com proteção anti-fórmula (`csv`). |
| `app.js` | *(IIFE interna)* | ~5.345 | Camada completa de UI, autenticação (entrar, criar conta, esqueci/nova senha), migração local no 1º login, roteamento hash, onboarding, tour, CRUD de fichas/divisões/exercícios, execução de treino, timers, áudio/wakeLock, aba **Ranking**, gráficos, geração de imagem em Canvas e diálogos/bottom sheets. |
| `admin.js` | *(IIFE interna)* | ~825 | Admin ativo no modo `"supabase"`: CRUD de exercícios (com `type` e `equipment`) e grupos, upload no Storage e aba Acesso/Convites de administradores. |
| `admin-github.js` | *(IIFE interna)* | ~665 | Admin alternativo para o modo `"github"` via Contents API. |
| `design-system.js` | *(IIFE interna)* | ~38 | Controlador isolado da galeria `design-system.html`. |

### Mapa Interno de `assets/js/app.js`

- **L1–L310:** Estado em memória, filtro de equipamento (`available`, `missingEquipment`), cabeçalho/abas, `toast`, cards compactos de *Minha carga* (`loadFieldsHtml`, `bindLoadFields`) e *Minhas observações* (`personalNoteHtml`, `bindPersonalNote`).
- **L311–L447:** Instalação PWA (`installCard` com botão fechar; depois fica em Configurações), barra *"Nova versão disponível"* (`refreshUpdateBar`) e barra única fixa de retomada (`refreshResumeDock`, oculta durante a execução e quando um painel está aberto).
- **L448–L695:** Sequência (`streak`), motivação dentro de *"Sua semana"*, sugestão do *Treino de hoje* (`todaySuggestion` — usa identificação curta `Treino A/B/C…` quando pertence à divisão seguida) e `renderHome`.
- **L696–L1024:** Aba **Exercícios**: grupos (`renderExerciseGroups`), busca global, lista por grupo (`renderExerciseGroup`), página individual (`renderExercisePage`) e formulário de exercício do usuário (`renderExerciseForm`).
- **L1025–L1633:** Aba **Treinos** (`Meu Treino`, `Explorar`, `Salvos`), detalhe de treino (`renderWorkoutDetail`), detalhe de divisão (`renderStructureDetail` — cards internos mostram apenas `Treino A/B/C…` e botões `Começar/Iniciar Treino A/B/C…`, preservando nomes completos nos dados/histórico/exportações) e formulário de divisão (`renderStructureForm`).
- **L1634–L1953:** Formulário manual de treino (`renderWorkoutForm`: exercícios primeiro escolhidos em sheet `openPicker`, demais campos em *"Mais opções"*), suporte a bi-set/super-set (`linkNext`, `supersets`).
- **L1954–L2325:** Execução (`renderWorkoutRun`), menu por exercício (`openMenu`: pular, reordenar, trocar inteligente via `pickAlternative`), card final para terminar antes (registrando séries parciais) ou descartar treino.
- **L2326–L2608:** Aba **Atividade** (`Resumo`, `Evolução`, `Histórico`), *"Séries por músculo na semana"* com contribuição proporcional de músculos secundários (`0.5`) sem recomendações automáticas.
- **L2609–L2984:** Compartilhamento de resumo em imagem Canvas (`shareSummary` via `MegTheme.token`), detalhe e edição retroativa de histórico (`renderHistoryDetail`, `renderHistoryEdit`).
- **L2985–L3269:** Configurações (`renderSettings`), perfil/equipamentos, roteador hash (`route()`) e animações (`animatePage`, `stagger`, `countUp`, `celebrate`).
- **L3270–L3753:** Tela **Exportar para análise** (`renderAnalysisExport`), backup/restauração JSON (oferecida também no cadastro), login, **Onboarding** (`renderOnboarding`) e tour de 1º uso em 4 passos (`showTour`: treino do dia, séries, opções e criação manual).
- **L3754–L4300:** Gráfico Peso/Repetições (`weightChartHtml`), recorde pessoal (`bestOf`, `recordOf`), *"Última vez"* por série, RIR com tooltip, tabela alinhada (`Série`, `Carga (kg)`, `Reps`, `check` com variantes para tempo/unilateral/sem carga), propagação do peso da 1ª série (preservando origem na sessão, ajustes manuais e séries feitas), cronômetro por série (`toggleSetTimer`, `timePerSide`), descanso configurável por treino (`startRest`, `resumeRest`), Web Audio `beep()` e `wakeLock`.
- **L4301–L4773:** Diálogos `<dialog>` de carga/observações (`openPersonalCard` — move os mesmos nós DOM para o modal e devolve ao fechar, restaurando eventos, rolagem e foco; para peso corporal exibe *"Minha evolução"*) e guia `.execution-guide` de **Ver execução** (`openExecutionVideo`), bottom sheets (`openSheet`, `confirmSheet`, `actionSheet`), aviso `meggym:storage-error` e bootstrap.

---

## 4. Comportamentos de Produto e Catálogo (`v68`)

### Estrutura do Exercício e do Painel "Ver execução"
- **Ordem na visualização do exercício:** 1º card **Ver execução** (miniatura vertical, play sobreposto, título/subtítulo e seta) → cards de prescrição (Séries, Reps/Tempo, Descanso, RIR) → tabela de Séries (com espaçamento dedicado do título/orientação) → **Minha carga** → **Minhas observações** → **Grupo muscular** → **Equipamentos**.
- **Bottom sheet `.execution-guide`:** Possui puxador com gesto de arrastar para fechar, cabeçalho com nome do exercício, corpo com rolagem própria contendo os cards **Execução** (instruções vêm antes do vídeo, inclusive quando não há vídeo) e **Demonstração** (player YouTube `9:16` carregado só ao abrir, com tela cheia nativa + modo expandido `.video-expanded` de compatibilidade), e rodapé fixo *"Voltar às séries"*. Ao fechar, interrompe o vídeo e preserva formulário, descanso, rolagem e foco.
- **Instruções por item (`item.instructions`):** Itens de fichas podem sobrescrever a descrição padrão do exercício (preservado em cópia/edição e congelado no histórico; se o usuário trocar o exercício durante a sessão, exibe a instrução do substituto).
- **Campos especiais de catálogo (`data/exercises.json`):**
  - `type`: `reps`, `unilateral` ou `tempo`.
  - `equipment`, `equipmentAny` (basta um deles) e `equipmentOptional` (permite registrar carga sem exigir o equipamento no filtro da versão livre).
  - `timePerSide`: tempo em segundos por lado; impede conclusão automática da série e disparo do descanso ao terminar apenas um lado (confirmação manual após os dois lados).
  - **Metadados biomecânicos preservados** (para troca inteligente e eventual reativação futura do treinador; classificados por regras de musculação, sujeitos a revisão por profissional de Educação Física): `pattern` (`empurrar-h/v`, `puxar-h/v`, `joelho`, `joelho-uni`, `dobradica`, `extensao-quadril`, `abducao`, `flexao-joelho`, `peito-iso`, `ombro-lateral`, `ombro-posterior`, `cotovelo-flexao/extensao`, `panturrilha`, `core-antiextensao/antirrotacao/lateral/flexao/extensao`, `cardio`), `muscles` (`1` primário, `0.5` secundário), `joints` (`lombar`, `cervical`, `ombro`, `cotovelo`, `punho`, `quadril`, `joelho`, `tornozelo`: `1` moderada, `2` alta), `position`, `complexity` (`1`–`3`), `impact` e cadeias `easier`/`harder`.

### Divisões de Fábrica (`data/workouts.json` — Seed `v6`)
- **Push/Pull (ABC):** 3 treinos iniciais (`peito-ombros-triceps`, `costas-biceps`, `legs`).
- **Hipertrofia Avançada (ABCD):** Antigo *Treino GPT v1*, mantendo IDs `treino-gpt-v1*`, 4 sessões por ciclo e 25 exercícios. A migração `renames` do seed `v6` renomeia apenas títulos de fábrica intocados, sem alterar fichas editadas, nomes personalizados ou snapshots históricos/abertos.
- **Turbo Kelw (ABC):** 3 sessões por ciclo (segunda A, quarta B, sexta C — 7/6/7 = 20 exercícios), 2 séries de trabalho, cargas prescritas em branco, 45–60 min, instruções específicas por exercício e orientações completas nas notas das fichas e na descrição da divisão (progressão manual para 3 séries nos 4 primeiros exercícios a partir da 3ª semana conforme recuperação; alternativa de ponte com calcanhares afastados documentada na flexora na bola).

---

## 5. Mapa de Rotas Hash (`index.html`)

| Rota | Tela / Comportamento |
| :--- | :--- |
| `#/inicio` (padrão) | Home: instalação PWA, *Treino de hoje*, *Sua semana* e divisão seguida. |
| `#/treinos` | Abas `Meu Treino` (padrão), `?aba=explorar` e `?aba=salvos`. |
| `#/treinos/novo` · `#/treinos/:id` · `#/treinos/:id/editar` | Criação manual, detalhe da ficha e edição (somente dono). |
| `#/treinos/:id/executar` | Sessão ativa do treino. |
| `#/estruturas/novo` · `#/estruturas/:id` · `#/estruturas/:id/editar` | Criação, detalhe e edição de divisões (A/B/C/D…). |
| `#/exercicios` · `#/exercicios/grupo/:grupoId` | Grupos musculares + busca global; lista filtrada por grupo. |
| `#/exercicios/ver/:id` · `#/exercicios/novo` · `#/exercicios/editar/:id` | Página completa do exercício e cadastro/edição de exercício do usuário. |
| `#/atividade` | Abas `Resumo` (padrão), `?aba=evolucao` e `?aba=historico`. |
| `#/atividade/historico/:id` · `#/atividade/historico/:id/editar` | Detalhe da sessão concluída (com compartilhamento em imagem) e edição/exclusão. |
| `#/atividade/exportar` | Exportação TXT, JSON e CSV (todo histórico, 30 ou 90 dias, com opção de dados pessoais). |
| `#/atividade/configuracoes` · `#/atividade/perfil` · `#/atividade/equipamentos` | Aparência, backup, atualização PWA, dados pessoais (idade/sexo guardados para uso futuro) e equipamentos. |
| `#/treinador` · `#/assistente` | Rotas legadas: redirecionam via `location.replace` para `#/treinos/novo`. |

> **Dica para testes e prints:** Navegar para o mesmo `location.hash` não dispara `hashchange`. Navegue antes para `#/x` para forçar nova renderização.

---

## 6. Modelo de Dados e Integridade (`localStorage`)

- **Chaves globais:** `meggym.users`, `meggym.currentUser`, `meggym.workouts`, `meggym.structures`, `meggym.customExercises`, `meggym.history`, `meggym.workoutsSeed`, `meggym.theme`, `meggym.style`.
- **Chaves por perfil (`<prefixo>.<userId>`):** `meggym.session.`, `meggym.rest.`, `meggym.plan.`, `meggym.saved.`, `meggym.exloads.`, `meggym.wlog.`, `meggym.exnotes.`, `meggym.notes.`. (Dados antigos de perfis como `coachPrefs`, `limits` e `painLog` permanecem preservados em backups.)
- **Garantias transacionais (`v57+`):**
  - `writeBatch` grava múltiplas chaves (incluindo versão do `applySeed`, `finishSession`, `updateHistory`, `deleteHistory`, `importBackup`) com rollback integral se faltar espaço.
  - `finishSession` só limpa `session` após persistir `history` e `exerciseLoads`, evitando perda ou duplicação em nova tentativa.
  - Sessões congelam a ficha original (`session.workout`); `saveWorkout` congela sessões legadas abertas de qualquer perfil antes de editar a ficha.
  - *Minha carga* (`exerciseLoads`) usa a 1ª série como referência atual; o gráfico (`weightLog`) combina o máximo diário realizado no histórico com cargas manuais (`source: "manual"`). Editar/excluir histórico recalcula o gráfico e o recorde sem sobrescrever a carga atual.
  - `validateBackup` valida todo o payload (tipos, datas reais, índices de sessão, IDs únicos e bloqueio de `__proto__`/`constructor`/`prototype`) antes de gravar.

---

## 7. Design System e Regras de CSS

1. **Nunca editar `assets/css/style.css` diretamente:** Editar apenas os 13 módulos em `assets/css/` (`tokens`, `themes`, `base`, `layout`, `controls`, `cards`, `training`, `activity`, `onboarding`, `admin`, `overlays`, `motion`, `utilities`) e rodar `npm run css:build`. `design-system.css` é exclusivo da galeria.
2. **Contrato verificado por `tests/design-system.test.mjs`:**
   - Proibido usar cores literais (`#hex`, `rgb()`, `rgba()`) fora de `tokens.css` e `themes.css`.
   - Proibido usar `font-size: ...rem` literal ou `z-index` fora da escala de tokens.
   - Proibido usar `style="..."` inline para apresentação; `style` inline só pode passar custom properties de dados (`--group-color`, `--band-color`, `--hero-image`, `--progress`, `--bar-value`, `--i`, `--p` e variáveis de confete).
3. **Acessibilidade e sobreposições:** WCAG 2.0 A/AA verificada via `axe-core` nos 4 estilos × claro/escuro. Manter reservas `--resume-reserve` / `--rest-reserve` e a limpeza de `transform`/animações em ancestrais durante `.video-expanded` (nunca recriar o `<iframe>` ao expandir).

---

## 8. Checklist Obrigatório a Cada Publicação

1. Incrementar a versão `N` simultaneamente em:
   - `sw.js`: constante `VERSION = "vN"` e todas as entradas `?v=N` de `CORE` (lembrando que `sw.js` não usa `skipWaiting` automático e isola `admin.html` e `design-system.html` do shell `./index.html`).
   - `index.html`, `admin.html`, `design-system.html` e `assets/css/base.css` (URL da fonte `material-symbols-rounded.woff2?v=N`).
2. Se adicionou ícones novos, rodar `python3 tools/update-icons.py` (ícones não detectáveis por regex entram na lista `EXTRA` do script).
3. Rodar `npm run css:build` e incluir `assets/css/style.css` no commit.
4. Rodar `npm test` (valida `css:check` + 90 testes em 18 arquivos `.test.mjs`, mesmo pipeline de `.github/workflows/testes.yml`).
5. **Fluxo Git:** Publicar na branch de trabalho (quando aplicável, ex.: `claude/exercise-site-muscle-groups-i8queb`) e na `main`.

---

## 9. Banco Supabase (Free Tier) e Pendências

- **Scripts SQL em `supabase/`:**
  1. `supabase/schema.sql`: tabelas (`admins`, `groups`, `exercises`, `profiles`, `custom_exercises`, `workouts`, `structures`, `workout_history`, `user_app_state`), RLS completo por dono/visibilidade e RPC `get_ranking(p_period, p_tz)` (`SECURITY DEFINER`, sem expor PII).
  2. `supabase/seed-catalog.sql`: gerado por `node tools/generate-supabase-seed.mjs` com os 12 grupos, 172 exercícios, 10 treinos e 3 divisões de fábrica.
  3. `supabase/convites.sql`: opcional para convites de **administradores** em `/admin.html` (o cadastro de praticantes em `index.html` é aberto).
- **Pendências:**
  - Rodar `supabase/schema.sql` e `supabase/seed-catalog.sql` no SQL Editor do projeto Supabase e configurar URLs de redirecionamento no Auth (`https://marcodsvinicius.github.io/MegGym/` e `/admin.html`).
  - Validar instalação PWA, login/sync e fluxo de atualização em iPhone (Safari) e Android reais.

---

## 10. Comandos Rápidos

```bash
python3 -m http.server 8000                  # Servidor local (não abrir via file://)
npm install && npx playwright install chromium
npm run css:build                            # Regera assets/css/style.css
npm run css:check                            # Verifica se style.css está sincronizado
node tools/generate-supabase-seed.mjs        # Regera supabase/seed-catalog.sql
npm test                                     # Suíte completa (93 testes + axe-core)
MOTION=1 npm test                            # Suíte com animações habilitadas
python3 tools/update-icons.py                # Atualiza subset da fonte Material Symbols
```
