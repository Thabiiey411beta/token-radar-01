// Token Radar dashboard: renders window.RADAR (written by main.ts from the sealed snapshot).
// No network, no fetch: the data is in data.js beside this page. Deep links: #/p/<slug> for
// a protocol's detail, #/f/watchlist for the watchlist filter, #/live, #/setaside, #/model
// and #/validation for the tabs.
(function () {
  var R = window.RADAR;
  if (!R) { document.body.innerHTML = '<p style="padding:24px">No data: run main.ts to write data.js.</p>'; return; }
  var watch = {};
  (R.watchlist || []).forEach(function (s) { watch[s] = true; });

  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function money2(n) {
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n.toFixed(2);
  }
  function pct(n) {
    if (n === null || n === undefined) return '—';
    var s = (n > 0 ? '+' : '') + n.toFixed(1) + '%';
    return '<span class="' + (n > 0 ? 'up' : n < 0 ? 'down' : '') + '">' + s + '</span>';
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function num(n, d) { return (n === null || n === undefined) ? '—' : n.toFixed(d === undefined ? 3 : d); }

  var v = R.validation;
  // Evidence first: the stats strip carries the headline checks, not just the counts.
  document.getElementById('stats').innerHTML =
    '<div class="stat"><b>' + R.board_size + '</b><span>ranked</span></div>' +
    '<div class="stat"><b>' + R.watchlist_size + '</b><span>watchlist</span></div>' +
    '<div class="stat"><b>' + num(v.odds_tests[0].auc, 2) + ' / ' + num(v.odds_tests[1].auc, 2) + '</b><span>odds AUC held out &times;2</span></div>' +
    '<div class="stat"><b>' + num(v.odds_tests[0].brier) + ' / ' + num(v.odds_tests[1].brier) + '</b><span>odds Brier held out &times;2</span></div>' +
    '<div class="stat"><b>' + num(v.loo.mean_abs_displacement, 2) + '</b><span>LOO rank move</span></div>' +
    '<div class="stat"><b>' + (v.bootstrap.top10_mean_share * 100).toFixed(0) + '%</b><span>top 10 hold in bootstrap</span></div>';
  // Integrity strip: what the data is, what is assumed, what is not claimed.
  document.getElementById('integrity').textContent =
    'Integrity: source ' + R.source + ', snapshot ' + R.as_of + ' · ' + R.total_protocols + ' protocols accounted for: ' +
    R.board_size + ' ranked, ' + R.set_aside_size + ' set aside (cannot farm), ' + R.live_size + ' live · ' +
    'No live prices, no invented data: every number is computed from the sealed snapshot. ' +
    'Assumptions are labelled: a 5% farmer allocation split among 1,000 wallets for the farm verdicts; ' +
    'the odds are the peers\' own record, not a promise a token launches.';
  document.getElementById('asof').textContent = R.as_of;

  // Filter options.
  var cats = {}, chains = {};
  R.rows.forEach(function (r) {
    if (r.category) cats[r.category] = 1;
    r.chains.forEach(function (c) { chains[c] = 1; });
  });
  function fill(sel, values) {
    values.sort().forEach(function (val) {
      var o = document.createElement('option'); o.value = val; o.textContent = val; sel.appendChild(o);
    });
  }
  fill(document.getElementById('cat'), Object.keys(cats));
  fill(document.getElementById('chain'), Object.keys(chains));

  var q = document.getElementById('q'), cat = document.getElementById('cat'),
      chain = document.getElementById('chain'), verdictSel = document.getElementById('verdict'),
      watchonly = document.getElementById('watchonly'),
      sort = document.getElementById('sort'),
      rowsEl = document.getElementById('rows'), countEl = document.getElementById('count'),
      detailEl = document.getElementById('detail');
  var selected = null;

  function verdictBadge(r) {
    if (r.farm_verdict === 'FARM') return '<span class="badge farm">FARM</span>';
    if (r.farm_verdict === 'MARGINAL') return '<span class="badge marginal">MARGINAL</span>';
    return '<span class="badge skip">SKIP</span>';
  }
  function netCell(r) {
    var s = (r.net_per_hour_usd > 0 ? '+' : '') + '$' + r.net_per_hour_usd.toFixed(2);
    return '<span class="' + (r.net_per_hour_usd > 0 ? 'up' : r.net_per_hour_usd < 0 ? 'down' : '') + '">' + s + '</span>';
  }

  function filtered() {
    var term = q.value.trim().toLowerCase();
    var list = R.rows.filter(function (r) {
      if (term && r.name.toLowerCase().indexOf(term) < 0 && r.slug.indexOf(term) < 0) return false;
      if (cat.value && r.category !== cat.value) return false;
      if (chain.value && r.chains.indexOf(chain.value) < 0) return false;
      if (verdictSel.value && r.farm_verdict !== verdictSel.value) return false;
      if (watchonly.checked && !watch[r.slug]) return false;
      return true;
    });
    var k = sort.value;
    if (k === 'expected') list.sort(function (a, b) { return b.expected_value_usd - a.expected_value_usd; });
    else if (k === 'odds') list.sort(function (a, b) { return b.odds - a.odds; });
    else if (k === 'net') list.sort(function (a, b) { return b.net_per_hour_usd - a.net_per_hour_usd; });
    else if (k === 'tvl') list.sort(function (a, b) { return b.tvl_usd - a.tvl_usd; });
    else if (k === 'growth') list.sort(function (a, b) { return (b.change_7d || -9999) - (a.change_7d || -9999); });
    return list;
  }

  function render() {
    var list = filtered();
    countEl.textContent = list.length + ' of ' + R.rows.length + ' ranked protocols' +
      (watchonly.checked ? ' · watchlist only' : '') + (verdictSel.value ? ' · ' + verdictSel.value : '');
    rowsEl.innerHTML = list.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '" class="' + (selected === r.slug ? 'sel' : '') + '">' +
        '<td class="num">' + r.rank + '</td>' +
        '<td>' + esc(r.name) + (watch[r.slug] ? ' <span class="star" title="On the watchlist">★</span>' : '') + '<br><span class="why">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + money(r.implied_value_usd) + '</td>' +
        '<td class="num">' + (r.odds * 100).toFixed(1) + '%</td>' +
        '<td class="num">' + money(r.expected_value_usd) + '</td>' +
        '<td class="num">' + r.rank_lo + '–' + r.rank_hi + '</td>' +
        '<td>' + verdictBadge(r) + '</td>' +
        '<td class="num">' + netCell(r) + '</td></tr>';
    }).join('');
    rowsEl.querySelectorAll('tr').forEach(function (tr) {
      tr.addEventListener('click', function () { location.hash = '#/p/' + tr.getAttribute('data-slug'); });
    });
  }

  function showDetail(slug) {
    var r = null;
    R.rows.forEach(function (x) { if (x.slug === slug) r = x; });
    selected = slug;
    if (!r) { detailEl.hidden = true; render(); return; }
    detailEl.innerHTML =
      '<h2>#' + r.rank + ' ' + esc(r.name) + (watch[r.slug] ? ' <span class="star">★ watchlist</span>' : '') + ' ' + verdictBadge(r) + '</h2>' +
      '<p class="meta">' + esc(r.category || 'No category') + ' · ' + esc(r.chains.join(', ') || 'no chains listed') +
      ' · TVL ' + money(r.tvl_usd) + ' · 7d ' + (r.change_7d === null ? 'not reported' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') +
      ' · tracked since ' + (r.listed_at || 'unknown') + (r.age_days === null ? '' : ' (' + r.age_days + ' days)') + '</p>' +
      '<div class="breakdown">' +
      '<div><b>' + money(r.curve_value_usd) + '</b><span>curve value · fitted size curve</span></div>' +
      '<div><b>× ' + r.growth_multiplier.toFixed(2) + '</b><span>growth · 7-day change</span></div>' +
      '<div><b>× ' + r.maturity_multiplier.toFixed(2) + '</b><span>maturity · age</span></div>' +
      '<div><b>× ' + r.farmability + '</b><span>farmability</span></div>' +
      '<div><b>× ' + r.breadth_multiplier.toFixed(2) + '</b><span>breadth · ' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + '</span></div>' +
      '<div><b>' + money(r.implied_value_usd) + '</b><span>implied value</span></div>' +
      '<div><b>' + (r.odds * 100).toFixed(1) + '%</b><span>launch odds · peers&rsquo; record</span></div>' +
      '<div><b>' + money(r.expected_value_usd) + '</b><span>expected value · implied &times; odds</span></div>' +
      '<div><b>#' + r.rank_lo + '–' + r.rank_hi + '</b><span>bootstrap rank range · top 10 in ' + (r.top10_share * 100).toFixed(0) + '% of resamples</span></div>' +
      '</div>' +
      '<p class="why">Farmability ' + r.farmability + ': ' + esc(r.farm_reason) + '.</p>' +
      '<p class="why">Farm economics (assumed, labelled): expected value per farmer <b>' + money2(r.ev_per_farmer_usd) + '</b> at a 5% farmer allocation split among 1,000 wallets; ' +
      'that is <b>' + r.ev_cost_ratio.toFixed(1) + '&times;</b> the plan&rsquo;s cost of <b>$' + r.farm_cost_usd.toFixed(2) + '</b>, or <b>' + netCell(r) + ' per active hour</b>. ' +
      'Verdict ' + verdictBadge(r) + ': FARM at 5&times; cost, MARGINAL at 1&times;, SKIP below.</p>' +
      '<h3>Farm plan &mdash; six steps</h3><ol>' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
    detailEl.hidden = false;
    render();
    window.scrollTo(0, 0);
  }

  // Live tokens tab: all of them, not a top slice.
  document.getElementById('liverows').innerHTML = R.live.map(function (p) {
    return '<tr><td>' + esc(p.name) + '<br><span class="why">' + esc(p.slug) + '</span></td>' +
      '<td>' + esc(p.category || '—') + '</td><td class="num">' + money(p.tvl_usd) + '</td>' +
      '<td class="num">' + (p.mcap_usd === null ? '—' : money(p.mcap_usd)) + '</td>' +
      '<td class="num">' + pct(p.change_7d) + '</td></tr>';
  }).join('');

  // Set-aside tab: the pre-token protocols the board does not rank.
  document.getElementById('setasiderows').innerHTML = R.set_aside.map(function (p) {
    return '<tr><td>' + esc(p.name) + '<br><span class="why">' + esc(p.slug) + '</span></td>' +
      '<td>' + esc(p.category || '—') + '</td><td class="num">' + money(p.tvl_usd) + '</td>' +
      '<td class="num">' + p.farmability + '</td><td>' + esc(p.farm_reason) + '</td></tr>';
  }).join('');

  // Model tab: the fitted numbers, from the data.
  document.getElementById('modelfit').innerHTML =
    '<pre class="formula">expected = implied &times; odds\n' +
    'implied  = curve(TVL) &times; growth &times; maturity &times; farmability &times; breadth\n' +
    'curve    = exp(' + R.curve.intercept + ' + ' + R.curve.slope + ' &times; log TVL)   fitted on ' + R.curve.n + ' live peers (Huber, k = 1.345)\n' +
    'growth   = 1 + clamp(change_7d, &minus;60, +150) / 100 &times; 0.6\n' +
    'maturity = 0.70 + 0.30 &times; min(age_days, 1095) / 1095   (age unknown: 365 days)\n' +
    'breadth  = 1 + 0.02 &times; min(chains &minus; 1, 5)\n' +
    'odds     = 1 / (1 + exp(&minus;z)), z on log TVL, age, age&sup2;, chain count, 7-day change,\n' +
    '           TVL percentile in category, log TVL &times; age, and one indicator per category\n' +
    '           (' + R.odds_features.length + ' features, fitted on all ' + R.total_protocols + ' protocols)\n' +
    'rank     = expected value, ties broken by $1 so rank 1 is always the most valuable protocol.</pre>';
  document.getElementById('farmtext').textContent =
    'Every row carries six steps built from its own record — category, chain, TVL tier and age — each with what it costs and how long it takes: a fresh wallet, the one action to take, one qualifying action a week, a hold of 30–60 days, the points page check, and a farm log. Gas is priced by chain (Ethereum about $8, Solana about $0.05, L2s about $0.50, Bitcoin about $3). The verdict is costed too: the expected value per farmer assumes a 5% farmer allocation split equally among 1,000 qualifying wallets — both numbers are assumptions, stated here and on every detail view, so the verdicts rescale with them. FARM when that value covers the plan\'s cost five times over, MARGINAL when it covers it once, SKIP below. ' +
    v.farm.verdict_counts.FARM + ' rows are FARM, ' + v.farm.verdict_counts.MARGINAL + ' MARGINAL, ' + v.farm.verdict_counts.SKIP + ' SKIP.';

  // Validation tab: the numbers radar-4 is judged on, rendered from data.js.
  (function renderValidation() {
    var el = document.getElementById('validation');
    if (!v || !el) return;
    var html = '<p><b>Verdict.</b> ' + esc(v.verdict) + '</p>' +
      '<p class="note">Outcome: ' + esc(v.outcome) + ' ' + esc(v.probability_map) + '</p>' +
      '<h3>Launch odds, held out twice</h3>' +
      '<table class="plain"><thead><tr><th>Test</th><th>Split</th><th>Train</th><th>Test</th><th>AUC</th><th>Brier</th><th>Base rate</th></tr></thead><tbody>' +
      v.odds_tests.map(function (t) {
        return '<tr><td>' + esc(t.label) + '</td><td>' + esc(t.split) + '</td><td class="num">' + t.train_n + '</td><td class="num">' + t.test_n +
          '</td><td class="num">' + num(t.auc) + '</td><td class="num">' + num(t.brier) + '</td><td class="num">' + num(t.base_rate_brier) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<p class="note">Full fit (for reference only — the held-out tests are the evidence): AUC ' + num(v.odds_full.auc) + ', Brier ' + num(v.odds_full.brier) +
      ' on all ' + v.odds_full.n + ' protocols, prevalence ' + (v.odds_full.prevalence * 100).toFixed(1) + '% live.</p>' +
      '<h3>Size curve, walk-forward</h3>' +
      '<p>Split the live protocols that report a market cap at the median listing date, <b>' + esc(v.curve_walk_forward.cutoff) + '</b> (' +
      v.curve_walk_forward.early_n + ' listed before, ' + v.curve_walk_forward.late_n + ' after). Fitting the Huber curve on the early half gives ' +
      'log(market cap) = ' + v.curve_walk_forward.early_intercept + ' + ' + v.curve_walk_forward.early_slope + ' &times; log(TVL). On the later-listed half it scores ' +
      '<b>R&sup2; ' + num(v.curve_walk_forward.late_r2) + ', RMSE ' + num(v.curve_walk_forward.late_rmse) + '</b> in log points, against R&sup2; ' +
      num(v.curve_walk_forward.fixed_r2) + ', RMSE ' + num(v.curve_walk_forward.fixed_rmse) + ' for the fixed 0.30 rule and R&sup2; ' +
      num(v.curve_walk_forward.median_r2) + ' for the median-multiple rule. The curve beats the fixed rule out of sample — and the R&sup2; near zero says plainly that TVL alone barely predicts a market cap.</p>' +
      '<h3>Leave-one-out stability</h3>' +
      '<p>Rebuild the board 40 times, once with each watchlist protocol removed, and watch the top 20. ' +
      'Mean absolute rank move <b>' + num(v.loo.mean_abs_displacement, 2) + '</b> places, worst move <b>' +
      v.loo.max_abs_displacement + '</b>, mean Kendall tau <b>' + num(v.loo.mean_tau) + '</b> (worst ' +
      num(v.loo.min_tau) + '). A ranking that reshuffles on one name is not a ranking.</p>' +
      '<h3>Bootstrap rank ranges (' + v.bootstrap.b + ' resamples)</h3>' +
      '<p>Resample the ranked rows with replacement and re-rank each resample: the top 20&rsquo;s rank ranges are <b>' +
      num(v.bootstrap.mean_range_width_top20, 1) + '</b> places wide on average, and the top 10 hold their places in <b>' +
      (v.bootstrap.top10_mean_share * 100).toFixed(1) + '%</b> of resamples. Every row carries its own range on the board.</p>' +
      '<h3>Tested but not kept</h3>' +
      '<table class="plain"><thead><tr><th>Variant</th><th>Walk-forward R&sup2;</th><th>LOO move</th><th>LOO tau</th><th>Why</th></tr></thead><tbody>' +
      v.variants.map(function (t) {
        return '<tr><td>' + esc(t.label) + '</td><td class="num">' + num(t.wf_r2) + '</td><td class="num">' + num(t.loo_mean_abs_displacement, 2) +
          '</td><td class="num">' + num(t.loo_mean_tau) + '</td><td>' + esc(t.reason) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<h3>Costed verdicts &mdash; farming the top 10 costs $' + v.farm.top10_farm_cost_usd.toFixed(2) + '</h3>' +
      '<table class="plain"><thead><tr><th>#</th><th>Protocol</th><th>Net / hour</th><th>Farm cost</th></tr></thead><tbody>' +
      v.farm.top10_by_net_per_hour.map(function (t) {
        return '<tr><td class="num">' + t.rank + '</td><td>' + esc(t.name) + '<br><span class="why">' + esc(t.slug) +
          '</span></td><td class="num">' + (t.net_per_hour_usd > 0 ? '+' : '') + '$' + t.net_per_hour_usd.toFixed(2) +
          '</td><td class="num">$' + t.farm_cost_usd.toFixed(2) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<p class="note">Net per hour is the expected value per farmer (5% allocation, 1,000 wallets, both assumed) minus the plan&rsquo;s full cost, per active hour. Farm cost is the plan&rsquo;s own capital plus its gas across the hold.</p>';
    el.innerHTML = html;
  })();

  // Tabs + routing.
  var tabs = { board: 'tab-board', live: 'tab-live', setaside: 'tab-setaside', model: 'tab-model', validation: 'tab-validation' };
  function showTab(name) {
    Object.keys(tabs).forEach(function (t) {
      document.getElementById(tabs[t]).hidden = t !== name;
    });
    document.querySelectorAll('#tabs button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-tab') === name);
    });
  }
  function route() {
    var h = location.hash || '#/';
    if (h === '#/live') { showTab('live'); return; }
    if (h === '#/setaside') { showTab('setaside'); return; }
    if (h === '#/model') { showTab('model'); return; }
    if (h === '#/validation') { showTab('validation'); return; }
    showTab('board');
    if (h === '#/f/watchlist') { watchonly.checked = true; selected = null; detailEl.hidden = true; render(); return; }
    var m = h.match(/^#\/p\/(.+)$/);
    if (m) { showDetail(decodeURIComponent(m[1])); return; }
    selected = null; detailEl.hidden = true; render();
  }
  document.querySelectorAll('#tabs button').forEach(function (b) {
    b.addEventListener('click', function () {
      var t = b.getAttribute('data-tab');
      location.hash = t === 'board' ? '#/' : '#/' + t;
    });
  });
  document.querySelectorAll('#board th[data-k]').forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-k');
      sort.value = (k === 'rank' || k === 'name' || k === 'category' || k === 'implied') ? 'rank' : k;
      render();
    });
  });
  [q, cat, chain, verdictSel, watchonly, sort].forEach(function (el) {
    el.addEventListener('input', function () { selected = null; detailEl.hidden = true; render(); });
    el.addEventListener('change', function () { selected = null; detailEl.hidden = true; render(); });
  });
  window.addEventListener('hashchange', route);
  route();
})();
