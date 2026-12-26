"use strict";
// A round of real starters, read out a word at a time (optionally aloud via Web Speech API),
// with fuzzy typed-answer checking, live Ghost Opponent broadcast comparison, episode play,
// and persistent per-subject accuracy tracking.
const bank = globalThis.questionBank;
const get = id => document.getElementById(id);
const fmt = n => new Intl.NumberFormat("en-GB").format(n);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
const episodes = new Map(bank.episodes.map(e => [e.id, e]));
const memory = {
  read(key) { try { return localStorage.getItem("uc-play-" + key); } catch { return null; } },
  write(key, value) { try { localStorage.setItem("uc-play-" + key, value); } catch { /* private window */ } },
  readJson(key, fallback) { try { return JSON.parse(localStorage.getItem("uc-play-" + key)) || fallback; } catch { return fallback; } },
  writeJson(key, value) { try { localStorage.setItem("uc-play-" + key, JSON.stringify(value)); } catch {} },
};

// --- Fuzzy quizbowl / University Challenge answer grader ---
function normAns(s) {
  return String(s || "")
    .normalize("NFKD").replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/^(?:the|a|an|sir|saint|st|dr|lord|lady|king|queen)\s+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
function editDist(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = curr;
  }
  return prev[b.length];
}
function canonicalVariants(canonical) {
  const raw = String(canonical || "");
  const out = new Set();
  const add = v => { const n = normAns(v); if (n) out.add(n); };
  add(raw);
  // Strip parentheticals like "(accept ...)" and also extract accepted alternatives inside them.
  const noParen = raw.replace(/\([^)]*\)|\[[^\]]*\]/g, " ");
  add(noParen);
  for (const m of raw.matchAll(/\((?:accept|or|also)?\s*([^)]+)\)/gi)) add(m[1]);
  for (const part of noParen.split(/\s+(?:or|accept)\s+|\/|;/i)) {
    add(part);
    // Surname-only acceptance for "First Last" answers (e.g. "Ramanujan" for "Srinivasa Ramanujan").
    const words = normAns(part).split(" ").filter(Boolean);
    if (words.length >= 2 && words[words.length - 1].length >= 4 && !/^\d+$/.test(words[words.length - 1])) {
      out.add(words[words.length - 1]);
    }
  }
  return [...out];
}
function gradeAnswer(guess, canonical) {
  const g = normAns(guess);
  if (!g) return { matched: false, empty: true, score: 0 };
  const variants = canonicalVariants(canonical);
  for (const v of variants) {
    if (g === v) return { matched: true, exact: true, matchedVariant: v };
    // Allow containment when guess is substantial (>=5 chars) and covers a full token.
    if (g.length >= 5 && (v.split(" ").includes(g) || g.split(" ").includes(v))) {
      if (v.length >= 4) return { matched: true, exact: false, matchedVariant: v };
    }
    const maxDist = v.length >= 8 ? 2 : v.length >= 5 ? 1 : 0;
    if (maxDist > 0 && Math.abs(g.length - v.length) <= maxDist && editDist(g, v) <= maxDist) {
      return { matched: true, exact: false, matchedVariant: v };
    }
  }
  return { matched: false, empty: false };
}

// --- Studio buzzer chime (Web Audio) & UK host voice (Web Speech API) ---
let audioCtx = null;
function playBuzzerChime() {
  const mode = get("play-voice")?.value || "off";
  if (mode === "off") return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const now = audioCtx.currentTime;
    for (const [freq, dur, gain] of [[880, 0.14, 0.12], [1108.73, 0.22, 0.09]]) {
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.type = "triangle"; osc.frequency.setValueAtTime(freq, now);
      g.gain.setValueAtTime(gain, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(g); g.connect(audioCtx.destination);
      osc.start(now); osc.stop(now + dur);
    }
  } catch {}
}
let ukVoice = null;
function pickVoice() {
  if (!("speechSynthesis" in window)) return null;
  const voices = speechSynthesis.getVoices();
  return voices.find(v => /en[-_]GB/i.test(v.lang) && /daniel|oliver|arthur|serena|kate|google uk/i.test(v.name))
    || voices.find(v => /en[-_]GB/i.test(v.lang))
    || voices.find(v => /^en/i.test(v.lang))
    || null;
}
if ("speechSynthesis" in window) {
  ukVoice = pickVoice();
  speechSynthesis.onvoiceschanged = () => { ukVoice = pickVoice(); };
}
function stopSpeech() { try { if ("speechSynthesis" in window) speechSynthesis.cancel(); } catch {} }
function speak(text) {
  if ((get("play-voice")?.value || "off") !== "voice" || !("speechSynthesis" in window)) return;
  try {
    stopSpeech();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "en-GB";
    if (!ukVoice) ukVoice = pickVoice();
    if (ukVoice) u.voice = ukVoice;
    const ms = Number(get("play-speed")?.value || 240);
    u.rate = ms <= 160 ? 1.28 : ms >= 300 ? 0.92 : 1.08;
    speechSynthesis.speak(u);
  } catch {}
}

// --- Build starter+bonus pool ---
const pool = [];
{
  let current = null;
  for (const q of bank.questions) {
    if (q.kind === "starter") {
      current = { q, bonuses: [] };
      if (q.attempts?.length && q.question.split(/\s+/).length >= 8) pool.push(current);
    } else if (current && current.q.video_id === q.video_id && current.bonuses.length < 3) current.bonuses.push(q);
  }
}
const playable = pool.filter(s => s.bonuses.length);

// Compute broadcast ("On air") points for a starter + its bonuses.
function broadcastStarterPoints(q) {
  let pts = 0;
  for (const a of q.attempts || []) {
    if (a.outcome === "correct") pts += 10;
    else if (a.outcome === "incorrect" && a.penalty) pts -= 5;
  }
  return pts;
}
function broadcastBonusPoints(bonuses) {
  let pts = 0;
  for (const b of bonuses) {
    if ((b.attempts || []).some(a => a.outcome === "correct")) pts += 5;
  }
  return pts;
}

// Subject stats in localStorage for Weakness Radar & Weak-Subject Drill.
function recordSubjectStat(cat, right) {
  if (!cat) return;
  const stats = memory.readJson("cat-stats", {});
  const row = stats[cat] || { ok: 0, n: 0 };
  row.n++; if (right) row.ok++;
  stats[cat] = row;
  memory.writeJson("cat-stats", stats);
}
function weakCategories() {
  const stats = memory.readJson("cat-stats", {});
  return Object.entries(stats)
    .filter(([, r]) => r.n >= 2)
    .map(([c, r]) => ({ c, acc: r.ok / r.n, n: r.n }))
    .sort((a, b) => a.acc - b.acc || b.n - a.n);
}

// Populate setup controls & multi-category picker.
const picker = get("category-picker");
const catChips = get("play-categories");
const catSummary = get("cat-summary");
const catAllBtn = get("cat-all");
const catWeakBtn = get("cat-weak");
const matchBonusesCheck = get("play-match-bonuses");
const catBonusWrap = get("cat-bonus-wrap");
const catNote = get("cat-note");
const epSelect = get("play-episode");
const voiceSelect = get("play-voice");

// Available categories sorted alphabetically (exclude 0–4 starter noise buckets).
const categoryCounts = new Map();
for (const s of playable) {
  const c = s.q.category;
  if (c) categoryCounts.set(c, (categoryCounts.get(c) || 0) + 1);
}
const availableCategories = [...categoryCounts.entries()]
  .filter(([, n]) => n >= 5)
  .map(([c]) => c)
  .sort((a, b) => a.localeCompare(b));
const categoryLookup = new Map(availableCategories.map(c => [c.toLowerCase(), c]));

const selectedCategories = new Set();
let weakMode = false;

function sortedSelected() {
  return [...selectedCategories].sort((a, b) => a.localeCompare(b));
}
function activeCategorySet() {
  if (weakMode) {
    const weak = weakCategories().slice(0, 3).map(w => w.c).filter(c => categoryCounts.has(c));
    if (weak.length) return new Set(weak);
  }
  return selectedCategories;
}
function matchingStarters() {
  const active = activeCategorySet();
  if (!active.size) return playable;
  const filtered = playable.filter(s => active.has(s.q.category));
  return filtered.length ? filtered : playable;
}
function matchingBonusSets(active) {
  if (!active.size) return playable.map(s => s.bonuses);
  return playable.filter(s => s.bonuses.length && s.bonuses.every(b => active.has(b.category))).map(s => s.bonuses);
}
function formatCategoryList(cats) {
  if (!cats.length) return "All subjects";
  if (cats.length <= 3) return cats.join(", ");
  return cats.slice(0, 2).join(", ") + " +" + (cats.length - 2) + " more";
}
function syncCategoryUrl() {
  try {
    const params = new URLSearchParams(location.search);
    if (epSelect.value) {
      params.delete("category");
      params.set("video", epSelect.value);
    } else {
      params.delete("video");
      if (weakMode) params.set("category", "weakest");
      else if (selectedCategories.size) params.set("category", sortedSelected().join(","));
      else params.delete("category");
    }
    const qs = params.toString();
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
  } catch {}
}
function saveCategoryPrefs() {
  memory.writeJson("categories", weakMode ? ["__weak__"] : sortedSelected());
  memory.write("match-bonuses", matchBonusesCheck.checked ? "1" : "0");
}
function renderCategoryPicker() {
  const epActive = Boolean(epSelect.value);
  const weak = weakCategories();
  catWeakBtn.hidden = weak.length < 2;
  if (weak.length < 2) weakMode = false;
  if (!catWeakBtn.hidden) {
    catWeakBtn.title = "Select your weakest subjects: " + weak.slice(0, 3).map(w => w.c).join(", ");
  }
  picker.classList.toggle("is-disabled", epActive);
  catAllBtn.setAttribute("aria-pressed", String(!epActive && !weakMode && selectedCategories.size === 0));
  catWeakBtn.setAttribute("aria-pressed", String(!epActive && weakMode));

  const active = activeCategorySet();
  catChips.replaceChildren();
  for (const c of availableCategories) {
    const chip = el("button", "", "cat-chip");
    chip.type = "button";
    chip.dataset.category = c;
    const on = !epActive && (weakMode ? active.has(c) : selectedCategories.has(c));
    chip.setAttribute("aria-pressed", String(on));
    chip.append(c, " ", el("small", fmt(categoryCounts.get(c))));
    chip.addEventListener("click", () => {
      if (epSelect.value) epSelect.value = "";
      if (weakMode) {
        weakMode = false;
        selectedCategories.clear();
      }
      if (selectedCategories.has(c)) selectedCategories.delete(c);
      else selectedCategories.add(c);
      saveCategoryPrefs();
      syncCategoryUrl();
      idle(false);
      [...catChips.querySelectorAll("button")].find(b => b.dataset.category === c)?.focus({ preventScroll: true });
    });
    catChips.append(chip);
  }

  const filtered = matchingStarters();
  const hasFilter = !epActive && active.size > 0;
  matchBonusesCheck.disabled = !hasFilter;
  catBonusWrap.classList.toggle("is-muted", !hasFilter);
  if (epActive) {
    catSummary.textContent = "Paused for full-episode play";
    catNote.hidden = false;
    catNote.textContent = "Click any category chip to switch back to category mix.";
  } else if (weakMode) {
    catSummary.textContent = "Weakest: " + formatCategoryList([...active]) + " (" + fmt(filtered.length) + " starters)";
    catNote.hidden = true;
  } else if (selectedCategories.size) {
    catSummary.textContent = formatCategoryList(sortedSelected()) + " (" + fmt(filtered.length) + " starters)";
    catNote.hidden = true;
  } else {
    catSummary.textContent = "All subjects (" + fmt(playable.length) + " starters)";
    catNote.hidden = true;
  }
}

catAllBtn.addEventListener("click", () => {
  if (epSelect.value) epSelect.value = "";
  weakMode = false;
  selectedCategories.clear();
  saveCategoryPrefs();
  syncCategoryUrl();
  idle(false);
});
catWeakBtn.addEventListener("click", () => {
  if (weakCategories().length < 2) return;
  if (epSelect.value) epSelect.value = "";
  weakMode = !weakMode;
  if (weakMode) selectedCategories.clear();
  saveCategoryPrefs();
  syncCategoryUrl();
  idle(false);
});
matchBonusesCheck.addEventListener("change", () => {
  saveCategoryPrefs();
  showBest();
});

// Restore category & bonus-matching preferences (URL params override saved browser prefs).
const savedMatchBonuses = memory.read("match-bonuses");
if (savedMatchBonuses != null) matchBonusesCheck.checked = savedMatchBonuses !== "0";
const urlParams = new URLSearchParams(location.search);
const urlCats = urlParams.get("category") || urlParams.get("categories");
if (urlCats) {
  if (urlCats.toLowerCase() === "weakest" || urlCats === "__weak__") {
    weakMode = weakCategories().length >= 2;
  } else {
    for (const raw of urlCats.split(",")) {
      const hit = categoryLookup.get(raw.trim().toLowerCase());
      if (hit) selectedCategories.add(hit);
    }
  }
} else {
  const savedCats = memory.readJson("categories", []);
  if (Array.isArray(savedCats)) {
    if (savedCats.includes("__weak__") && weakCategories().length >= 2) weakMode = true;
    else {
      for (const c of savedCats) {
        const hit = categoryLookup.get(String(c).toLowerCase());
        if (hit) selectedCategories.add(hit);
      }
    }
  }
}

// Populate Episode selector (newest-first) for full-match play!
const playableByVideo = new Map();
for (const s of playable) {
  if (!playableByVideo.has(s.q.video_id)) playableByVideo.set(s.q.video_id, []);
  playableByVideo.get(s.q.video_id).push(s);
}
const playableEpisodes = [...playableByVideo.keys()]
  .map(id => episodes.get(id)).filter(Boolean)
  .sort((a, b) => (b.air_date || "").localeCompare(a.air_date || "")
    || (b.competition || "").localeCompare(a.competition || "", "en", { numeric: true })
    || (b.episode || 0) - (a.episode || 0));
for (const e of playableEpisodes) {
  const label = [e.competition, e.episode != null ? "E" + e.episode : "", (e.teams || []).join(" v ") || e.title].filter(Boolean).join(" · ")
    + " (" + playableByVideo.get(e.id).length + " starters)";
  epSelect.add(new Option(label, e.id));
}

const nameInput = get("play-name");
nameInput.value = memory.read("name") || "";
voiceSelect.value = memory.read("voice") || "sfx";
function showName() { get("nameplate").textContent = nameInput.value.trim() || "You"; }
nameInput.addEventListener("input", () => { memory.write("name", nameInput.value.trim()); showName(); });
voiceSelect.addEventListener("change", () => memory.write("voice", voiceSelect.value));
showName();

const game = { phase: "idle", list: [], at: 0, score: 0, ghost: 0, log: [], timer: 0, words: [], shown: 0, bonusAt: 0, entry: null, lastGuess: null };
const actions = get("stage-actions");
const guessForm = get("guess-form");
const guessInput = get("guess-input");

function button(label, cls, key, run) {
  const b = el("button", label, cls); b.type = "button"; b.dataset.key = key;
  if (key) b.append(" ", el("kbd", key === " " ? "space" : key.toUpperCase()));
  b.querySelector("kbd")?.setAttribute("aria-hidden", "true");
  b.addEventListener("click", run);
  return b;
}
function setActions(...buttons) { actions.replaceChildren(...buttons); buttons[0]?.focus({ preventScroll: true }); }
function setActionsNoFocus(...buttons) { actions.replaceChildren(...buttons); }
function setScore(delta) {
  game.score += delta;
  const box = get("score"); box.textContent = String(game.score);
  if (delta) { box.classList.remove("bump"); void box.offsetWidth; box.classList.add("bump"); }
}
function addGhost(delta) {
  game.ghost += delta;
  get("ghost-score").textContent = String(game.ghost);
}
function light(on) { get("nameplate").classList.toggle("lit", on); }
function bestKey() {
  if (epSelect.value) return "best-ep-" + epSelect.value;
  const suffix = weakMode ? "__weak__" : selectedCategories.size ? sortedSelected().join(",") : "all";
  return "best-" + get("play-length").value + "-" + suffix;
}
function showBest() {
  const best = memory.read(bestKey());
  const ep = epSelect.value ? episodes.get(epSelect.value) : null;
  const label = weakMode ? " of your weakest subjects"
    : selectedCategories.size ? " of " + formatCategoryList(sortedSelected())
    : "";
  get("play-best").textContent = best == null ? ""
    : ep ? "Your best on " + (ep.teams || []).join(" v ") + ": " + best
    : "Your best over " + get("play-length").value + " starters" + label + ": " + best;
}
function onTheNight(q) {
  const right = q.attempts.find(a => a.outcome === "correct");
  const wrong = q.attempts.filter(a => a.outcome === "incorrect").length;
  const e = episodes.get(q.video_id);
  const where = [e?.competition, (e?.teams || []).join(" v ")].filter(Boolean).join(", ");
  const who = right ? [right.player, right.team].filter(Boolean).join(" of ") : "";
  return (right ? "On the night: " + (who || "one of the teams") + " got it" + (wrong ? " after " + (wrong === 1 ? "a wrong answer" : wrong + " wrong answers") : "")
    : "On the night: nobody got it") + (where ? " (" + where + ")." : ".");
}
function paint() {
  const h = get("stage-question"); h.replaceChildren();
  h.append(game.words.slice(0, game.shown).join(" "));
  if (game.phase !== "reading" && game.phase !== "buzzed" && game.shown < game.words.length) h.append(" ", el("span", game.words.slice(game.shown).join(" "), "unread"));
}

function showGrade(guess, canonical) {
  const badge = get("stage-grade");
  if (!guess || !guess.trim()) { badge.hidden = true; return null; }
  const res = gradeAnswer(guess, canonical);
  badge.hidden = false;
  badge.className = "grade-badge " + (res.matched ? "match" : "miss");
  badge.textContent = res.matched
    ? `✓ Auto-check: “${guess.trim()}” matches accepted answer`
    : `✗ Auto-check: “${guess.trim()}” did not closely match — confirm below`;
  return res;
}

function start() {
  stopSpeech();
  const chosenEp = epSelect.value;
  let list = [];
  if (chosenEp && playableByVideo.has(chosenEp)) {
    list = [...playableByVideo.get(chosenEp)];
  } else {
    const wanted = Number(get("play-length").value);
    const active = activeCategorySet();
    const source = matchingStarters();
    const matchBonuses = active.size > 0 && matchBonusesCheck.checked;
    const bonusPool = matchBonuses ? matchingBonusSets(active) : [];
    const usedBonuses = new Set();
    const seen = new Set();
    while (list.length < Math.min(wanted, source.length)) {
      const s = source[Math.floor(Math.random() * source.length)];
      if (seen.has(s)) continue;
      seen.add(s);
      let bonuses = s.bonuses;
      if (matchBonuses && bonusPool.length && !bonuses.every(b => active.has(b.category))) {
        const available = bonusPool.filter(bs => !usedBonuses.has(bs));
        const from = available.length ? available : bonusPool;
        bonuses = from[Math.floor(Math.random() * from.length)];
      }
      usedBonuses.add(bonuses);
      list.push({ q: s.q, bonuses });
    }
  }
  Object.assign(game, { list, at: 0, score: 0, ghost: 0, log: [], lastGuess: null });
  get("score").textContent = "0";
  get("ghost-score").textContent = "0";
  get("stage-results").hidden = true;
  get("setup").hidden = true;
  nextStarter();
}
function nextStarter() {
  if (game.at >= game.list.length) return finish();
  const s = game.list[game.at];
  game.entry = { s, starter: 0, bonus: 0, bonusRight: 0, bonusAsked: 0, early: false, result: "", ghostPts: 0 };
  game.words = s.q.question.split(/\s+/); game.shown = 0; game.phase = "reading";
  get("stage-question").parentElement.classList.remove("settled");
  light(false);
  guessForm.hidden = true; guessInput.value = "";
  get("progress").textContent = "Starter " + (game.at + 1) + " of " + game.list.length;
  get("stage-kicker").textContent = "Starter for ten / " + s.q.category;
  get("stage-intro").hidden = true; get("stage-reveal").hidden = true;
  paint();
  speak(s.q.question);
  setActions(button("Buzz", "buzz-big", " ", buzz));
  clearInterval(game.timer);
  game.timer = setInterval(() => {
    game.shown++; paint();
    if (game.shown >= game.words.length) {
      clearInterval(game.timer);
      if (game.phase === "reading") actions.append(button("Pass", "btn", "p", pass));
    }
  }, Number(get("play-speed").value));
}
function buzz() {
  if (game.phase !== "reading") return;
  clearInterval(game.timer);
  stopSpeech();
  playBuzzerChime();
  game.entry.early = game.shown < game.words.length;
  game.phase = "buzzed"; light(true);
  get("stage-kicker").textContent = (nameInput.value.trim() || "You") + (game.entry.early ? ", interrupting" : "") + " / give your answer";
  guessForm.hidden = false; guessInput.value = "";
  setActions(button("Reveal without typing", "btn", " ", () => reveal(false, "")));
  guessInput.focus();
}
function pass() { if (game.phase === "reading") { clearInterval(game.timer); stopSpeech(); reveal(true, ""); } }
function reveal(passed, guess) {
  const { s } = game.entry;
  guessForm.hidden = true;
  game.phase = "marking"; paint();
  get("stage-answer").textContent = s.q.answer;
  get("stage-night").textContent = onTheNight(s.q);
  const grade = passed ? (get("stage-grade").hidden = true, null) : showGrade(guess, s.q.answer);
  get("stage-reveal").hidden = false;
  // Credit ghost opponent with what the broadcast teams scored on this starter (+ bonuses if you don't take them).
  const gStarter = broadcastStarterPoints(s.q);
  game.entry.ghostPts += gStarter;
  addGhost(gStarter);
  if (passed) {
    game.entry.result = "passed";
    recordSubjectStat(s.q.category, false);
    const gBonus = broadcastBonusPoints(s.bonuses);
    game.entry.ghostPts += gBonus; addGhost(gBonus);
    return afterStarter(false);
  }
  const yesBtn = button("I had it", "btn yes", "y", () => markStarter(true));
  const noBtn = button("Not quite", "btn no", "n", () => markStarter(false));
  if (grade && !grade.matched) setActions(noBtn, yesBtn);
  else setActions(yesBtn, noBtn);
}
function markStarter(right) {
  const e = game.entry;
  e.starter = right ? 10 : e.early ? -5 : 0;
  e.result = right ? "correct" : e.early ? "wrong, interrupted" : "wrong";
  recordSubjectStat(e.s.q.category, right);
  setScore(e.starter);
  if (!right) {
    const gBonus = broadcastBonusPoints(e.s.bonuses);
    e.ghostPts += gBonus; addGhost(gBonus);
  }
  afterStarter(right);
}
function afterStarter(right) {
  light(false);
  game.phase = "between"; game.bonusAt = 0;
  const more = game.at + 1 < game.list.length;
  setActions(right ? button("Take the bonuses", "btn primary", " ", nextBonus)
    : button(more ? "Next starter" : "See your score", "btn primary", " ", endStarter));
}
function revealBonus(guess) {
  const { s } = game.entry;
  const b = s.bonuses[game.bonusAt];
  guessForm.hidden = true;
  stopSpeech();
  game.phase = "bonus-marking";
  get("stage-answer").textContent = b.answer;
  const tried = b.attempts.find(a => ["correct", "incorrect", "pass"].includes(a.outcome));
  get("stage-night").textContent = tried ? "On the night: " + (tried.team || "the team") + (tried.outcome === "correct" ? " got it." : tried.outcome === "pass" ? " passed." : " got it wrong.") : "";
  const grade = showGrade(guess, b.answer);
  get("stage-reveal").hidden = false;
  if ((b.attempts || []).some(a => a.outcome === "correct")) {
    game.entry.ghostPts += 5; addGhost(5);
  }
  const yesBtn = button("Got it", "btn yes", "y", () => markBonus(true));
  const noBtn = button("Missed", "btn no", "n", () => markBonus(false));
  if (grade && !grade.matched) setActions(noBtn, yesBtn);
  else setActions(yesBtn, noBtn);
}
function nextBonus() {
  const { s } = game.entry;
  if (game.bonusAt >= s.bonuses.length) return endStarter();
  const b = s.bonuses[game.bonusAt];
  game.phase = "bonus";
  game.words = b.question.split(/\s+/); game.shown = game.words.length; paint();
  get("stage-kicker").textContent = "Bonus " + (game.bonusAt + 1) + " of " + s.bonuses.length + " for five / " + b.category;
  get("stage-intro").hidden = !b.set_intro; get("stage-intro").textContent = b.set_intro || "";
  get("stage-reveal").hidden = true;
  guessForm.hidden = false; guessInput.value = "";
  speak((b.set_intro ? b.set_intro + " " : "") + b.question);
  setActions(button("Show answer", "btn", " ", () => revealBonus("")));
  guessInput.focus();
}
function markBonus(right) {
  const e = game.entry;
  const b = e.s.bonuses[game.bonusAt];
  recordSubjectStat(b.category, right);
  e.bonusAsked++; if (right) { e.bonusRight++; e.bonus += 5; setScore(5); }
  game.bonusAt++; nextBonus();
}
function endStarter() { game.log.push(game.entry); game.at++; nextStarter(); }

function finish() {
  stopSpeech();
  guessForm.hidden = true;
  game.phase = "done"; get("stage-question").parentElement.classList.add("settled");
  const log = game.log;
  const right = log.filter(e => e.starter === 10).length;
  const lost = log.filter(e => e.starter < 0).length;
  const asked = log.reduce((n, e) => n + e.bonusAsked, 0), got = log.reduce((n, e) => n + e.bonusRight, 0);
  const previous = memory.read(bestKey());
  const record = previous == null || game.score > Number(previous);
  if (record) memory.write(bestKey(), String(game.score));
  renderCategoryPicker();
  showBest();
  get("progress").textContent = "Full time";
  const beatGhost = game.score > game.ghost;
  get("stage-kicker").textContent = record && previous != null ? "Full time / a new best" : "Full time";
  get("stage-intro").hidden = true; get("stage-reveal").hidden = true;
  get("stage-question").textContent = (nameInput.value.trim() || "You") + " finished on " + fmt(game.score) + " points"
    + " (teams on air: " + fmt(game.ghost) + (beatGhost ? " — you beat the broadcast!" : "") + ").";
  const box = get("stage-results"); box.replaceChildren(); box.hidden = false;
  const tally = el("div", "", "tally");
  for (const [value, label] of [
    [right + " of " + log.length, "starters answered"],
    [asked ? Math.round(100 * got / asked) + "%" : "–", asked ? "of bonuses converted (" + got + " of " + asked + ")" : "no bonuses earned"],
    [String(lost), lost === 1 ? "five-point penalty" : "five-point penalties"],
    [fmt(game.ghost) + " pts", "scored by the televised teams on these questions"],
  ]) { const f = el("div", "", "figure"); f.append(el("strong", value), el("span", label)); tally.append(f); }

  const weak = weakCategories();
  if (weak.length >= 2) {
    const radar = el("p", "Your browser subject accuracy (weakest first): " +
      weak.slice(0, 6).map(w => `${w.c} ${Math.round(w.acc * 100)}% (${w.n})`).join(" · "), "play-radar");
    box.append(tally, radar);
  } else {
    box.append(tally);
  }

  const list = el("ol", "", "card-list");
  for (const e of log) {
    const li = el("li"), points = e.starter + e.bonus, body = el("div"), a = el("a", e.s.q.question);
    a.href = "index.html?" + new URLSearchParams({ video: e.s.q.video_id, at: String(e.s.q.start) });
    body.append(a, el("small", e.s.q.answer + " · " + e.result + (e.bonusAsked ? ", " + e.bonusRight + " of " + e.bonusAsked + " bonuses" : "") + " · on air: " + e.ghostPts + " pts"));
    li.append(el("b", (points > 0 ? "+" : points < 0 ? "−" : "") + Math.abs(points), points < 0 ? "neg" : ""), body);
    list.append(li);
  }
  box.append(list);
  const endButtons = [button("Play again", "btn primary", " ", start), button("Change the settings", "btn", "", idle)];
  if (epSelect.value) {
    const ml = el("a", "View match stats", "btn"); ml.href = "match.html?" + new URLSearchParams({ video: epSelect.value });
    endButtons.push(ml);
  }
  setActions(...endButtons);
}
function idle(focusAction = true) {
  clearInterval(game.timer);
  stopSpeech();
  guessForm.hidden = true;
  game.phase = "idle"; light(false);
  get("setup").hidden = false;
  get("score").textContent = "0";
  get("ghost-score").textContent = "0";
  renderCategoryPicker();
  const ep = epSelect.value ? episodes.get(epSelect.value) : null;
  const active = activeCategorySet();
  const poolSize = ep ? playableByVideo.get(ep.id).length : matchingStarters().length;
  get("progress").textContent = ep
    ? (ep.teams || []).join(" v ") + " · " + poolSize + " starters"
    : (active.size ? formatCategoryList([...active].sort((a, b) => a.localeCompare(b))) + " · " : "") + fmt(poolSize) + " starters to draw from";
  get("stage-kicker").textContent = "Fingers on buzzers";
  get("stage-intro").hidden = true; get("stage-reveal").hidden = true; get("stage-results").hidden = true;
  get("stage-question").textContent = "Ten points for a starter, five for each bonus, and five off for a wrong interruption.";
  get("play-length").disabled = Boolean(epSelect.value);
  showBest();
  (focusAction ? setActions : setActionsNoFocus)(button("Start the round", "btn primary", " ", start));
}
guessForm.addEventListener("submit", ev => {
  ev.preventDefault();
  if (game.phase === "buzzed") reveal(false, guessInput.value);
  else if (game.phase === "bonus") revealBonus(guessInput.value);
});
document.addEventListener("keydown", event => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.target.closest("input, select, a")) return;
  const key = event.key.toLowerCase();
  if (event.target.closest("button") && (key === " " || key === "enter")) return;
  const target = [...actions.querySelectorAll("button")].find(b => b.dataset.key === key);
  if (target) { event.preventDefault(); target.click(); }
});
get("setup").addEventListener("submit", event => event.preventDefault());
epSelect.addEventListener("change", () => { syncCategoryUrl(); idle(); });
get("play-length").addEventListener("change", showBest);

// Support ?video=<id> deep links (e.g. "Play this match" from match.html).
const startVideo = urlParams.get("video");
if (startVideo && playableByVideo.has(startVideo)) epSelect.value = startVideo;
idle();
