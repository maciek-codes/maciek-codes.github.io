"use strict";
// Match statistics and interactive minute-by-minute score progression chart.
const bank = globalThis.questionBank || { episodes: [], questions: [], brackets: {} };
const roster = Array.isArray(globalThis.teamRosters) ? globalThis.teamRosters : [];
const get = id => document.getElementById(id);
const fmt = n => new Intl.NumberFormat("en-GB").format(n);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const SVG = "http://www.w3.org/2000/svg";
const COLORS = ["#2247d8", "#d97706"]; // Team 1 (studio blue), Team 2 (amber-ochre)

function svgEl(tag, attrs = {}) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

function ytUrl(ep, sec) {
  const u = new URL("https://www.youtube.com/watch");
  const timed = Number.isFinite(sec) && sec >= 0;
  const part = timed ? [...(ep?.parts || [])].reverse().find(p => sec >= p.offset) : null;
  u.searchParams.set("v", part?.id || ep?.caption_video_id || ep?.id);
  if (timed) u.searchParams.set("t", Math.floor(sec - (part?.offset || 0)) + "s");
  return u.href;
}

function link(text, page, params) {
  const a = el("a", text);
  a.href = page + "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ""));
  return a;
}

// Index primary episodes that have questions in the bank, plus official bracket match info.
const questionsByVideo = new Map();
for (const q of bank.questions || []) {
  if (!questionsByVideo.has(q.video_id)) questionsByVideo.set(q.video_id, []);
  questionsByVideo.get(q.video_id).push(q);
}
for (const qs of questionsByVideo.values()) qs.sort((a, b) => a.start - b.start);

const episodesById = new Map((bank.episodes || []).map(e => [e.id, e]));
const bracketByVideo = new Map();
const bracketByMatch = new Map();
for (const [comp, rec] of Object.entries(bank.brackets || {})) {
  for (const stage of rec.stages || []) {
    for (const m of stage.matches || []) {
      const info = { ...m, competition: comp, stage: stage.name };
      if (m.video) bracketByVideo.set(m.video, info);
      if (m.match_id) bracketByMatch.set(m.match_id, info);
    }
  }
}

const availableEpisodes = [...questionsByVideo.keys()]
  .map(id => episodesById.get(id))
  .filter(Boolean)
  .sort((a, b) =>
    (b.air_date || "").localeCompare(a.air_date || "")
    || (b.competition || "").localeCompare(a.competition || "", "en", { numeric: true })
    || (b.episode || 0) - (a.episode || 0)
  );

const competitions = [...new Set(availableEpisodes.map(e => e.competition).filter(Boolean))]
  .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));

const compSel = get("match-comp");
const matchSel = get("match-select");
let currentVideo = null;
let chartMode = "score"; // "score" | "margin"
let revealAnswers = false;
let currentModel = null;

function fillMatchSelect(comp, preferredVideo) {
  const list = availableEpisodes
    .filter(e => !comp || e.competition === comp)
    .sort((a, b) => (b.episode || 0) - (a.episode || 0) || (b.air_date || "").localeCompare(a.air_date || ""));
  matchSel.replaceChildren();
  for (const e of list) {
    const b = bracketByVideo.get(e.id) || bracketByMatch.get(e.match_id);
    const score = b?.scores ? ` (${b.scores[0]}–${b.scores[1]})` : "";
    const epNum = e.episode != null ? `E${e.episode} · ` : "";
    const label = `${epNum}${(e.teams || []).join(" v ") || e.title}${score}`;
    matchSel.add(new Option(label, e.id));
  }
  if (preferredVideo && list.some(e => e.id === preferredVideo)) matchSel.value = preferredVideo;
  else if (list.length) matchSel.value = list[0].id;
}

function buildMatchModel(vid) {
  const ep = episodesById.get(vid);
  const qs = questionsByVideo.get(vid) || [];
  if (!ep || !qs.length) return null;
  const bracket = bracketByVideo.get(vid) || bracketByMatch.get(ep.match_id) || null;
  const teams = (bracket?.teams?.length === 2 ? bracket.teams : ep.teams?.length === 2 ? ep.teams : ["Team 1", "Team 2"]);
  const teamIdx = new Map(teams.map((t, i) => [t, i]));

  // Align official scores if bracket team order differs from ep.teams (rare).
  let official = null;
  if (bracket?.scores?.length === 2 && bracket.scores[0] != null && bracket.scores[1] != null) {
    official = [...bracket.scores];
  }

  const duration = Math.max(ep.duration || 0, qs[qs.length - 1]?.end || 0, 1500);
  const maxMin = Math.ceil(duration / 60);

  // Per-team stats, category tallies, player box score, and chronological scoring timeline.
  const scores = [0, 0];
  let unattributedPts = 0;
  const teamStat = [0, 1].map(() => ({
    starters: 0, wrong: 0, penalties: 0, rebounds: 0,
    bonusesCorrect: 0, bonusesTotal: 0, points: 0,
    maxRun: 0, currentRun: 0, maxLead: 0,
  }));
  let lastScorer = -1;
  let lastLeader = -1;
  let leadChanges = 0;

  const categories = new Map(); // cat -> [pts0, pts1, count]
  const playerMap = new Map(); // id -> stats
  const unnamedStarters = [0, 1].map(() => ({ starters: 0, wrong: 0, penalties: 0 }));

  const squadPlayers = [0, 1].map(i =>
    roster.filter(p => p.competition === ep.competition && p.team === teams[i] && (p.episodes || []).includes(vid))
      .sort((a, b) => (a.seat || 9) - (b.seat || 9) || a.name.localeCompare(b.name))
  );
  // Fallback: if roster.episodes didn't list vid, show full season squad.
  for (const i of [0, 1]) {
    if (!squadPlayers[i].length) {
      squadPlayers[i] = roster.filter(p => p.competition === ep.competition && p.team === teams[i])
        .sort((a, b) => (a.seat || 9) - (b.seat || 9) || a.name.localeCompare(b.name));
    }
    for (const p of squadPlayers[i]) {
      playerMap.set(p.id, { player: p, team: i, starters: 0, wrong: 0, penalties: 0 });
    }
  }

  // Timeline points for the chart: start at t=0, score [0,0].
  const points = [{
    t: 0, min: 0, s: [0, 0], delta: 0, team: -1, kind: "start",
    label: "Kick-off", detail: `${teams[0]} v ${teams[1]}`, qIdx: -1,
  }];
  const log = [];

  qs.forEach((q, qIdx) => {
    const cat = q.category || "Other";
    if (!categories.has(cat)) categories.set(cat, { cat, pts: [0, 0], count: 0 });
    categories.get(cat).count++;

    const atts = Array.isArray(q.attempts) ? q.attempts : [];
    const qEvents = [];
    const hadWrongFirst = q.kind === "starter" && atts.length >= 2 && atts[0].outcome === "incorrect";

    atts.forEach((a, ai) => {
      const ti = a.team && teamIdx.has(a.team) ? teamIdx.get(a.team) : -1;
      let delta = 0;
      if (q.kind === "starter") {
        if (a.outcome === "correct") delta = 10;
        else if (a.outcome === "incorrect" && a.penalty) delta = -5;
      } else if (q.kind === "bonus" && a.outcome === "correct") {
        delta = 5;
      }

      if (ti >= 0) {
        if (q.kind === "starter") {
          if (a.outcome === "correct") {
            teamStat[ti].starters++;
            if (hadWrongFirst && ai > 0) teamStat[ti].rebounds++;
          } else if (a.outcome === "incorrect") {
            teamStat[ti].wrong++;
            if (a.penalty) teamStat[ti].penalties++;
          }
          if (a.player_id && playerMap.has(a.player_id)) {
            const ps = playerMap.get(a.player_id);
            if (a.outcome === "correct") ps.starters++;
            else if (a.outcome === "incorrect") { ps.wrong++; if (a.penalty) ps.penalties++; }
          } else if (a.outcome === "correct" || a.outcome === "incorrect") {
            if (a.outcome === "correct") unnamedStarters[ti].starters++;
            else { unnamedStarters[ti].wrong++; if (a.penalty) unnamedStarters[ti].penalties++; }
          }
        } else if (q.kind === "bonus" && ["correct", "incorrect", "pass"].includes(a.outcome)) {
          teamStat[ti].bonusesTotal++;
          if (a.outcome === "correct") teamStat[ti].bonusesCorrect++;
        }
      }

      if (delta !== 0) {
        if (ti >= 0) {
          scores[ti] += delta;
          teamStat[ti].points += delta;
          categories.get(cat).pts[ti] += delta;
          if (delta > 0) {
            if (lastScorer === ti) teamStat[ti].currentRun += delta;
            else { teamStat[ti].currentRun = delta; lastScorer = ti; }
            teamStat[ti].maxRun = Math.max(teamStat[ti].maxRun, teamStat[ti].currentRun);
          }
          const diff = scores[0] - scores[1];
          if (diff > 0) teamStat[0].maxLead = Math.max(teamStat[0].maxLead, diff);
          if (diff < 0) teamStat[1].maxLead = Math.max(teamStat[1].maxLead, -diff);
          const leader = diff > 0 ? 0 : diff < 0 ? 1 : -1;
          if (leader >= 0 && lastLeader >= 0 && leader !== lastLeader) leadChanges++;
          if (leader >= 0) lastLeader = leader;

          // Slightly offset first-attempt penalty before rebound so both appear cleanly.
          const evSec = ai === 0 && atts.length > 1 ? Math.max(q.start, q.end - 4) : (q.end || q.start);
          const who = [a.player, teams[ti]].filter(Boolean).join(" · ");
          points.push({
            t: evSec, min: evSec / 60, s: [scores[0], scores[1]],
            delta, team: ti, kind: q.kind, penalty: Boolean(a.penalty),
            label: `${who} (${delta > 0 ? "+" : ""}${delta})`,
            detail: `${q.kind === "starter" ? "Starter" : "Bonus"} · ${cat} · Ans: ${q.answer}`,
            qIdx,
          });
        } else {
          unattributedPts += delta;
        }
      }
      qEvents.push({ ...a, ti, delta });
    });

    log.push({
      qIdx, q, events: qEvents,
      scoreAfter: [scores[0], scores[1]],
      hasScoring: qEvents.some(e => e.delta !== 0),
    });
  });

  // Extend step line cleanly to match end.
  const endSec = Math.max(duration, points[points.length - 1].t + 10);
  points.push({
    t: endSec, min: endSec / 60, s: [scores[0], scores[1]],
    delta: 0, team: -1, kind: "end",
    label: "Full time (attributed)", detail: `${teams[0]} ${scores[0]} – ${scores[1]} ${teams[1]}`, qIdx: -1,
  });

  return {
    ep, bracket, teams, official, duration, maxMin, scores, unattributedPts,
    teamStat, leadChanges, categories: [...categories.values()].sort((a, b) => (b.pts[0] + b.pts[1]) - (a.pts[0] + a.pts[1]) || b.count - a.count),
    squadPlayers, playerMap, unnamedStarters, points, log, qs,
  };
}

function renderHero(m) {
  const { ep, bracket, teams, official, scores } = m;
  const bits = [
    ep.competition,
    bracket?.stage,
    ep.episode != null ? "Episode " + ep.episode : "",
    ep.air_date ? dayFmt.format(new Date(ep.air_date + "T12:00:00Z")) : "",
    ep.host ? "Hosted by " + ep.host : "",
  ].filter(Boolean);
  get("match-kicker").textContent = bits.join(" · ");

  const board = get("match-scoreboard");
  board.replaceChildren();
  const displayScores = official || scores;
  const winner = bracket?.winner != null ? bracket.winner : (displayScores[0] > displayScores[1] ? 0 : displayScores[1] > displayScores[0] ? 1 : -1);

  teams.forEach((team, i) => {
    const col = el("div", "", "sb-side" + (winner === i ? " winner" : ""));
    const top = el("div", "", "sb-team-row");
    const swatch = el("span", "", "sb-swatch");
    swatch.style.background = COLORS[i];
    const nameLink = link(team, "teams.html", { competition: ep.competition, team });
    nameLink.className = "sb-team";
    top.append(swatch, nameLink);
    const big = el("div", fmt(displayScores[i]), "sb-score");
    const sub = el("div", official
      ? `${fmt(scores[i])} pts in attributed text Qs`
      : "Reconstructed from text Qs", "sb-sub");
    col.append(top, big, sub);
    board.append(col);
    if (i === 0) board.append(el("div", "v", "sb-vs"));
  });

  const actions = get("match-actions");
  actions.replaceChildren();
  const playLink = link("Play this match →", "play.html", { video: ep.id });
  playLink.className = "btn primary";
  const qLink = link(`Browse ${m.qs.length} questions`, "index.html", { competition: ep.competition, video: ep.id });
  qLink.className = "btn";
  const yt = el("a", "Watch on YouTube ↗", "btn");
  yt.href = ytUrl(ep, 0); yt.target = "_blank"; yt.rel = "noopener noreferrer";
  const br = link("Competition bracket", "bracket.html", { competition: ep.competition });
  br.className = "btn";
  actions.append(playLink, qLink, yt, br);
  if (bracket?.score_source === "transcript") {
    actions.append(el("span", "Final score from host's closing gong announcement", "sb-note"));
  }
}

function renderChart(m) {
  const svg = get("score-chart");
  const tip = get("chart-tip");
  const legend = get("chart-legend");
  svg.replaceChildren();
  tip.hidden = true;

  const { teams, official, scores, unattributedPts, points, maxMin } = m;
  legend.replaceChildren();
  teams.forEach((t, i) => {
    const item = el("span", "", "legend-item");
    const dot = el("i", "", "legend-swatch"); dot.style.background = COLORS[i];
    item.append(dot, el("strong", t), ` (${scores[i]}${official ? ` · official ${official[i]}` : ""})`);
    legend.append(item);
  });
  const penItem = el("span", "", "legend-item muted");
  penItem.append(el("i", "", "legend-pen"), "−5 interrupt penalty");
  legend.append(penItem);

  const gapNote = official
    ? `Chart plots timestamped text-playable questions (${scores[0]}–${scores[1]}). Picture/music rounds and ${unattributedPts ? unattributedPts + " unattributed pts" : "unattributed buzzes"} account for the difference to the ${official[0]}–${official[1]} final score.`
    : `Chart plots attributed text-playable questions (${scores[0]}–${scores[1]}${unattributedPts ? `, plus ${unattributedPts} unattributed pts` : ""}).`;
  get("chart-note").textContent = gapNote;

  const W = 920, H = 340;
  const pad = { top: 22, right: 64, bottom: 38, left: 48 };
  const innerW = W - pad.left - pad.right;
  const innerH = H - pad.top - pad.bottom;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

  const totalMin = Math.max(maxMin, Math.ceil(points[points.length - 1].min));
  const xOf = min => pad.left + (min / totalMin) * innerW;

  // Vertical minute gridlines (every 5 minutes)
  for (let min = 0; min <= totalMin; min += 5) {
    const x = xOf(min);
    svg.append(svgEl("line", { x1: x, y1: pad.top, x2: x, y2: pad.top + innerH, class: "grid-v" }));
    const lbl = svgEl("text", { x, y: pad.top + innerH + 22, "text-anchor": "middle", class: "axis-lbl" });
    lbl.textContent = min + "'";
    svg.append(lbl);
  }

  let yOf;
  if (chartMode === "score") {
    const maxVal = Math.max(50, ...points.flatMap(p => p.s), ...(official || [0, 0]));
    const yMax = Math.ceil(maxVal / 50) * 50;
    const minVal = Math.min(0, ...points.flatMap(p => p.s));
    const yMin = Math.floor(minVal / 25) * 25;
    yOf = v => pad.top + innerH - ((v - yMin) / (yMax - yMin)) * innerH;

    for (let v = yMin; v <= yMax; v += 50) {
      const y = yOf(v);
      svg.append(svgEl("line", { x1: pad.left, y1: y, x2: pad.left + innerW, y2: y, class: v === 0 ? "grid-zero" : "grid-h" }));
      const lbl = svgEl("text", { x: pad.left - 8, y: y + 4, "text-anchor": "end", class: "axis-lbl" });
      lbl.textContent = String(v);
      svg.append(lbl);
    }

    // Draw step-lines for both teams.
    for (const ti of [0, 1]) {
      let d = "";
      for (let k = 0; k < points.length; k++) {
        const x = xOf(points[k].min), y = yOf(points[k].s[ti]);
        if (k === 0) d += `M${x.toFixed(1)} ${y.toFixed(1)}`;
        else d += ` H${x.toFixed(1)} V${y.toFixed(1)}`;
      }
      svg.append(svgEl("path", { d, fill: "none", stroke: COLORS[ti], "stroke-width": 3, "stroke-linejoin": "round" }));

      // Dashed official-score reference tick at right edge if official exists.
      if (official) {
        const oy = yOf(official[ti]);
        svg.append(svgEl("line", { x1: pad.left + innerW - 14, y1: oy, x2: pad.left + innerW + 4, y2: oy, stroke: COLORS[ti], "stroke-width": 2, "stroke-dasharray": "3 2" }));
        const lbl = svgEl("text", { x: pad.left + innerW + 8, y: oy + 4, fill: COLORS[ti], class: "end-lbl" });
        lbl.textContent = String(official[ti]);
        svg.append(lbl);
      } else {
        const ey = yOf(scores[ti]);
        const lbl = svgEl("text", { x: pad.left + innerW + 8, y: ey + 4, fill: COLORS[ti], class: "end-lbl" });
        lbl.textContent = String(scores[ti]);
        svg.append(lbl);
      }
    }

    // Event markers: circles for +10 starter wins, red rings for -5 penalties.
    for (const p of points) {
      if (p.team < 0) continue;
      const cx = xOf(p.min), cy = yOf(p.s[p.team]);
      if (p.kind === "starter" && p.delta > 0) {
        svg.append(svgEl("circle", { cx, cy, r: 4, fill: "#fff", stroke: COLORS[p.team], "stroke-width": 2.2 }));
      } else if (p.penalty) {
        svg.append(svgEl("circle", { cx, cy, r: 4.2, fill: "#c8281d", stroke: "#fff", "stroke-width": 1.4 }));
      }
    }
  } else {
    // Lead / Margin chart (Team 0 minus Team 1)
    const diffs = points.map(p => p.s[0] - p.s[1]);
    const bound = Math.max(50, Math.ceil(Math.max(...diffs.map(Math.abs)) / 25) * 25);
    yOf = v => pad.top + innerH / 2 - (v / bound) * (innerH / 2);
    const y0 = yOf(0);

    for (let v = -bound; v <= bound; v += bound >= 150 ? 50 : 25) {
      const y = yOf(v);
      svg.append(svgEl("line", { x1: pad.left, y1: y, x2: pad.left + innerW, y2: y, class: v === 0 ? "grid-zero" : "grid-h" }));
      const lbl = svgEl("text", { x: pad.left - 8, y: y + 4, "text-anchor": "end", class: "axis-lbl" });
      lbl.textContent = (v > 0 ? "+" : "") + v;
      svg.append(lbl);
    }

    // Split shaded area into Team 0 lead (above 0) and Team 1 lead (below 0) via clipPaths.
    const defs = svgEl("defs");
    const clipPos = svgEl("clipPath", { id: "clip-pos" });
    clipPos.append(svgEl("rect", { x: pad.left, y: pad.top, width: innerW, height: y0 - pad.top }));
    const clipNeg = svgEl("clipPath", { id: "clip-neg" });
    clipNeg.append(svgEl("rect", { x: pad.left, y: y0, width: innerW, height: pad.top + innerH - y0 }));
    defs.append(clipPos, clipNeg);
    svg.append(defs);

    let lineD = "";
    for (let k = 0; k < points.length; k++) {
      const x = xOf(points[k].min), y = yOf(points[k].s[0] - points[k].s[1]);
      if (k === 0) lineD += `M${x.toFixed(1)} ${y.toFixed(1)}`;
      else lineD += ` H${x.toFixed(1)} V${y.toFixed(1)}`;
    }
    const areaD = `${lineD} L${xOf(points[points.length - 1].min).toFixed(1)} ${y0.toFixed(1)} L${xOf(0).toFixed(1)} ${y0.toFixed(1)} Z`;
    svg.append(svgEl("path", { d: areaD, fill: COLORS[0], "fill-opacity": 0.22, "clip-path": "url(#clip-pos)" }));
    svg.append(svgEl("path", { d: areaD, fill: COLORS[1], "fill-opacity": 0.24, "clip-path": "url(#clip-neg)" }));
    svg.append(svgEl("path", { d: lineD, fill: "none", stroke: "#0a1247", "stroke-width": 2.4 }));

    const topLbl = svgEl("text", { x: pad.left + 8, y: pad.top + 14, fill: COLORS[0], class: "end-lbl" });
    topLbl.textContent = `▲ ${teams[0]} ahead`;
    const botLbl = svgEl("text", { x: pad.left + 8, y: pad.top + innerH - 6, fill: COLORS[1], class: "end-lbl" });
    botLbl.textContent = `▼ ${teams[1]} ahead`;
    svg.append(topLbl, botLbl);
  }

  // Interactive hover crosshair + invisible hit-rect
  const guide = svgEl("line", { x1: 0, y1: pad.top, x2: 0, y2: pad.top + innerH, class: "chart-guide", visibility: "hidden" });
  const focusDot = svgEl("circle", { cx: 0, cy: 0, r: 5.5, fill: "#0a1247", stroke: "#fff", "stroke-width": 2, visibility: "hidden" });
  svg.append(guide, focusDot);

  const hit = svgEl("rect", { x: pad.left, y: pad.top, width: innerW, height: innerH, fill: "transparent", style: "cursor:crosshair" });
  let nearest = null;

  function findNearest(ev) {
    const rect = svg.getBoundingClientRect();
    const sx = ((ev.clientX - rect.left) / rect.width) * W;
    const min = Math.max(0, Math.min(totalMin, ((sx - pad.left) / innerW) * totalMin));
    let best = points[0], bestDist = Infinity;
    for (const p of points) {
      const d = Math.abs(p.min - min);
      if (d < bestDist) { bestDist = d; best = p; }
    }
    return { best, rect };
  }

  hit.addEventListener("pointermove", ev => {
    const { best, rect } = findNearest(ev);
    nearest = best;
    const cx = xOf(best.min);
    const cy = chartMode === "score"
      ? yOf(best.team >= 0 ? best.s[best.team] : Math.max(best.s[0], best.s[1]))
      : yOf(best.s[0] - best.s[1]);
    guide.setAttribute("x1", cx); guide.setAttribute("x2", cx); guide.setAttribute("visibility", "visible");
    focusDot.setAttribute("cx", cx); focusDot.setAttribute("cy", cy); focusDot.setAttribute("visibility", "visible");

    tip.replaceChildren(
      el("div", `${fmtTime(best.t)} · ${teams[0]} ${best.s[0]} – ${best.s[1]} ${teams[1]}`, "tip-head"),
      el("div", best.label, "tip-main"),
      el("div", best.detail, "tip-sub"),
    );
    tip.hidden = false;
    const wrapRect = get("chart-wrap").getBoundingClientRect();
    const px = ev.clientX - wrapRect.left;
    const py = ev.clientY - wrapRect.top;
    const tw = tip.offsetWidth || 240;
    tip.style.left = Math.max(8, Math.min(wrapRect.width - tw - 8, px + 14 > wrapRect.width - tw ? px - tw - 14 : px + 14)) + "px";
    tip.style.top = Math.max(8, py - 18) + "px";
  });
  hit.addEventListener("pointerleave", () => {
    guide.setAttribute("visibility", "hidden");
    focusDot.setAttribute("visibility", "hidden");
    tip.hidden = true;
    nearest = null;
  });
  hit.addEventListener("click", () => {
    if (!nearest || nearest.qIdx < 0) return;
    const row = document.getElementById("log-q-" + nearest.qIdx);
    if (row) {
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      row.classList.remove("flash"); void row.offsetWidth; row.classList.add("flash");
    }
  });
  svg.append(hit);
}

function renderH2H(m) {
  const box = get("h2h-bars");
  box.replaceChildren();
  const [a, b] = m.teamStat;
  const pct = (c, t) => t ? Math.round(100 * c / t) + "%" : "–";
  const rows = [
    ["Starters won", a.starters, b.starters, String(a.starters), String(b.starters)],
    ["Bonus conversion", a.bonusesTotal ? a.bonusesCorrect / a.bonusesTotal : 0, b.bonusesTotal ? b.bonusesCorrect / b.bonusesTotal : 0,
      `${a.bonusesCorrect}/${a.bonusesTotal} (${pct(a.bonusesCorrect, a.bonusesTotal)})`,
      `${b.bonusesCorrect}/${b.bonusesTotal} (${pct(b.bonusesCorrect, b.bonusesTotal)})`],
    ["Rebounds won", a.rebounds, b.rebounds, String(a.rebounds), String(b.rebounds)],
    ["Wrong starter buzzes", a.wrong, b.wrong, String(a.wrong), String(b.wrong)],
    ["−5 interrupt penalties", a.penalties, b.penalties, String(a.penalties), String(b.penalties)],
    ["Best unanswered run", a.maxRun, b.maxRun, `+${a.maxRun}`, `+${b.maxRun}`],
    ["Biggest lead", a.maxLead, b.maxLead, `+${a.maxLead}`, `+${b.maxLead}`],
  ];
  for (const [label, va, vb, la, lb] of rows) {
    const tot = Math.max(0.001, va + vb);
    const wrap = el("div", "", "h2h-row");
    const head = el("div", "", "h2h-head");
    head.append(el("strong", la, "h2h-v0"), el("span", label, "h2h-lbl"), el("strong", lb, "h2h-v1"));
    const track = el("div", "", "h2h-track");
    const f0 = el("i"); f0.style.width = (va + vb ? (100 * va / tot) : 50) + "%"; f0.style.background = COLORS[0];
    const f1 = el("i"); f1.style.width = (va + vb ? (100 * vb / tot) : 50) + "%"; f1.style.background = COLORS[1];
    track.append(f0, f1);
    wrap.append(head, track);
    box.append(wrap);
  }
  box.append(el("p", `Lead changes: ${m.leadChanges}`, "h2h-foot"));
}

function renderCategories(m) {
  const box = get("cat-bars");
  box.replaceChildren();
  const maxPts = Math.max(10, ...m.categories.flatMap(c => c.pts.map(Math.abs)));
  for (const c of m.categories) {
    if (c.pts[0] === 0 && c.pts[1] === 0) continue;
    const row = el("div", "", "cat-row");
    const name = el("div", `${c.cat} (${c.count})`, "cat-name");
    const bars = el("div", "", "cat-pair");
    [0, 1].forEach(i => {
      const line = el("div", "", "cat-bar-line");
      const b = el("i");
      b.style.width = (Math.max(0, c.pts[i]) / maxPts * 100) + "%";
      b.style.background = COLORS[i];
      line.append(b, el("span", (c.pts[i] > 0 ? "+" : "") + c.pts[i]));
      bars.append(line);
    });
    row.append(name, bars);
    box.append(row);
  }
  if (!box.children.length) box.append(el("p", "No attributed subject points recorded.", "muted"));
}

function renderSquads(m) {
  const wrap = get("match-squads");
  wrap.replaceChildren();
  [0, 1].forEach(ti => {
    const card = el("div", "", "squad-card");
    const head = el("div", "", "squad-head");
    const dot = el("span", "", "sb-swatch"); dot.style.background = COLORS[ti];
    head.append(dot, link(m.teams[ti], "teams.html", { competition: m.ep.competition, team: m.teams[ti] }));
    card.append(head);

    const table = el("table", "", "box-table");
    const trH = el("tr");
    for (const [lbl, cls] of [["Player", ""], ["Starters", "num"], ["Wrong", "num"], ["−5", "num"], ["Net", "num"]]) {
      const th = el("th", lbl, cls); th.scope = "col"; trH.append(th);
    }
    table.createTHead().append(trH);
    const body = table.createTBody();

    for (const p of m.squadPlayers[ti]) {
      const st = m.playerMap.get(p.id) || { starters: 0, wrong: 0, penalties: 0 };
      const net = st.starters * 10 - st.penalties * 5;
      const tr = el("tr");
      const cell = el("th"); cell.scope = "row";
      const pWrap = el("div", "", "box-player");
      if (p.image) { const img = document.createElement("img"); img.src = p.image; img.alt = ""; img.loading = "lazy"; pWrap.append(img); }
      const info = el("div");
      info.append(link(p.name, "player.html", { competition: p.competition, team: p.team, name: p.name }));
      if (p.captain || p.subject) info.append(el("small", [p.captain ? "Captain" : "", p.subject].filter(Boolean).join(" · ")));
      pWrap.append(info);
      cell.append(pWrap);
      tr.append(
        cell,
        el("td", String(st.starters), "num"),
        el("td", String(st.wrong), "num"),
        el("td", st.penalties ? String(st.penalties) : "–", "num"),
        el("td", (net > 0 ? "+" : "") + net, "num strong"),
      );
      body.append(tr);
    }
    const un = m.unnamedStarters[ti];
    if (un.starters || un.wrong) {
      const net = un.starters * 10 - un.penalties * 5;
      const tr = el("tr", "", "unnamed-row");
      const th = el("th", "Unnamed team buzzes"); th.scope = "row";
      tr.append(th, el("td", String(un.starters), "num"), el("td", String(un.wrong), "num"),
        el("td", un.penalties ? String(un.penalties) : "–", "num"), el("td", (net > 0 ? "+" : "") + net, "num"));
      body.append(tr);
    }
    card.append(table);
    wrap.append(card);
  });
}

function renderLog(m) {
  const filter = get("log-filter").value;
  const rows = m.log.filter(r =>
    filter === "all" ? true : filter === "scoring" ? r.hasScoring : r.q.kind === "starter"
  );
  get("log-count").textContent = `Showing ${rows.length} of ${m.log.length} questions.`;
  const body = get("match-log-body");
  body.replaceChildren();

  for (const r of rows) {
    const tr = el("tr"); tr.id = "log-q-" + r.qIdx;
    const tCell = el("td");
    const yt = el("a", fmtTime(r.q.start)); yt.href = ytUrl(m.ep, r.q.start); yt.target = "_blank"; yt.rel = "noopener noreferrer";
    tCell.append(yt);

    const kindCell = el("td", r.q.kind === "starter" ? "Starter" : "Bonus");
    const catCell = el("td", r.q.category || "");

    const attrCell = el("td");
    const ptsParts = [];
    for (const ev of r.events) {
      const line = el("div", "", "log-att");
      const who = ev.player || ev.team || "Unattributed";
      const plate = el("span", who, "plate sm" + (ev.outcome === "correct" ? " lit" : ""));
      if (ev.ti >= 0) plate.style.borderBottomColor = COLORS[ev.ti];
      line.append(plate);
      if (ev.player && ev.team) line.append(" ", el("small", ev.team, "muted"));
      line.append(" ", el("span", ev.outcome === "correct" ? "✓" : ev.outcome === "incorrect" ? (ev.penalty ? "✗ −5" : "✗") : ev.outcome, "verdict " + ev.outcome));
      attrCell.append(line);
      if (ev.delta !== 0) ptsParts.push((ev.delta > 0 ? "+" : "") + ev.delta);
    }
    if (!r.events.length) attrCell.append(el("span", "No attempt", "muted"));

    const ptsCell = el("td", ptsParts.join(", ") || "0", "num" + (ptsParts.length ? " strong" : " muted"));
    const scoreCell = el("td", `${r.scoreAfter[0]}–${r.scoreAfter[1]}`, "num");

    const qCell = el("td", "", "log-q");
    const qText = el("div", r.q.question);
    qCell.append(qText);
    if (revealAnswers) {
      qCell.append(el("div", "Answer: " + r.q.answer, "log-ans"));
    } else {
      const det = el("details", "", "log-det");
      det.append(el("summary", "Reveal answer"), el("div", r.q.answer, "log-ans"));
      qCell.append(det);
    }

    tr.append(tCell, kindCell, catCell, attrCell, ptsCell, scoreCell, qCell);
    body.append(tr);
  }
}

function renderMatch(vid, pushUrl = true) {
  currentVideo = vid;
  const m = buildMatchModel(vid);
  currentModel = m;
  get("missing").hidden = Boolean(m);
  get("match-content").hidden = !m;
  if (!m) { document.title = "Match stats · University Challenge"; return; }

  document.title = `${m.teams.join(" v ")} (${m.ep.competition}) · University Challenge`;
  get("match-scope").textContent = `${m.ep.competition} · ${m.teams.join(" v ")}`;
  if (pushUrl) {
    const u = new URL(location.href);
    u.search = "?" + new URLSearchParams({ video: vid });
    if (u.href !== location.href) history.replaceState(null, "", u);
  }
  renderHero(m);
  renderChart(m);
  renderH2H(m);
  renderCategories(m);
  renderSquads(m);
  renderLog(m);
}

// Init dropdowns & URL routing
for (const c of competitions) compSel.add(new Option(c, c));
const params = new URLSearchParams(location.search);
const requested = params.get("video");
const startEp = (requested && episodesById.get(requested) && questionsByVideo.has(requested))
  ? episodesById.get(requested)
  : availableEpisodes[0];

if (startEp) {
  compSel.value = startEp.competition;
  fillMatchSelect(startEp.competition, startEp.id);
  renderMatch(startEp.id, false);
} else {
  get("missing").hidden = false;
}

compSel.addEventListener("change", () => {
  fillMatchSelect(compSel.value, null);
  if (matchSel.value) renderMatch(matchSel.value);
});
matchSel.addEventListener("change", () => renderMatch(matchSel.value));

get("mode-score").addEventListener("click", () => {
  chartMode = "score";
  get("mode-score").setAttribute("aria-pressed", "true");
  get("mode-margin").setAttribute("aria-pressed", "false");
  if (currentModel) renderChart(currentModel);
});
get("mode-margin").addEventListener("click", () => {
  chartMode = "margin";
  get("mode-score").setAttribute("aria-pressed", "false");
  get("mode-margin").setAttribute("aria-pressed", "true");
  if (currentModel) renderChart(currentModel);
});
get("log-filter").addEventListener("change", () => { if (currentModel) renderLog(currentModel); });
get("toggle-answers").addEventListener("click", () => {
  revealAnswers = !revealAnswers;
  get("toggle-answers").setAttribute("aria-pressed", String(revealAnswers));
  get("toggle-answers").textContent = revealAnswers ? "Hide answers" : "Reveal all answers";
  if (currentModel) renderLog(currentModel);
});
