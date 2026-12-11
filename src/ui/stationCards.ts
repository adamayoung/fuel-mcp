/**
 * The station cards view: an MCP Apps UI resource (SEP-1865) that renders the answers of
 * get_cheapest_fuel, list_nearby_stations and get_station as cards. Hosts that support MCP Apps
 * (Claude, ChatGPT) show it in a sandboxed iframe and push the tool result to it; every other
 * client ignores the `_meta` and reads the JSON text as before.
 *
 * The page is one self-contained HTML document: no external scripts, styles, fonts or images,
 * so it needs no CSP allowances. It speaks the MCP Apps postMessage protocol by hand (it is a
 * few messages) rather than bundling the ext-apps SDK. It builds the DOM with textContent only,
 * so nothing in the data is ever parsed as HTML.
 *
 * Fair Use: cards keep the server's order (price, freshness, distance), show every price as
 * reported and show both Fuel Finder timestamps verbatim on hover.
 */

export const STATION_CARDS_URI = 'ui://fuel-mcp/station-cards.html';
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

/** Tool `_meta` linking a tool to the cards. The flat key is the pre-GA spelling some hosts read. */
export const STATION_CARDS_TOOL_META = {
  ui: { resourceUri: STATION_CARDS_URI },
  'ui/resourceUri': STATION_CARDS_URI,
};

/** Resource `_meta`: no external origins, and the cards draw their own borders. */
export const STATION_CARDS_RESOURCE_META = {
  ui: { csp: {}, prefersBorder: false },
};

const STYLE = String.raw`
:root {
  color-scheme: light dark;
  --fg: var(--color-text-primary, #1d1d1f);
  --fg2: var(--color-text-secondary, #5f6368);
  --fg3: var(--color-text-tertiary, #80868b);
  --card: var(--color-background-primary, #ffffff);
  --line: var(--color-border-primary, rgba(0, 0, 0, 0.1));
  --tile: var(--color-background-secondary, #f2f3f5);
  --good: #1e7a34;
  --good-bg: rgba(30, 122, 52, 0.11);
  --warn: #9a4a07;
  --warn-bg: rgba(217, 119, 6, 0.15);
  --bad: #b3261e;
  --bad-bg: rgba(179, 38, 30, 0.11);
  --radius: var(--border-radius-lg, 14px);
  --font: var(--font-sans, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif);
}
:root[data-theme='dark'] {
  color-scheme: dark;
  --fg: var(--color-text-primary, #f2f2f2);
  --fg2: var(--color-text-secondary, #b0b3b8);
  --fg3: var(--color-text-tertiary, #8a8d91);
  --card: var(--color-background-primary, #1f1f21);
  --line: var(--color-border-primary, rgba(255, 255, 255, 0.12));
  --tile: var(--color-background-secondary, #2a2a2d);
  --good: #5cc97a;
  --good-bg: rgba(92, 201, 122, 0.15);
  --warn: #f0a35e;
  --warn-bg: rgba(240, 163, 94, 0.16);
  --bad: #f28b82;
  --bad-bg: rgba(242, 139, 130, 0.15);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: transparent; }
body { font-family: var(--font); color: var(--fg); font-size: 14px; line-height: 1.4; }
#app { padding: 2px 2px 4px; }
.head h1 { font-size: 17px; font-weight: 650; margin: 0 0 2px; }
.head p { margin: 0 0 10px; color: var(--fg2); font-size: 13px; }
.saving { margin: -4px 0 10px; font-size: 13px; color: var(--good); font-weight: 550; }
.banner { background: var(--warn-bg); color: var(--warn); border-radius: 10px; padding: 8px 10px;
  margin: 0 0 10px; font-size: 13px; }
.cards { display: grid; gap: 10px; }
.card { display: grid; grid-template-columns: 56px 1fr; gap: 12px; padding: 12px;
  background: var(--card); border: 1px solid var(--line); border-radius: var(--radius); }
.tile { width: 56px; height: 56px; border-radius: 12px; background: var(--tile); color: var(--fg2);
  display: flex; align-items: center; justify-content: center; position: relative; }
.tile svg { width: 26px; height: 26px; }
.rank { position: absolute; top: -6px; left: -6px; min-width: 22px; height: 22px; padding: 0 6px;
  border-radius: 11px; background: var(--fg); color: var(--card); font-size: 12px;
  font-weight: 700; display: flex; align-items: center; justify-content: center; }
.body { min-width: 0; }
.name { font-weight: 650; font-size: 15px; margin: 0; overflow-wrap: anywhere; }
.price { font-size: 26px; font-weight: 700; letter-spacing: -0.02em; margin: 2px 0 0;
  font-variant-numeric: tabular-nums; }
.price.best { color: var(--good); }
.price small { font-size: 13px; font-weight: 500; color: var(--fg2); letter-spacing: 0; }
.meta { color: var(--fg2); font-size: 13px; margin: 2px 0 0; overflow-wrap: anywhere; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 0; }
.chip { display: inline-flex; align-items: center; gap: 4px; border-radius: 999px; padding: 3px 9px;
  font-size: 12px; font-weight: 550; background: var(--tile); color: var(--fg2); }
.chip.good { background: var(--good-bg); color: var(--good); }
.chip.warn { background: var(--warn-bg); color: var(--warn); }
.chip.bad { background: var(--bad-bg); color: var(--bad); }
.fuels { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 6px;
  margin: 8px 0 0; }
.fuel { background: var(--tile); border-radius: 10px; padding: 6px 9px; }
.fuel .label { font-size: 12px; color: var(--fg2); }
.fuel .ppl { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; }
.fuel .when { font-size: 11px; color: var(--fg3); }
.fuel .when.good { color: var(--good); }
.fuel .when.warn { color: var(--warn); }
.actions { margin: 8px 0 0; display: flex; gap: 12px; flex-wrap: wrap; }
a, button.link { color: inherit; font: inherit; font-size: 13px; font-weight: 600; background: none;
  border: 0; padding: 0; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
table.hours { border-collapse: collapse; margin: 8px 0 0; font-size: 13px; }
table.hours td { padding: 1px 14px 1px 0; color: var(--fg2); }
table.hours tr.today td { color: var(--fg); font-weight: 650; }
.empty { color: var(--fg2); padding: 12px 0; }
.foot { margin: 12px 2px 0; color: var(--fg3); font-size: 11.5px; }
.foot p { margin: 0 0 4px; }
`;

/**
 * The view's script. Plain ES2020 in a string: it runs in the host's iframe, not in Node, so
 * the project's Node-only type-check doesn't cover it. test/ui/stationCards.test.ts checks it
 * parses; check the look in a browser with a fake host after changing it.
 */
const SCRIPT = String.raw`
(function () {
  'use strict';
  var TZ = 'Europe/London';
  var app = document.getElementById('app');
  var nextId = 1;
  var pending = {};
  var lastSize = '';

  function post(message) { window.parent.postMessage(message, '*'); }
  function request(method, params) {
    var id = nextId++;
    post({ jsonrpc: '2.0', id: id, method: method, params: params });
    return new Promise(function (resolve, reject) { pending[id] = { resolve: resolve, reject: reject }; });
  }
  function notify(method, params) { post({ jsonrpc: '2.0', method: method, params: params }); }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var m = event.data;
    if (!m || m.jsonrpc !== '2.0') return;
    if (m.method === undefined) {
      var p = pending[m.id];
      if (p) { delete pending[m.id]; if (m.error) p.reject(m.error); else p.resolve(m.result); }
      return;
    }
    if (m.method === 'ui/notifications/tool-result') {
      render(m.params && m.params.structuredContent, m.params && m.params.isError);
    } else if (m.method === 'ui/notifications/host-context-changed') {
      applyContext(m.params);
    } else if (m.method === 'ui/notifications/tool-cancelled') {
      showMessage('Cancelled.');
    } else if (m.id !== undefined) {
      if (m.method === 'ui/resource-teardown' || m.method === 'ping') {
        post({ jsonrpc: '2.0', id: m.id, result: {} });
      } else {
        post({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
      }
    }
  });

  function applyContext(ctx) {
    if (!ctx) return;
    if (ctx.theme === 'dark' || ctx.theme === 'light') document.documentElement.dataset.theme = ctx.theme;
    var vars = ctx.styles && ctx.styles.variables;
    if (vars) {
      Object.keys(vars).forEach(function (key) {
        if (key.indexOf('--') === 0 && typeof vars[key] === 'string') {
          document.documentElement.style.setProperty(key, vars[key]);
        }
      });
    }
  }

  function reportSize() {
    var height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    var width = Math.ceil(document.documentElement.getBoundingClientRect().width);
    var size = width + 'x' + height;
    if (size === lastSize) return;
    lastSize = size;
    notify('ui/notifications/size-changed', { width: width, height: height });
  }

  function openLink(url) {
    if (window.openai && typeof window.openai.openExternal === 'function') {
      window.openai.openExternal({ href: url });
      return;
    }
    request('ui/open-link', { url: url }).catch(function () { window.open(url, '_blank', 'noopener'); });
  }

  // ---- DOM helpers: data only ever goes in as textContent ----
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function add(parent) {
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
    return parent;
  }
  function pumpIcon() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    ['M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16', 'M3 21h12', 'M7 7h4', 'M14 10h2a2 2 0 0 1 2 2v4a1.5 1.5 0 0 0 3 0V8l-3-3']
      .forEach(function (d) {
        var path = document.createElementNS(ns, 'path');
        path.setAttribute('d', d);
        svg.appendChild(path);
      });
    return svg;
  }

  // ---- formatting ----
  function ppl(value) { return typeof value === 'number' ? value.toFixed(1) + 'p' : '?'; }
  function miles(value) {
    if (typeof value !== 'number') return undefined;
    return value.toFixed(1) + (value === 1 ? ' mile' : ' miles');
  }
  function londonDay(ms) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(ms));
  }
  function londonTime(ms) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
  }
  function londonDate(ms) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short' }).format(new Date(ms));
  }
  function londonWeekday(ms) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long' }).format(new Date(ms)).toLowerCase();
  }

  /** How fresh a price is: today (good), recent (neutral) or stale (warn, the server's 72-hour flag). */
  function freshness(price, now) {
    var raw = price.priceLastUpdated || price.priceChangeEffective;
    var ms = Date.parse(raw || '');
    var title = [
      price.priceLastUpdated ? 'priceLastUpdated: ' + price.priceLastUpdated : '',
      price.priceChangeEffective ? 'priceChangeEffective: ' + price.priceChangeEffective : '',
    ].filter(Boolean).join('\n');
    if (!isFinite(ms)) return { text: 'Update time unknown', tone: 'warn', title: title };
    if (price.stale) return { text: 'Not updated since ' + londonDate(ms), tone: 'warn', title: title };
    var day = londonDay(ms);
    if (day === londonDay(now)) return { text: 'Updated today, ' + londonTime(ms), tone: 'good', title: title };
    if (day === londonDay(now - 86400000)) {
      return { text: 'Updated yesterday, ' + londonTime(ms), tone: '', title: title };
    }
    return { text: 'Updated ' + londonDate(ms) + ', ' + londonTime(ms), tone: '', title: title };
  }

  function chip(text, tone, title) {
    var node = el('span', 'chip' + (tone ? ' ' + tone : ''), text);
    if (title) node.title = title;
    return node;
  }

  function openingChip(station) {
    if (station.permanentlyClosed) return chip('Permanently closed', 'bad');
    if (station.temporarilyClosed) return chip('Temporarily closed', 'bad');
    if (station.openNow === true) {
      return chip(station.hoursToday ? 'Open now · ' + station.hoursToday : 'Open now', 'good');
    }
    if (station.openNow === false) {
      return chip(station.hoursToday ? 'Closed now · today ' + station.hoursToday : 'Closed now', 'bad');
    }
    return station.hoursToday ? chip('Today ' + station.hoursToday) : null;
  }

  function directionsUrl(station) {
    var destination = typeof station.lat === 'number' && typeof station.lon === 'number'
      ? station.lat + ',' + station.lon
      : [station.name, station.address].filter(Boolean).join(', ');
    return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(destination);
  }

  function metaLine(station) {
    var parts = [];
    if (station.brand && station.brand.toUpperCase() !== String(station.name).toUpperCase()) parts.push(station.brand);
    if (station.address) parts.push(station.address);
    return parts.length ? el('p', 'meta', parts.join(' · ')) : null;
  }

  function tile(rank) {
    var node = add(el('div', 'tile'), pumpIcon());
    if (rank !== undefined) add(node, el('span', 'rank', rank));
    return node;
  }

  function actions(station) {
    var row = el('div', 'actions');
    var directions = el('button', 'link', 'Directions');
    directions.type = 'button';
    directions.addEventListener('click', function () { openLink(directionsUrl(station)); });
    add(row, directions);
    if (station.phone) {
      var call = el('a', '', station.phone);
      call.href = 'tel:' + String(station.phone).replace(/[^0-9+]/g, '');
      add(row, call);
    }
    return row;
  }

  function fuelGrid(prices, now) {
    var grid = el('div', 'fuels');
    (prices || []).forEach(function (price) {
      var fresh = freshness(price, now);
      var when = el('div', 'when' + (fresh.tone ? ' ' + fresh.tone : ''), fresh.text);
      when.title = fresh.title;
      add(grid, add(el('div', 'fuel'), el('div', 'label', price.fuelLabel || price.fuel), el('div', 'ppl', ppl(price.pricePpl)), when));
    });
    return grid;
  }

  /** get_cheapest_fuel: one fuel, ranked cards with a big price. */
  function cheapestCard(result, now) {
    var fresh = freshness(result, now);
    var price = add(el('p', 'price' + (result.rank === 1 ? ' best' : ''), ppl(result.pricePpl)), el('small', '', ' per litre'));
    var sub = [miles(result.distanceMiles)].filter(Boolean);
    if (typeof result.vsLocalMedianPpl === 'number') {
      var diff = Math.abs(result.vsLocalMedianPpl).toFixed(1) + 'p ';
      sub.push(result.vsLocalMedianPpl === 0 ? 'at the local median' : diff + (result.vsLocalMedianPpl < 0 ? 'below' : 'above') + ' local median');
    }
    var chips = add(el('div', 'chips'), chip(fresh.text, fresh.tone, fresh.title), openingChip(result));
    var body = add(el('div', 'body'), el('p', 'name', result.name), price, sub.length ? el('p', 'meta', sub.join(' · ')) : null, metaLine(result), chips, actions(result));
    return add(el('div', 'card'), tile(result.rank), body);
  }

  /** list_nearby_stations: every fuel per forecourt, nearest first. */
  function nearbyCard(station, now) {
    var chips = add(el('div', 'chips'), openingChip(station));
    var body = add(el('div', 'body'), el('p', 'name', station.name), station.distanceMiles !== undefined ? el('p', 'meta', miles(station.distanceMiles) + ' away') : null, metaLine(station), chips.childNodes.length ? chips : null,
      station.prices && station.prices.length ? fuelGrid(station.prices, now) : el('p', 'meta', 'No prices reported.'), actions(station));
    return add(el('div', 'card'), tile(), body);
  }

  /** get_station: one forecourt in full. */
  function stationCard(data, now) {
    var body = add(el('div', 'body'), el('p', 'name', data.name), metaLine(data));
    var chips = add(el('div', 'chips'), openingChip(data));
    (data.amenities || []).forEach(function (a) { add(chips, chip(String(a).replace(/_/g, ' '))); });
    if (chips.childNodes.length) add(body, chips);
    add(body, data.prices && data.prices.length ? fuelGrid(data.prices, now) : el('p', 'meta', 'No prices reported.'));
    if (data.openingHours) {
      var table = el('table', 'hours');
      var today = londonWeekday(now);
      Object.keys(data.openingHours).forEach(function (day) {
        var row = add(el('tr', day === today ? 'today' : ''), el('td', '', day.charAt(0).toUpperCase() + day.slice(1)), el('td', '', data.openingHours[day]));
        add(table, row);
      });
      if (data.bankHolidayHours) add(table, add(el('tr'), el('td', '', 'Bank holidays'), el('td', '', data.bankHolidayHours)));
      add(body, table);
    }
    add(body, actions(data));
    return add(el('div', 'card'), tile(), body);
  }

  function footer(data) {
    var foot = el('div', 'foot');
    var asOf = Date.parse(data.asOf || '');
    add(foot, el('p', '', 'Prices as the forecourts reported them' + (isFinite(asOf) ? ', checked ' + londonDate(asOf) + ' ' + londonTime(asOf) : '') + '. The price at the pump is the one that counts.'));
    if (data.reportDiscrepancyUrl) {
      var report = el('button', 'link', 'Report a wrong price');
      report.type = 'button';
      report.style.fontSize = '11.5px';
      report.addEventListener('click', function () { openLink(data.reportDiscrepancyUrl); });
      add(foot, add(el('p'), report));
    }
    if (data.attribution) add(foot, el('p', '', data.attribution));
    return foot;
  }

  function showMessage(text) {
    app.replaceChildren(el('p', 'empty', text));
    reportSize();
  }

  function render(data, isError) {
    if (isError || !data || typeof data !== 'object') {
      showMessage(isError ? 'The fuel price lookup failed. The assistant will explain.' : 'No data.');
      return;
    }
    var now = Date.now();
    var place = data.location && data.location.label;
    var nodes = [];
    if (Array.isArray(data.results)) {
      var title = 'Cheapest ' + (data.fuelLabel || 'fuel') + (place ? ' near ' + place : '');
      var subtitle = [data.stationsCompared + ' forecourts within ' + data.radiusMiles + ' miles'];
      if (typeof data.localMedianPpl === 'number') subtitle.push('local median ' + ppl(data.localMedianPpl));
      nodes.push(add(el('div', 'head'), el('h1', '', title), el('p', '', subtitle.join(' · '))));
      var saving = data.savingFor50LitresVsMedianGbp;
      if (typeof saving === 'number' && saving > 0) {
        nodes.push(el('p', 'saving', '50 litres at the cheapest saves about £' + saving.toFixed(2) + ' against the local median.'));
      }
      nodes.push(data.results.length ? add.apply(null, [el('div', 'cards')].concat(data.results.map(function (r) { return cheapestCard(r, now); }))) : el('p', 'empty', data.note || 'Nothing found.'));
    } else if (Array.isArray(data.stations)) {
      nodes.push(add(el('div', 'head'), el('h1', '', 'Forecourts' + (place ? ' near ' + place : '')), el('p', '', data.stationsInRadius + ' within ' + data.radiusMiles + ' miles, nearest first')));
      nodes.push(data.stations.length ? add.apply(null, [el('div', 'cards')].concat(data.stations.map(function (s) { return nearbyCard(s, now); }))) : el('p', 'empty', 'No forecourts in range. Try a bigger radius.'));
    } else if (typeof data.stationId === 'string') {
      nodes.push(add(el('div', 'cards'), stationCard(data, now)));
    } else {
      showMessage('Nothing to show.');
      return;
    }
    if (data.dataStale) nodes.unshift(el('p', 'banner', 'Prices have not refreshed for a while, so some may be out of date.'));
    nodes.push(footer(data));
    app.replaceChildren.apply(app, nodes);
    reportSize();
  }

  if (typeof ResizeObserver === 'function') new ResizeObserver(reportSize).observe(document.documentElement);

  // ChatGPT also exposes the result on window.openai; render it if it's already there.
  function fromOpenAi() {
    if (window.openai && window.openai.toolOutput) render(window.openai.toolOutput);
    if (window.openai && window.openai.theme) applyContext({ theme: window.openai.theme });
  }
  window.addEventListener('openai:set_globals', fromOpenAi);
  fromOpenAi();

  request('ui/initialize', {
    appInfo: { name: 'fuel-mcp-station-cards', version: '1.0.0' },
    appCapabilities: { availableDisplayModes: ['inline'] },
    protocolVersion: '2026-01-26',
  }).then(function (result) {
    applyContext(result && result.hostContext);
    notify('ui/notifications/initialized', {});
  }, function () { /* Not an MCP Apps host: the openai path or nothing. */ });
})();
`;

export const STATION_CARDS_HTML = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fuel prices</title>
<style>${STYLE}</style>
</head>
<body>
<div id="app"><p class="empty">Loading prices…</p></div>
<script>${SCRIPT}</script>
</body>
</html>
`;
