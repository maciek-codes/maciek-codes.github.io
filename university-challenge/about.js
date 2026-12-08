"use strict";
(function () {
  const bank = globalThis.questionBank;
  if (!bank) return;
  const fmt = n => new Intl.NumberFormat("en-GB").format(n);
  const broadcasts = new Set(bank.episodes.map(e => e.match_id)).size;
  const comps = [...new Set(bank.episodes.map(e => e.competition).filter(Boolean))];
  const dates = bank.episodes.map(e => e.air_date).filter(Boolean).sort();
  const year = d => d.slice(0, 4);
  const qCount = bank.question_count ?? (Array.isArray(bank.questions) ? bank.questions.length : 0);
  document.getElementById("about-counts").textContent =
    "It currently holds " + fmt(qCount) + " questions from " + fmt(broadcasts) + " broadcasts across " +
    comps.length + " competitions, aired between " + year(dates[0]) + " and " + year(dates[dates.length - 1]) + ".";
  document.getElementById("about-uploads").textContent = fmt(bank.episodes.length);
})();
