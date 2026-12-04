/* =====================================================================
   Logistica — app client-side
   - Dati su Supabase (protetti da password lato server, header x-logistica-pass)
   - Senza configurazione Supabase: modalità demo locale (localStorage + seed.json)
   ===================================================================== */
(function () {
  'use strict';

  var root = document.getElementById('lg-app');
  if (!root) return;
  var CFG = {
    url: root.dataset.supabaseUrl || '',
    key: root.dataset.supabaseKey || '',
    base: root.dataset.base || '/logistica/'
  };
  var DEMO = !(CFG.url && CFG.key);

  var STATI = [
    { key: 'disponibile', label: 'Disponibile', campo: '', desc: 'In magazzino, in vendita' },
    { key: 'venduto', label: 'Venduto', campo: 'data_vendita', desc: 'Accordo chiuso, da spedire/consegnare' },
    { key: 'spedito', label: 'Spedito', campo: 'data_spedizione', desc: "In viaggio verso l'acquirente" },
    { key: 'concluso', label: 'Concluso', campo: 'data_conclusione', desc: 'Consegnato e pagato, pratica chiusa' }
  ];
  var LABEL = {}; STATI.forEach(function (s) { LABEL[s.key] = s.label; });
  var ORDER = STATI.map(function (s) { return s.key; });
  LABEL.tenuta = 'Tenuta';
  var ORDER_ALL = ORDER.concat(['tenuta']);
  var SPEDIZIONE = 'Spedizione';
  var A_MANO = 'A mano';
  var QUOTA_BENNY = 7;

  var ASSEGNAZIONI = [
    { key: 'nessuno', label: 'Nessuno', filtro: 'Non assegnate' },
    { key: 'andrea', label: 'Andrea', filtro: 'Solo Andrea' },
    { key: 'benny', label: 'Benny', filtro: 'Solo Benny' },
    { key: 'entrambi', label: 'Andrea + Benny', filtro: 'Andrea + Benny' }
  ];

  /* ---------------- utilità ---------------- */
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; }
  function groupIt(intStr) { return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function eur(v, forceDec) {
    v = Math.round(num(v) * 100) / 100;
    var neg = v < 0; v = Math.abs(v);
    var dec = forceDec || v % 1 ? 2 : 0;
    var p = v.toFixed(dec).split('.');
    var s = groupIt(p[0]) + (p[1] ? ',' + p[1] : '');
    return (neg ? '−€ ' : '€ ') + s;
  }
  function n2(v) { var p = (Math.round(num(v) * 100) / 100).toFixed(2).split('.'); return groupIt(p[0]) + ',' + p[1]; }
  function pct(v) { return Math.round(num(v)).toLocaleString('it-IT') + '%'; }
  function dataIt(s) {
    if (!s) return '';
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[3] + '/' + m[2] + '/' + m[1] : String(s);
  }
  function oggi() {
    var d = new Date(), z = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate());
  }
  function foto(p) { return CFG.base + encodeURIComponent(p.codice) + '.jpg'; }
  function $(sel, el) { return (el || document).querySelector(sel); }
  function $$(sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  /* ---------------- calcoli ---------------- */
  function labelStato(stato, modalita) {
    return stato === 'spedito' && modalita === A_MANO ? 'Consegnato a mano' : LABEL[stato] || stato;
  }

  function campoDataStato(stato, modalita) {
    return stato === 'spedito' && modalita === A_MANO ? 'data_consegna' : (STATI[ORDER.indexOf(stato)] || {}).campo;
  }

  function calc(p, all, imp) {
    var acq = (imp && imp.acquisto) || {};
    var n = Math.max(1, all.length);
    var quota = num(acq.spedizione) / n;
    var costo = num(p.pagato) + quota;
    var venduta = ['venduto', 'spedito', 'concluso'].indexOf(p.stato) !== -1;
    var vendita = num(p.vendita), sped = num(p.costo_spedizione), comm = num(p.commissioni);
    var netto = vendita - sped - comm;
    var spedita = p.stato === 'spedito' || (p.stato === 'concluso' &&
      (p.modalita_consegna === SPEDIZIONE || p.data_spedizione || p.tracking));
    var quotaBenny = spedita && p.modalita_consegna !== A_MANO ? QUOTA_BENNY : 0;
    return {
      quota: quota, costo: costo, venduta: venduta, vendita: vendita, spedVendita: sped, commissioni: comm,
      netto: netto, quotaBenny: quotaBenny, margine: netto - costo - quotaBenny,
      incassato: venduta && (!!p.pagamento_ricevuto || p.stato === 'concluso'),
      sconto: p.listino ? 100 * (1 - num(p.pagato) / num(p.listino)) : 0
    };
  }

  /* =====================================================================
     Backend
     ===================================================================== */
  function SupabaseBackend(pass, chi) {
    var sb = window.supabase.createClient(CFG.url, CFG.key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { 'x-logistica-pass': pass, 'x-logistica-utente': chi || '' } }
    });
    var chan = null;
    function chk(r) { if (r.error) throw r.error; return r.data; }
    return {
      verify: function () {
        return sb.rpc('verifica_password', { p: pass }).then(function (r) { return !r.error && r.data === true; });
      },
      // 'admin' | 'ospite' | null — se la funzione non esiste ancora, ripiega sulla verifica classica
      ruolo: function () {
        var self = this;
        return sb.rpc('ruolo_password', { p: pass }).then(function (r) {
          if (r.error) return self.verify().then(function (ok) { return ok ? 'admin' : null; });
          return r.data || null;
        });
      },
      vetrina: function () { return sb.rpc('vetrina', { p: pass }).then(chk); },
      load: function () {
        return Promise.all([
          // La lettura funziona anche prima della migrazione, quando la colonna non esiste.
          sb.from('paia').select().then(chk),
          sb.from('impostazioni').select('chiave,valore').then(chk)
        ]).then(function (res) {
          var imp = {}; res[1].forEach(function (r) { imp[r.chiave] = r.valore; });
          return {
            assegnazioniAttive: !res[0].length || Object.prototype.hasOwnProperty.call(res[0][0], 'assegnazione'),
            paia: res[0].map(function (r) {
              var d = r.dati;
              d.id = r.id; d._agg = r.aggiornato; d.assegnazione = r.assegnazione || 'nessuno';
              return d;
            }), imp: imp
          };
        });
      },
      registro: function (o) {
        o = o || {};
        var q = sb.from('registro').select('id,quando,chi,tipo,paio_id,dettagli').order('id', { ascending: false }).limit(o.limit || 200);
        if (o.paio) q = q.eq('paio_id', o.paio);
        return q.then(function (r) { return r.error ? null : r.data; });   // null = registro non ancora attivo
      },
      nota: function (paio, testo) { return sb.rpc('aggiungi_evento', { p_paio: paio, p_testo: testo }).then(chk); },
      savePaio: function (p) {
        var d = clone(p); delete d._agg; delete d.assegnazione;
        return sb.from('paia').update({ dati: d, aggiornato: new Date().toISOString() }).eq('id', p.id).select('id').then(chk)
          .then(function (rows) { if (!rows || !rows.length) throw new Error('Salvataggio rifiutato (password cambiata?)'); });
      },
      assegnaPaio: function (id, assegnazione) {
        return sb.from('paia').update({ assegnazione: assegnazione }).eq('id', id).select('id').then(chk)
          .then(function (rows) { if (!rows || !rows.length) throw new Error('Modifica rifiutata (password cambiata?)'); });
      },
      saveImp: function (chiave, valore) {
        return sb.from('impostazioni').upsert({ chiave: chiave, valore: valore }).then(chk);
      },
      listAllegati: function (id) {
        return sb.from('allegati').select('id,nome,tipo,dimensione,creato').eq('paio_id', id).order('creato').then(chk);
      },
      getAllegato: function (aid) {
        return sb.from('allegati').select('dati,tipo').eq('id', aid).single().then(chk);
      },
      addAllegato: function (id, a) {
        return sb.from('allegati').insert({ paio_id: id, nome: a.nome, tipo: a.tipo, dimensione: a.dimensione, dati: a.dati }).then(chk);
      },
      delAllegato: function (aid) { return sb.from('allegati').delete().eq('id', aid).then(chk); },
      subscribe: function (cb) {
        try {
          chan = sb.channel('logistica-sync', { config: { broadcast: { self: false } } })
            .on('broadcast', { event: 'changed' }, function (m) { cb(m.payload || {}); })
            .subscribe();
        } catch (e) { chan = null; }
      },
      notify: function (payload) { if (chan) try { chan.send({ type: 'broadcast', event: 'changed', payload: payload || {} }); } catch (e) {} }
    };
  }

  // Demo locale: emula anche il registro (scritto dal "server" finto, mai modificabile dall'interfaccia)
  function DemoBackend(pass, chi) {
    var KEY = 'lg-demo-db';
    var db = null;
    function persist() { store(KEY, JSON.stringify(db)); }
    function reload() { try { db = JSON.parse(store(KEY)); } catch (e) {} }
    function ensure() {
      if (db) return Promise.resolve();
      var saved = store(KEY);
      if (saved) { try { db = JSON.parse(saved); if (!db.registro) db.registro = []; return Promise.resolve(); } catch (e) {} }
      return fetch(CFG.base + 'seed.json', { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('seed.json mancante');
        return r.json();
      }).then(function (seed) { db = { paia: seed.paia, imp: seed.impostazioni, allegati: [], registro: [] }; persist(); });
    }
    function log(tipo, paio, dett) {
      var id = db.registro.length ? db.registro[db.registro.length - 1].id + 1 : 1;
      db.registro.push({ id: id, quando: new Date().toISOString(), chi: chi || null, tipo: tipo, paio_id: paio, dettagli: dett || {} });
    }
    var bc = null; try { bc = new BroadcastChannel('lg-demo'); } catch (e) {}
    return {
      verify: function () { return Promise.resolve(!!pass); }, // demo locale: nessuna password reale nel codice
      ruolo: function () { return Promise.resolve(!pass ? null : pass === 'demo-ospite' ? 'ospite' : 'admin'); },
      vetrina: function () {
        return ensure().then(function () {
          reload();
          return {
            paia: db.paia.map(function (x) { return { id: x.id, nome: x.nome, sesso: x.sesso, taglia: x.taglia, codice: x.codice, pagato: x.pagato }; }),
            acquisto: { data: db.imp.acquisto.data, spedizione: db.imp.acquisto.spedizione, totale: db.imp.acquisto.totale },
            stima: (db.imp.vetrina || {}).stima_vendita || 380
          };
        });
      },
      load: function () { return ensure().then(function () { reload(); return { paia: clone(db.paia), imp: clone(db.imp) }; }); },
      registro: function (o) {
        o = o || {};
        return ensure().then(function () {
          reload();
          return db.registro.filter(function (r) { return !o.paio || r.paio_id === o.paio; }).slice().reverse().slice(0, o.limit || 200);
        });
      },
      nota: function (paio, testo) { return ensure().then(function () { reload(); log('nota', paio, { testo: testo }); persist(); }); },
      savePaio: function (p) {
        return ensure().then(function () {
          reload();
          var d = clone(p); delete d._agg;
          var old = db.paia.filter(function (x) { return x.id === p.id; })[0] || {};
          var cambi = {};
          Object.keys(Object.assign({}, old, d)).forEach(function (k) {
            if (k === 'storico' || k === '_aggLocal') return;
            if (JSON.stringify(old[k]) !== JSON.stringify(d[k])) cambi[k] = [old[k] === undefined ? null : old[k], d[k] === undefined ? null : d[k]];
          });
          if (Object.keys(cambi).length) log('modifica', p.id, cambi);
          db.paia = db.paia.map(function (x) { return x.id === p.id ? d : x; }); persist();
        });
      },
      saveImp: function (k, v) { return ensure().then(function () { reload(); db.imp[k] = v; persist(); }); },
      listAllegati: function (id) {
        return ensure().then(function () {
          reload();
          return db.allegati.filter(function (a) { return a.paio_id === id; }).map(function (a) {
            return { id: a.id, nome: a.nome, tipo: a.tipo, dimensione: a.dimensione, creato: a.creato };
          });
        });
      },
      getAllegato: function (aid) {
        return ensure().then(function () { var a = db.allegati.filter(function (x) { return x.id === aid; })[0]; return { dati: a.dati, tipo: a.tipo }; });
      },
      addAllegato: function (id, a) {
        return ensure().then(function () {
          reload();
          db.allegati.push({ id: 'a' + Date.now() + Math.random().toString(36).slice(2, 6), paio_id: id, nome: a.nome, tipo: a.tipo, dimensione: a.dimensione, dati: a.dati, creato: new Date().toISOString() });
          log('file_aggiunto', id, { nome: a.nome, tipo: a.tipo });
          persist();
        });
      },
      delAllegato: function (aid) {
        return ensure().then(function () {
          reload();
          var a = db.allegati.filter(function (x) { return x.id === aid; })[0];
          db.allegati = db.allegati.filter(function (x) { return x.id !== aid; });
          if (a) log('file_eliminato', a.paio_id, { nome: a.nome, tipo: a.tipo });
          persist();
        });
      },
      subscribe: function (cb) { if (bc) bc.onmessage = function (e) { db = null; cb(e.data || {}); }; },
      notify: function (payload) { if (bc) bc.postMessage(payload || {}); }
    };
  }

  /* =====================================================================
     Stato app
     ===================================================================== */
  var S = {
    be: null, paia: [], imp: {}, loaded: false, lastSync: null, syncing: false,
    stato: '', editing: false, pendingRefresh: false, allegati: {}, allegatiFor: null, reg: null, chi: store('lg-chi') || '',
    assegnazioniAttive: false, assegnazioniInCorso: new Map(), filtroAssegnazione: ''
  };
  var filters = (function () { try { return JSON.parse(store('lg-filters') || '{}') || {}; } catch (e) { return {}; } })();
  S.stato = filters.st || '';
  if (ASSEGNAZIONI.some(function (a) { return a.key === filters.a; })) S.filtroAssegnazione = filters.a;

  function byId(id) { for (var i = 0; i < S.paia.length; i++) if (S.paia[i].id === id) return S.paia[i]; return null; }
  function sortById(a, b) { return a.id.localeCompare(b.id, undefined, { numeric: true }); }

  /* =====================================================================
     Login
     ===================================================================== */
  function renderLogin(err) {
    root.innerHTML =
      '<div class="lg-login">' +
      '  <form class="lg-login-box" autocomplete="off">' +
      '    <h1>Logistica</h1>' +
      '    <p class="lg-sub">Area riservata. Inserisci la password per continuare.</p>' +
      '    <input type="password" name="pw" placeholder="Password" aria-label="Password" autofocus required>' +
      (err ? '<p class="lg-login-err">' + esc(err) + '</p>' : '') +
      '    <button type="submit" class="lg-btn primary">Entra</button>' +
      (DEMO ? '<p class="lg-demo-note">Modalità demo locale (Supabase non configurato): i dati restano in questo browser.</p>' : '') +
      '  </form>' +
      '</div>';
    var f = $('form', root);
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var pw = f.pw.value.trim(); if (!pw) return;
      var btn = $('button', f); btn.disabled = true; btn.textContent = 'Verifica…';
      start(pw, true).catch(function () { renderLogin('Password errata.'); });
    });
    setTimeout(function () { var i = $('input', root); if (i) i.focus(); }, 30);
  }

  // GG-001…007 → ordine 1 · GG-008…020 e GG-034 → ordine 2 · GG-021…033 → ordine 3
  function ordineDi(id) {
    var n = parseInt(String(id).replace(/\D/g, ''), 10);
    if (n <= 7) return 1;
    if (n <= 20 || n === 34) return 2;
    return 3;
  }

  function etichettaStato(p) {
    return p.stato === 'tenuta' ? 'Tenuta · ' + nomeDi(p.tenuta_da).split(' ')[0] : labelStato(p.stato, p.modalita_consegna);
  }
  // costo reale dei paia tenuti da ciascun socio
  function paiaTenute(paia, imp) {
    var k = { andrea: 0, benedetto: 0, gianluigi: 0, n: { andrea: 0, benedetto: 0, gianluigi: 0 }, tot: 0 };
    paia.forEach(function (p) {
      if (p.stato !== 'tenuta' || !p.tenuta_da) return;
      var c = calc(p, paia, imp).costo;
      k[p.tenuta_da] = (k[p.tenuta_da] || 0) + c; k.n[p.tenuta_da] = (k.n[p.tenuta_da] || 0) + 1; k.tot++;
    });
    return k;
  }

  function nomiSoci(imp) { return ((imp || {}).bilancio || {}).soci || {}; }
  function nomeDi(chi) { var so = nomiSoci(S.imp); return (chi && so[chi]) || (chi ? chi : 'Sconosciuto'); }

  function renderChi(pw, imp, cambio) {
    var so = nomiSoci(imp), keys = Object.keys(so);
    root.innerHTML = '<div class="lg-login"><div class="lg-login-box"><h1>Chi sei?</h1>' +
      '<p class="lg-sub">Serve per il registro attività: ogni modifica viene firmata con il tuo nome. Lo chiediamo una volta sola su questo dispositivo.</p>' +
      '<div class="lg-chi">' + keys.map(function (k) { return '<button type="button" class="lg-btn" data-chi="' + esc(k) + '">' + esc(so[k]) + '</button>'; }).join('') + '</div>' +
      (cambio ? '<button type="button" class="lg-link" id="chi-annulla">Annulla</button>' : '') + '</div></div>';
    $$('[data-chi]').forEach(function (b) {
      b.onclick = function () { store('lg-chi', b.dataset.chi); S.chi = b.dataset.chi; location.reload(); };
    });
    var an = $('#chi-annulla'); if (an) an.onclick = function () { rerender(); };
  }

  function start(pw, interactive) {
    var be = DEMO ? DemoBackend(pw, S.chi) : SupabaseBackend(pw, S.chi);
    return be.ruolo().then(function (ruolo) {
      if (!ruolo) { store('lg-pass', null); throw new Error('bad'); }
      store('lg-pass', pw);
      if (ruolo === 'ospite') {
        root.innerHTML = '<p class="lg-loading">Caricamento…</p>';
        return be.vetrina().then(renderOspite);
      }
      if (!S.chi) { return be.load().then(function (d) { renderChi(pw, d.imp); }); }
      S.be = be;
      root.innerHTML = '<p class="lg-loading">Caricamento…</p>';
      be.subscribe(function (payload) { refresh(payload && payload.id); });
      return refresh().then(function () {
        window.addEventListener('hashchange', route);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
        setInterval(function () { if (!document.hidden) refresh(); }, 20000);
        route();
      });
    });
  }

  /* =====================================================================
     Vista OSPITE: solo scarpe, prezzo d'acquisto e stima di vendita
     ===================================================================== */
  function renderOspite(v) {
    var MOLT = 4; // stima di vendita = 4 volte il prezzo pagato di ogni paio
    var paia = (v.paia || []).slice().sort(sortById), acq = v.acquisto || {};
    var stimaDi = function (p) { return MOLT * num(p.pagato); };
    var n = paia.length, speso = num(acq.totale), quota = n ? num(acq.spedizione) / n : 0;
    var ricavo = paia.reduce(function (t, p) { return t + stimaDi(p); }, 0), guadagno = ricavo - speso;
    var taglie = {}; paia.forEach(function (p) { taglie[p.taglia] = 1; });
    var h = '<div class="lg-topbar"><span class="lg-sync">Accesso ospite · sola lettura</span><span class="lg-topbar-r"><button type="button" class="lg-link" id="lg-logout">Esci</button></span></div>' +
      '<header class="lg-head"><h1>Golden Goose</h1><p class="lg-sub">' + n + ' paia acquistate il ' + esc(dataIt(acq.data)) + '. Prezzo d’acquisto di ogni paio e stima di vendita: ' + MOLT + ' volte il prezzo pagato.</p></header>' +
      '<section class="lg-kpis">' +
      kpi('Paia', n + ' <em>paia</em>', 'Divise in 3 ordini') +
      kpi('Speso', eur(speso), 'Spedizione inclusa') +
      kpi('Stima di vendita', eur(ricavo), MOLT + ' × il prezzo pagato di ogni paio') +
      '<div class="lg-kpi"><span class="lg-kpi-l">Guadagno stimato</span><b class="' + (guadagno >= 0 ? 'pos' : 'neg') + '">' + eur(guadagno) + '</b><small>Stima di vendita − speso</small></div>' +
      '</section>' +
      '<section class="lg-tools"><input id="q" type="search" placeholder="Cerca per ID o modello…" aria-label="Cerca">' +
      '<select id="f-sesso" aria-label="Uomo o donna"><option value="">Uomo e donna</option><option>Uomo</option><option>Donna</option></select>' +
      '<select id="f-taglia" aria-label="Taglia"><option value="">Tutte le taglie</option>' + Object.keys(taglie).map(Number).sort(function (a, b) { return a - b; }).map(function (t) { return '<option value="' + t + '">Taglia ' + t + '</option>'; }).join('') + '</select></section>' +
      '<div class="lg-countbar"><span id="count"></span></div><section id="list" class="lg-cards ospite">';
    [1, 2, 3].forEach(function (o) {
      var gruppo = paia.filter(function (p) { return ordineDi(p.id) === o; });
      var spesoO = gruppo.reduce(function (t, p) { return t + num(p.pagato) + quota; }, 0);
      var stimaO = gruppo.reduce(function (t, p) { return t + stimaDi(p); }, 0);
      h += '<div class="lg-ord-h" data-ord-h="' + o + '"><b>Ordine ' + o + '</b><span>' + gruppo.length + ' paia · pagate ' + eur(spesoO) + ' · stima ' + eur(stimaO) + '</span></div>';
      gruppo.forEach(function (p) {
        h += '<div class="lg-card s-ospite" data-ord="' + o + '" data-sesso="' + esc(p.sesso) + '" data-taglia="' + esc(p.taglia) + '" data-search="' + esc((p.id + ' ' + p.nome).toLowerCase()) + '">' +
          '<div class="lg-ph"><img src="' + foto(p) + '" alt="' + esc(p.nome) + '" loading="lazy" width="1200" height="900"></div>' +
          '<div class="lg-cb"><div class="lg-cb-top"><span class="lg-id">' + esc(p.id) + '</span><span class="lg-tg"><small>' + esc(p.sesso) + '</small> Tg <b>' + esc(p.taglia) + '</b></span></div>' +
          '<h3 class="lg-name">' + esc(p.nome) + '</h3><div class="lg-money"><div><span>Pagato</span><b>' + eur(num(p.pagato) + quota) + '</b></div><div><span>Stima</span><b class="pos">' + eur(stimaDi(p)) + '</b></div></div></div></div>';
      });
    });
    h += '</section><p id="empty" class="lg-emptyres" hidden>Nessun paio corrisponde ai filtri.</p>' +
      '<p class="lg-ospite-note">“Pagato” include la quota di spedizione (' + eur(quota) + ' a paio). Stima = ' + MOLT + ' × il prezzo pagato della scarpa (spedizione esclusa); è indicativa.</p>';
    root.innerHTML = h;
    $('#lg-logout').onclick = logout;
    var q = $('#q'), fs = $('#f-sesso'), ft = $('#f-taglia');
    function apply() {
      var t = q.value.trim().toLowerCase(), tot = 0;
      [1, 2, 3].forEach(function (o) {
        var vis = 0;
        $$('.lg-card[data-ord="' + o + '"]').forEach(function (c) {
          var d = c.dataset, ok = (!t || d.search.indexOf(t) !== -1) && (!fs.value || d.sesso === fs.value) && (!ft.value || d.taglia === ft.value);
          c.hidden = !ok; if (ok) vis++;
        });
        $('[data-ord-h="' + o + '"]').hidden = !vis; tot += vis;
      });
      $('#count').textContent = tot === n ? n + ' paia' : tot + ' di ' + n + ' paia';
      $('#empty').hidden = tot > 0;
    }
    [q, fs, ft].forEach(function (el) { el.addEventListener('input', apply); });
    apply();
  }

  function logout() {
    store('lg-pass', null);
    location.hash = '';
    location.reload();
  }

  /* =====================================================================
     Sincronizzazione
     ===================================================================== */
  function refresh(changedId) {
    if (!S.be) return Promise.resolve();
    if (changedId && S.allegatiFor === changedId) S.allegatiFor = null;
    if (S.syncing) { S.again = true; return S.syncP; }
    S.syncing = true;
    S.syncP = Promise.all([S.be.load(), S.be.registro({ limit: 200 })]).then(function (res) {
      var d = res[0]; S.reg = res[1];
      S.paia = d.paia.sort(sortById); S.imp = d.imp || {}; S.loaded = true; S.lastSync = new Date();
      S.assegnazioniAttive = !!d.assegnazioniAttive;
      updateBell();
      S.syncing = false;
      if (S.editing) { S.pendingRefresh = true; showSyncBadge(); return; }
      rerender();
    }).catch(function (e) {
      S.syncing = false;
      toast('Errore di sincronizzazione: ' + (e.message || e), true);
    }).then(function () {
      if (S.again) { S.again = false; return refresh(); }
    });
    return S.syncP;
  }

  function showSyncBadge() {
    var b = $('#lg-sync');
    if (!b) return;
    if (S.pendingRefresh) { b.textContent = 'Altri hanno fatto modifiche: verranno mostrate al salvataggio'; b.className = 'lg-sync warn'; return; }
    var t = S.lastSync ? S.lastSync.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : '';
    b.textContent = (DEMO ? 'Demo locale · ' : 'Sincronizzato · ') + t;
    b.className = 'lg-sync';
  }

  function savePaio(p, msg) {
    return S.be.savePaio(p).then(function () {
      S.be.notify({ id: p.id });
      toast(msg || 'Salvato');
      S.editing = false; S.pendingRefresh = false;
      return refresh();
    }).catch(function (e) { toast('Salvataggio non riuscito: ' + (e.message || e), true); throw e; });
  }

  /* =====================================================================
     Registro attività (scritto dal database, immodificabile)
     ===================================================================== */
  var CAMPI = {
    stato: 'Stato', vendita: 'Prezzo di vendita', canale: 'Dove venduta', data_vendita: 'Data vendita',
    data_spedizione: 'Data spedizione', data_consegna: 'Data consegna', modalita_consegna: 'Modalità di consegna', data_conclusione: 'Data chiusura', note: 'Note', nome: 'Modello',
    codice: 'Codice', sesso: 'Uomo/Donna', taglia: 'Taglia', listino: 'Listino', pagato: 'Pagato',
    condizione: 'Condizione', posizione: 'Dove si trova', pagamento_ricevuto: 'Pagamento ricevuto',
    data_pagamento: 'Data pagamento', commissioni: 'Commissioni', acquirente: 'Acquirente',
    tenuta_da: 'Tenuta da', data_tenuta: 'Data tenuta'
  };
  var SOLDI = ['vendita', 'listino', 'pagato', 'commissioni', 'costo_spedizione'];
  function valore(k, v) {
    if (v === null || v === undefined || v === '') return '—';
    if (k === 'stato') return LABEL[v] || v;
    if (k === 'tenuta_da') return nomeDi(v);
    if (SOLDI.indexOf(k) !== -1) return eur(v);
    if (/^data_/.test(k)) return dataIt(v);
    if (v === true) return 'sì'; if (v === false) return 'no';
    return String(v);
  }
  function descrivi(ev) {
    var d = ev.dettagli || {};
    switch (ev.tipo) {
      case 'modifica':
        var parti = [];
        if (d.stato) parti.push('<b>' + esc(valore('stato', d.stato[0])) + ' → ' + esc(valore('stato', d.stato[1])) + '</b>');
        Object.keys(d).forEach(function (k) {
          if (k === 'stato') return;
          parti.push(esc(CAMPI[k] || k) + ': ' + esc(valore(k, d[k][0])) + ' → ' + esc(valore(k, d[k][1])));
        });
        return parti.join(' · ');
      case 'file_aggiunto': return 'Caricato file <b>' + esc(d.nome || '') + '</b>';
      case 'file_eliminato': return 'Eliminato file <b>' + esc(d.nome || '') + '</b>';
      case 'nota': return '📝 ' + esc(d.testo || '');
      case 'impostazioni': return 'Impostazioni modificate (' + esc(d.chiave || '') + ')';
      case 'paio_aggiunto': return 'Paio aggiunto';
      case 'paio_eliminato': return 'Paio eliminato';
      default: return esc(ev.tipo);
    }
  }
  function quandoIt(t) {
    var d = new Date(t);
    return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  }
  function eventoHTML(ev, conPaio) {
    return '<li><div class="lg-ev-h"><b>' + esc(nomeDi(ev.chi)) + '</b>' + (conPaio && ev.paio_id ? ' · <a href="#/' + esc(ev.paio_id) + '">' + esc(ev.paio_id) + '</a>' : '') +
      '<time>' + esc(quandoIt(ev.quando)) + '</time></div><div class="lg-ev-d">' + descrivi(ev) + '</div></li>';
  }
  function nonViste() {
    if (!S.reg) return 0;
    var seen = num(store('lg-seen'));
    return S.reg.filter(function (e) { return e.id > seen && e.chi !== S.chi; }).length;
  }
  function updateBell() {
    var b = $('#lg-bell-n'); if (!b) return;
    var n = nonViste(); b.textContent = n > 99 ? '99+' : n; b.hidden = !n;
  }
  function apriAttivita() {
    var old = $('#lg-panel'); if (old) { old.remove(); return; }
    var el = document.createElement('div'); el.id = 'lg-panel'; el.className = 'lg-panel-wrap';
    var seen = num(store('lg-seen'));
    el.innerHTML = '<div class="lg-panel" role="dialog" aria-label="Attività"><div class="lg-panel-h"><h2>Attività</h2><button type="button" class="lg-link" id="lg-panel-x">Chiudi</button></div>' +
      (S.reg === null ? '<p class="lg-empty">Il registro attività non è ancora attivo sul database.</p>'
        : '<p class="lg-panel-s">Registro scritto dal database: nessuno può modificarlo o cancellarlo.</p><ul class="lg-ev">' +
          (S.reg.length ? S.reg.map(function (e) { return eventoHTML(e, true).replace('<li>', '<li class="' + (e.id > seen && e.chi !== S.chi ? 'new' : '') + '">'); }).join('') : '<li class="lg-empty">Nessuna attività.</li>') + '</ul>') +
      '</div>';
    document.body.appendChild(el);
    if (S.reg && S.reg.length) { store('lg-seen', String(S.reg[0].id)); updateBell(); }
    el.addEventListener('click', function (e) { if (e.target === el || e.target.id === 'lg-panel-x' || e.target.closest('.lg-ev a')) el.remove(); });
  }

  /* =====================================================================
     Router
     ===================================================================== */
  function currentId() {
    var m = location.hash.match(/^#\/?([A-Za-z]+-\d+)/);
    return m ? m[1].toUpperCase() : null;
  }
  function route() {
    chiudiGuida();
    S.editing = false; S.pendingRefresh = false;
    rerender();
    window.scrollTo(0, 0);
  }
  function rerender() {
    if (!S.loaded) return;
    var id = currentId();
    if (id && byId(id)) renderDetail(byId(id)); else renderList();
    showSyncBadge();
  }

  function topbar() {
    return '<div class="lg-topbar"><span id="lg-sync" class="lg-sync"></span>' +
      '<span class="lg-topbar-r"><button type="button" class="lg-help" id="lg-help" title="Guida" aria-label="Guida">?</button><button type="button" class="lg-bell" id="lg-bell" title="Attività">🔔 Attività <span id="lg-bell-n" hidden></span></button>' +
      '<button type="button" class="lg-link" id="lg-chi" title="Cambia utente">' + esc(nomeDi(S.chi).split(' ')[0]) + '</button>' +
      '<button type="button" class="lg-link" id="lg-refresh">Aggiorna</button>' +
      '<button type="button" class="lg-link" id="lg-logout">Esci</button></span></div>';
  }
  function bindTopbar() {
    var r = $('#lg-refresh'); if (r) r.onclick = function () { refresh().then(function () { toast('Aggiornato'); }); };
    var l = $('#lg-logout'); if (l) l.onclick = logout;
    var b = $('#lg-bell'); if (b) b.onclick = apriAttivita;
    var hq = $('#lg-help'); if (hq) hq.onclick = function () { avviaGuida(); };
    invitoGuida();
    var c = $('#lg-chi'); if (c) c.onclick = function () { if (confirm('Cambiare utente su questo dispositivo?')) { store('lg-chi', null); location.reload(); } };
    updateBell();
  }


  /* =====================================================================
     Guida interattiva (tasto ?): evidenzia gli elementi veri della pagina
     ===================================================================== */
  var GUIDA_LISTA = [
    { t: 'Benvenuto 👋', d: 'In un minuto ti mostro come funziona. Usa Avanti, oppure le frecce della tastiera.' },
    { s: '#lg-bell', t: 'Attività', d: 'Tutto quello che succede, con nome e ora. Il numero rosso sono le novità fatte dagli altri.' },
    { s: '.lg-kpis', t: 'Numeri chiave', d: 'Speso, paia da vendere, incassato e guadagno. Si aggiornano da soli.' },
    { s: '.lg-pipe', t: 'Filtra per stato', d: 'Tocca uno stato per vedere solo quelle paia. Tocca “Tutte” per tornare all’elenco completo.' },
    { s: '#q', t: 'Cerca', d: 'Scrivi un ID (es. GG-012), un modello o una taglia.' },
    { s: '.lg-card:not([hidden])', t: 'Apri una scarpa', d: 'Tocca la scheda per registrare vendita, spedizione e chiusura.' },
    { s: '.lg-bil2', t: 'Bilancio', d: 'Prima Benedetto rientra del capitale (meno il 5% di Gianluigi), poi l’utile si divide a metà. Sotto trovi la simulazione.' },
    { s: '#lg-chi', t: 'Il tuo nome', d: 'Ogni modifica è firmata con questo nome. Toccalo per cambiare utente.' },
    { s: '#lg-logout', t: 'Esci', d: 'Su un computer condiviso premi Esci quando hai finito.' }
  ];
  var GUIDA_DETTAGLIO = [
    { s: '.lg-steps', t: 'A che punto è', d: 'Disponibile → Venduto → Spedito → Concluso. Tocca un passo per spostarti, anche indietro.' },
    { s: '.lg-next', t: 'Prossimo passo', d: 'Il riquadro colorato ti dice cosa fare adesso: compila solo i campi che vedi.' },
    { s: '#f-vendita', t: 'Prezzo di vendita', d: 'L’unico campo obbligatorio quando vendi.' },
    { s: '.lg-next .lg-stepup', t: 'Screenshot della vendita', d: 'Carica la foto della chat o dell’accordo. Puoi anche trascinarla o incollarla.' },
    { s: '.lg-next button[type=submit]', t: 'Salva e avanza', d: 'Salva i dati e porta la scarpa al passo successivo. Tutti lo vedono subito.' },
    { s: '.lg-keep', t: 'La tiene uno di voi?', d: 'Tocca il nome di chi la tiene: la paga al costo reale, senza 5%, e il bilancio si aggiorna da solo.' },
    { s: '.lg-back-step', t: 'Hai sbagliato?', d: 'Torna al passo precedente. Le date dei passi annullati vengono tolte, il resto resta.' },
    { s: '.lg-done-i[data-passo=venduto] .lg-stepfiles', t: 'Screenshot della vendita', d: 'Qui restano gli screenshot caricati: tocca per aprirli, o aggiungine altri.' },
    { s: '.lg-hist', t: 'Storico', d: 'Chi ha fatto cosa e quando. Nessuno può modificarlo o cancellarlo; puoi aggiungere una nota.' },
    { s: '.lg-back', t: 'Torna all’elenco', d: 'Per tornare a tutte le paia. Con ‹ e › passi alla scarpa precedente o successiva.' }
  ];

  var guidaAttiva = null;
  function avviaGuida() {
    chiudiGuida();
    var passi = (currentId() ? GUIDA_DETTAGLIO : GUIDA_LISTA).filter(function (g) {
      if (!g.s) return true;
      var el = $(g.s); return el && el.offsetParent !== null;
    });
    store('lg-guida-vista', '1');
    var inv = $('#lg-invito'); if (inv) inv.remove();
    var spot = document.createElement('div'); spot.className = 'lg-spot';
    var tip = document.createElement('div'); tip.className = 'lg-tip'; tip.setAttribute('role', 'dialog');
    var blocco = document.createElement('div'); blocco.className = 'lg-tour-block';
    document.body.appendChild(blocco); document.body.appendChild(spot); document.body.appendChild(tip);
    var i = 0;
    var corrente = null, raf = 0;
    function posiziona() {
      raf = 0;
      if (!guidaAttiva || !corrente) return;
      var r = corrente.getBoundingClientRect(), pad = 8, vw = window.innerWidth, vh = window.innerHeight;
      // il riquadro resta dentro lo schermo anche per elementi molto alti
      var top = Math.max(6, r.top - pad), bottom = Math.min(vh - 6, r.bottom + pad);
      var left = Math.max(6, r.left - pad), right = Math.min(vw - 6, r.right + pad);
      spot.style.cssText = 'left:' + left + 'px;top:' + top + 'px;width:' + Math.max(0, right - left) + 'px;height:' + Math.max(0, bottom - top) + 'px';
      var tw = Math.min(340, vw - 24), th = tip.offsetHeight || 170;
      var tl = Math.min(Math.max(12, (left + right) / 2 - tw / 2), vw - tw - 12);
      var tt;
      if (bottom + 14 + th <= vh - 8) tt = bottom + 14;            // sotto
      else if (top - 14 - th >= 8) tt = top - 14 - th;             // sopra
      else tt = vh - th - 12;                                      // in basso, sopra l'elemento
      tip.style.cssText = 'width:' + tw + 'px;left:' + tl + 'px;top:' + tt + 'px';
    }
    function pianifica() { if (!raf) raf = requestAnimationFrame(posiziona); }
    function mostra() {
      var g = passi[i];
      corrente = g.s ? $(g.s) : null;
      tip.innerHTML = '<div class="lg-tip-n">' + (i + 1) + ' di ' + passi.length + '</div><h4>' + esc(g.t) + '</h4><p>' + esc(g.d) + '</p>' +
        '<div class="lg-tip-f"><button type="button" class="lg-link" data-g="x">Chiudi</button><span>' +
        (i > 0 ? '<button type="button" class="lg-btn" data-g="p">Indietro</button>' : '') +
        '<button type="button" class="lg-btn primary" data-g="n">' + (i === passi.length - 1 ? 'Fine' : 'Avanti') + '</button></span></div>';
      if (!corrente) {
        spot.style.cssText = 'left:50%;top:50%;width:0;height:0';
        tip.classList.add('center'); tip.style.cssText = ''; return;
      }
      tip.classList.remove('center');
      var r = corrente.getBoundingClientRect();
      var alto = r.height > window.innerHeight * 0.6;
      corrente.scrollIntoView({ block: alto ? 'start' : 'center', behavior: 'auto' });
      if (alto) window.scrollBy(0, -80);
      posiziona(); setTimeout(posiziona, 120);
    }
    function vai(d) { i += d; if (i < 0) i = 0; if (i >= passi.length) return chiudiGuida(); mostra(); }
    tip.addEventListener('click', function (e) {
      var a = e.target.getAttribute && e.target.getAttribute('data-g');
      if (a === 'n') vai(1); else if (a === 'p') vai(-1); else if (a === 'x') chiudiGuida();
    });
    blocco.addEventListener('click', function () { chiudiGuida(); });
    function tasti(e) {
      if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); vai(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); vai(-1); }
      else if (e.key === 'Escape') chiudiGuida();
    }
    document.addEventListener('keydown', tasti, true);
    window.addEventListener('resize', pianifica);
    window.addEventListener('scroll', pianifica, { passive: true });
    guidaAttiva = { spot: spot, tip: tip, blocco: blocco, off: function () { document.removeEventListener('keydown', tasti, true); window.removeEventListener('resize', pianifica); window.removeEventListener('scroll', pianifica); } };
    mostra();
  }
  function chiudiGuida() {
    if (!guidaAttiva) return;
    guidaAttiva.off(); guidaAttiva.spot.remove(); guidaAttiva.tip.remove(); guidaAttiva.blocco.remove();
    guidaAttiva = null;
  }
  function invitoGuida() {
    if (store('lg-guida-vista') || $('#lg-invito') || !$('#lg-help')) return;
    var d = document.createElement('div'); d.id = 'lg-invito'; d.className = 'lg-invito';
    d.innerHTML = '<b>Prima volta qui?</b> Tocca <span>?</span> per una guida di 1 minuto. <button type="button" class="lg-link">Non ora</button>';
    var help = $('#lg-help'); help.parentNode.style.position = 'relative'; help.parentNode.appendChild(d);
    $('button', d).onclick = function () { store('lg-guida-vista', '1'); d.remove(); };
  }

  /* =====================================================================
     LISTA
     ===================================================================== */
  function badgeAssegnazione(assegnazione) {
    if (assegnazione === 'nessuno') return '';
    var nome = ASSEGNAZIONI.find(function (a) { return a.key === assegnazione; }).label;
    return '<span class="lg-assignment-badge" role="img" aria-label="In vendita da ' + nome + '" title="In vendita da ' + nome + '">' +
      (assegnazione !== 'benny' ? '<span class="lg-assignment-a" aria-hidden="true">A</span>' : '') +
      (assegnazione !== 'andrea' ? '<span class="lg-assignment-b" aria-hidden="true">B</span>' : '') + '</span>';
  }

  function selectAssegnazione(p, assegnazione) {
    if (!S.assegnazioniAttive) return '';
    var pending = S.assegnazioniInCorso.get(p.id);
    return '<label class="lg-assignment-control"><span>In vendita da</span>' +
      '<select aria-label="In vendita da, paio ' + esc(p.id) + '"' + (pending ? ' disabled aria-busy="true"' : '') + '>' +
      ASSEGNAZIONI.map(function (a) {
        return '<option value="' + a.key + '"' + ((pending || assegnazione) === a.key ? ' selected' : '') + '>' + a.label + '</option>';
      }).join('') + '</select></label>';
  }

  function renderList() {
    var paia = S.paia, imp = S.imp;
    var tot = { costo: 0, listino: 0, incassato: 0, daInc: 0, margine: 0, magListino: 0, vendute: 0, quotaBenny: 0, quotaBennyIncassata: 0 };
    var count = {}, taglie = {}, assegnati = { andrea: 0, benny: 0, entrambi: 0, nessuno: 0 };
    paia.forEach(function (p) {
      var c = calc(p, paia, imp);
      tot.costo += c.costo; tot.listino += num(p.listino);
      if (c.venduta) {
        tot.vendute++;
        tot.margine += c.margine;
        tot.quotaBenny += c.quotaBenny;
        if (c.incassato) {
          tot.incassato += c.netto;
          tot.quotaBennyIncassata += c.quotaBenny;
        } else tot.daInc += c.netto;
      }
      else if (p.stato !== 'tenuta') tot.magListino += num(p.listino);
      count[p.stato] = (count[p.stato] || 0) + 1;
      taglie[p.taglia] = 1;
      assegnati[p.assegnazione || 'nessuno']++;
    });
    var keep = paiaTenute(paia, imp);
    var recupero = tot.costo ? 100 * tot.incassato / tot.costo : 0;
    var acq = imp.acquisto || {};

    var h = topbar();
    h += '<header class="lg-head"><h1>Logistica</h1><p class="lg-sub">' + paia.length + ' paia Golden Goose acquistate il ' + esc(dataIt(acq.data)) + '. Clicca un paio per vedere e modificare tutti i dettagli.</p></header>';

    h += '<section class="lg-kpis">' +
      kpi('Speso', eur(tot.costo), paia.length + ' paia, spedizione inclusa') +
      kpi('Da vendere', (paia.length - tot.vendute - keep.tot) + ' <em>paia</em>', 'Valore di listino ' + eur(tot.magListino) + (keep.tot ? ' · ' + keep.tot + ' tenute dai soci' : '')) +
      kpi('Incassato', eur(tot.incassato), tot.daInc > 0 ? 'Ancora da incassare ' + eur(tot.daInc) : (tot.vendute === 1 ? '1 paio venduto' : tot.vendute + ' paia vendute')) +
      '<div class="lg-kpi"><span class="lg-kpi-l">Guadagno netto</span><b class="' + (tot.margine < 0 ? 'neg' : tot.margine > 0 ? 'pos' : '') + '">' + eur(tot.margine) + '</b>' +
      '<div class="lg-bar"><i style="width:' + Math.min(100, recupero) + '%"></i></div><small>Recuperato ' + pct(recupero) + " dell'investimento</small>" +
      '<small>Quota maturata da Benny · ' + eur(tot.quotaBenny) + '</small></div>' +
      '</section>';

    h += '<nav class="lg-pipe" aria-label="Filtra per stato"><button type="button" class="lg-chip' + (S.stato ? '' : ' on') + '" data-stato=""><span class="lg-chip-n">' + paia.length + '</span><span class="lg-chip-l">Tutte</span></button>';
    STATI.forEach(function (s) {
      h += '<button type="button" class="lg-chip s-' + s.key + (S.stato === s.key ? ' on' : '') + '" data-stato="' + s.key + '" title="' + esc(s.key === 'spedito' ? 'Spedito o consegnato a mano' : s.desc) + '"><span class="lg-chip-n">' + (count[s.key] || 0) + '</span><span class="lg-chip-l"><i class="lg-dot"></i>' + (s.key === 'spedito' ? 'Spedito / a mano' : s.label) + '</span></button>';
    });
    h += '<button type="button" class="lg-chip s-tenuta' + (S.stato === 'tenuta' ? ' on' : '') + '" data-stato="tenuta" title="Paia tenute dai soci"><span class="lg-chip-n">' + (count.tenuta || 0) + '</span><span class="lg-chip-l"><i class="lg-dot"></i>Tenute</span></button>';
    h += '</nav>';

    var tg = Object.keys(taglie).map(Number).sort(function (a, b) { return a - b; });
    h += '<section class="lg-tools">' +
      '<input id="q" type="search" placeholder="Cerca per ID, modello, codice, acquirente…" aria-label="Cerca" value="' + esc(filters.q || '') + '">' +
      '<select id="f-sesso" aria-label="Uomo o donna"><option value="">Uomo e donna</option><option>Uomo</option><option>Donna</option></select>' +
      '<select id="f-taglia" aria-label="Taglia"><option value="">Tutte le taglie</option>' + tg.map(function (t) { return '<option value="' + t + '">Taglia ' + t + '</option>'; }).join('') + '</select>' +
      '<select id="f-sort" aria-label="Ordina"><option value="id">Ordina: ID</option><option value="taglia">Ordina: taglia</option><option value="nome">Ordina: modello</option><option value="stato">Ordina: stato</option><option value="listino-desc">Ordina: listino più alto</option><option value="vendita-desc">Ordina: venduto a di più</option><option value="margine-desc">Ordina: guadagno più alto</option></select>' +
      '<button type="button" id="csv" class="lg-btn">Esporta CSV</button>' +
      '</section>';

    if (S.assegnazioniAttive) {
      h += '<nav class="lg-assignment-filters" aria-labelledby="lg-assignment-title">' +
        '<h2 id="lg-assignment-title">Venditori</h2><div>' +
        [{ key: '', filtro: 'Tutte' }].concat(ASSEGNAZIONI.slice(1), ASSEGNAZIONI[0]).map(function (a) {
          return '<button type="button" data-assegnazione="' + a.key + '" aria-pressed="' + (S.filtroAssegnazione === a.key) + '">' +
            '<span>' + a.filtro + '</span> <b>' + (a.key ? assegnati[a.key] : paia.length) + '</b></button>';
        }).join('') + '</div></nav>';
    } else if (!DEMO && paia.length) {
      h += '<p class="lg-ferr lg-assignment-notice">Per attivare le assegnazioni, applica la migrazione delle paia in Supabase.</p>';
    }

    h += '<div class="lg-countbar"><span id="count" aria-live="polite"></span><button type="button" id="reset" class="lg-link" hidden>Azzera filtri</button></div>';

    h += '<section id="list" class="lg-cards">';
    paia.forEach(function (p) {
      var c = calc(p, paia, imp), assegnazione = p.assegnazione || 'nessuno';
      h += '<article class="lg-card s-' + esc(p.stato) + '" data-ord="' + ordineDi(p.id) + '" data-id="' + esc(p.id) + '" data-sesso="' + esc(p.sesso) + '" data-stato="' + esc(p.stato) + '" data-taglia="' + esc(p.taglia) + '"' +
        ' data-listino="' + num(p.listino) + '" data-vendita="' + c.vendita + '" data-margine="' + (c.venduta ? c.margine : -99999) + '" data-nome="' + esc(p.nome) + '"' +
        ' data-assegnazione="' + assegnazione + '"' +
        ' data-search="' + esc([p.id, p.codice, p.nome, p.sesso, p.acquirente, p.canale, p.tracking, p.note].join(' ').toLowerCase()) + '">' +
        '<a class="lg-card-link" href="#/' + esc(p.id) + '">' +
        '<div class="lg-ph"><img src="' + foto(p) + '" alt="' + esc(p.nome) + '" loading="lazy" width="1200" height="900"><span class="lg-status s-' + esc(p.stato) + '"><i class="lg-dot"></i>' + esc(etichettaStato(p)) + '</span>' + badgeAssegnazione(assegnazione) + '</div>' +
        '<div class="lg-cb"><div class="lg-cb-top"><span class="lg-id">' + esc(p.id) + '</span><span class="lg-tg"><small>' + esc(p.sesso) + '</small> Tg <b>' + esc(p.taglia) + '</b></span></div>' +
        '<h3 class="lg-name">' + esc(p.nome) + '</h3><div class="lg-money">' +
        (c.venduta
          ? '<div><span>Venduta a</span><b>' + eur(c.vendita) + '</b></div><div><span>Guadagno</span><b class="' + (c.margine < 0 ? 'neg' : 'pos') + '">' + (c.margine > 0 ? '+' : '') + eur(c.margine) + '</b></div>'
          : '<div><span>Costo</span><b>' + eur(c.costo) + '</b></div><div><span>Listino</span><b>' + eur(p.listino) + '</b></div>') +
        '</div>' + (p.acquirente ? '<p class="lg-buyer">Acquirente: <b>' + esc(p.acquirente) + '</b></p>' : '') + '</div></a>' +
        selectAssegnazione(p, assegnazione) + '</article>';
    });
    h += '</section><p id="empty" class="lg-emptyres" hidden>Nessun paio corrisponde ai filtri.</p>';

    var quotaBennySimulata = QUOTA_BENNY * paia.filter(function (p) {
      return p.stato !== 'tenuta' && p.modalita_consegna !== A_MANO;
    }).length;
    h += bilancioHTML(paia, imp, tot.incassato, tot.quotaBennyIncassata);
    root.innerHTML = h;
    bindTopbar();
    bindList();
    bindBilancio(paia.length - keep.tot, imp, keep, quotaBennySimulata);
  }

  function kpi(l, v, s) { return '<div class="lg-kpi"><span class="lg-kpi-l">' + l + '</span><b>' + v + '</b><small>' + s + '</small></div>'; }

  function bindList() {
    var q = $('#q'), fs = $('#f-sesso'), ft = $('#f-taglia'), so = $('#f-sort'), list = $('#list'), count = $('#count'), empty = $('#empty'), reset = $('#reset');
    fs.value = filters.s || ''; ft.value = filters.t || ''; so.value = filters.so || 'id';
    var cards = $$('.lg-card', list), assignmentFilters = $$('.lg-assignment-filters button');
    var heads = [1, 2, 3].map(function (n) {
      var tot = cards.filter(function (c) { return c.dataset.ord === String(n); }).length;
      var el = document.createElement('div'); el.className = 'lg-ord-h'; el.dataset.ordH = n;
      el.innerHTML = '<b>Ordine ' + n + '</b><span></span>'; el.dataset.tot = tot;
      return el;
    });
    function cmp(a, b) {
      var A = a.dataset, B = b.dataset;
      switch (so.value) {
        case 'taglia': return num(A.taglia) - num(B.taglia) || A.id.localeCompare(B.id);
        case 'nome': return A.nome.localeCompare(B.nome) || num(A.taglia) - num(B.taglia);
        case 'listino-desc': return num(B.listino) - num(A.listino);
        case 'vendita-desc': return num(B.vendita) - num(A.vendita);
        case 'margine-desc': return num(B.margine) - num(A.margine);
        case 'stato': return ORDER_ALL.indexOf(A.stato) - ORDER_ALL.indexOf(B.stato) || A.id.localeCompare(B.id);
        default: return A.id.localeCompare(B.id, undefined, { numeric: true });
      }
    }
    function apply() {
      var term = q.value.trim().toLowerCase(), n = 0;
      var assignment = S.assegnazioniAttive ? S.filtroAssegnazione : '';
      var sorted = cards.slice().sort(cmp);
      heads.forEach(function (hd, i) {
        var ord = String(i + 1), vis = 0;
        list.appendChild(hd);
        sorted.forEach(function (c) {
          if (c.dataset.ord !== ord) return;
          var d = c.dataset;
          var ok = (!term || d.search.indexOf(term) !== -1) && (!fs.value || d.sesso === fs.value) && (!ft.value || d.taglia === ft.value) && (!S.stato || d.stato === S.stato) && (!assignment || d.assegnazione === assignment);
          c.hidden = !ok; if (ok) { n++; vis++; } list.appendChild(c);
        });
        hd.hidden = !vis;
        $('span', hd).textContent = vis === +hd.dataset.tot ? vis + ' paia' : vis + ' di ' + hd.dataset.tot + ' paia';
      });
      var f = term || fs.value || ft.value || S.stato || assignment;
      count.textContent = f ? n + ' di ' + cards.length + ' paia' : cards.length + ' paia';
      reset.hidden = !f; empty.hidden = n > 0;
      assignmentFilters.forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.assegnazione === assignment); });
      filters = { q: q.value, s: fs.value, t: ft.value, so: so.value, st: S.stato, a: S.filtroAssegnazione };
      store('lg-filters', JSON.stringify(filters));
    }
    $$('.lg-chip').forEach(function (c) {
      c.addEventListener('click', function () {
        S.stato = c.dataset.stato === S.stato ? '' : c.dataset.stato;
        $$('.lg-chip').forEach(function (x) { x.classList.toggle('on', x.dataset.stato === S.stato); });
        apply();
      });
    });
    assignmentFilters.forEach(function (b) {
      b.addEventListener('click', function () { S.filtroAssegnazione = b.dataset.assegnazione; apply(); });
    });
    list.addEventListener('change', function (e) {
      var field = e.target;
      if (field.matches('.lg-assignment-control select')) assegnaDaGriglia(field);
    });
    [q, fs, ft, so].forEach(function (el) { el.addEventListener('input', apply); });
    reset.addEventListener('click', function () { q.value = ''; fs.value = ''; ft.value = ''; S.stato = ''; S.filtroAssegnazione = ''; $$('.lg-chip').forEach(function (x) { x.classList.toggle('on', x.dataset.stato === ''); }); apply(); });
    $('#csv').addEventListener('click', function () { exportCSV(cards.filter(function (c) { return !c.hidden; }).map(function (c) { return c.dataset.id; })); });
    apply();
  }

  function assegnaDaGriglia(field) {
    var id = field.closest('.lg-card').dataset.id, value = field.value;
    if (S.assegnazioniInCorso.has(id)) return;
    var restoreFocus = document.activeElement === field;
    S.assegnazioniInCorso.set(id, value);
    field.disabled = true;
    field.setAttribute('aria-busy', 'true');
    S.be.assegnaPaio(id, value).then(function () {
      S.be.notify({ id: id });
      toast('Assegnazione aggiornata per ' + id);
    }).catch(function (e) {
      toast('Assegnazione non salvata: ' + (e.message || e), true);
    }).then(function () {
      return refresh();
    }).then(function () {
      S.assegnazioniInCorso.delete(id);
      var card = $$('.lg-card', root).find(function (c) { return c.dataset.id === id; });
      var select = card && $('.lg-assignment-control select', card);
      if (!select) return;
      select.value = card.dataset.assegnazione;
      select.disabled = false;
      select.removeAttribute('aria-busy');
      if (restoreFocus && !card.hidden && document.activeElement === document.body) select.focus({ preventScroll: true });
    });
  }

  function exportCSV(ids) {
    var cols = ['id', 'codice', 'nome', 'sesso', 'taglia', 'listino', 'pagato', 'costo_reale', 'stato', 'vendita', 'commissioni', 'costo_spedizione', 'margine', 'canale', 'acquirente', 'contatto', 'metodo_pagamento', 'pagamento_ricevuto', 'data_vendita', 'data_spedizione', 'data_consegna', 'data_conclusione', 'corriere', 'tracking', 'posizione', 'note', 'modalita_consegna', 'quota_benny'];
    var lines = [cols.join(';')];
    ids.forEach(function (id) {
      var p = byId(id), c = calc(p, S.paia, S.imp);
      var row = cols.map(function (k) {
        var v = k === 'costo_reale' ? n2(c.costo) : k === 'margine' ? (c.venduta ? n2(c.margine) : '') : k === 'quota_benny' ? (c.venduta ? n2(c.quotaBenny) : '') : p[k];
        if (v === true) v = 'sì'; if (v === false || v == null) v = '';
        v = String(v).replace(/"/g, '""');
        return /[;"\n]/.test(v) ? '"' + v + '"' : v;
      });
      lines.push(row.join(';'));
    });
    var blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'logistica-' + oggi() + '.csv'; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  /* ---------------- Bilancio ---------------- */
  // Regole: fee% a Gianluigi solo sulle vendite esterne; i paia tenuti dai soci valgono il loro costo reale
  // (Andrea e Gianluigi lo versano, per Benedetto è capitale rientrato in scarpe); poi utile 50/50.
  function ripartisci(incassato, feeP, cap, keep, quotaBenny) {
    keep = keep || { andrea: 0, benedetto: 0, gianluigi: 0 };
    var f = feeP / 100, fee = incassato * f;
    var versati = (keep.andrea || 0) + (keep.gianluigi || 0);
    var capCash = Math.max(0, cap - (keep.benedetto || 0));
    var dopo = Math.max(0, incassato - fee + versati - quotaBenny);
    var rimb = Math.min(dopo, capCash), utile = Math.max(0, dopo - capCash), half = utile / 2;
    var be = Math.max(0, capCash + quotaBenny - versati) / (1 - f);
    return {
      incassato: incassato, fee: fee, rimb: rimb, utile: utile, half: half, keep: keep, versati: versati,
      andrea: half - (keep.andrea || 0), benny: quotaBenny + rimb + half, quotaBenny: quotaBenny, gianluigi: fee - (keep.gianluigi || 0),
      bennyScarpe: keep.benedetto || 0,
      breakEven: be, mancano: Math.max(0, be - incassato),
      pctCap: cap ? Math.min(100, 100 * (rimb + (keep.benedetto || 0)) / cap) : 0, raggiunto: dopo >= capCash
    };
  }

  function bilancioVista(r, so, cap, feeP, prefisso) {
    var A = esc(so.andrea || 'Socio A'), B = esc(so.benedetto || 'Socio B'), G = esc(so.gianluigi || 'Commerciale');
    var k = r.keep, n = k.n || {};
    var paiaTxt = function (q) { return q === 1 ? '1 paio' : q + ' paia'; };
    var noteKeep = [];
    if (k.benedetto) noteKeep.push(B.split(' ')[0] + ' tiene ' + paiaTxt(n.benedetto) + ': ' + eur(k.benedetto) + ' di capitale rientrano in scarpe');
    if (r.versati) noteKeep.push('per i paia tenuti ' + [k.andrea ? A.split(' ')[0] + ' versa ' + eur(k.andrea) : '', k.gianluigi ? G.split(' ')[0] + ' versa ' + eur(k.gianluigi) : ''].filter(Boolean).join(' e '));
    var rientrato = r.rimb + r.bennyScarpe;
    var netto = function (v) { return v < 0 ? '<span class="neg">' + eur(v) + '</span>' : eur(v); };
    return '' +
      // Fase 1
      '<div class="lg-phase ' + (r.raggiunto ? 'ok' : 'on') + '">' +
      '  <div class="lg-phase-h"><span class="lg-phase-n">1</span><div><b>' + B + ' rientra del capitale</b><small>Le vendite (meno il ' + feeP + '% di ' + G + ') e i paia tenuti dai soci rimborsano ' + B + ' fino a ' + eur(cap) + '</small></div>' +
      '  <span class="lg-phase-v">' + eur(rientrato) + ' <small>/ ' + eur(cap) + '</small></span></div>' +
      '  <div class="lg-pbar"><i class="b" style="width:' + r.pctCap + '%"></i></div>' +
      '  <p class="lg-phase-s">' + (r.raggiunto ? '✓ Break-even raggiunto: capitale interamente restituito.' : 'Mancano <b>' + eur(r.mancano) + '</b> di vendite per arrivare al break-even.') + '</p>' +
      (noteKeep.length ? '  <p class="lg-phase-s lg-keepnote">Paia tenuti: ' + noteKeep.join(' · ') + ' (al costo reale, senza ' + feeP + '%).</p>' : '') +
      '</div>' +
      // Fase 2
      '<div class="lg-phase ' + (r.raggiunto ? 'on' : 'off') + '">' +
      '  <div class="lg-phase-h"><span class="lg-phase-n">2</span><div><b>Utile diviso a metà</b><small>Dopo il break-even ogni euro (meno il ' + feeP + '%) va metà ad Andrea e metà a ' + B + '</small></div>' +
      '  <span class="lg-phase-v">' + eur(r.utile) + '</span></div>' +
      '  <div class="lg-split2"><div class="a"><span>' + A + '</span><b>' + eur(r.half) + '</b></div><div class="b"><span>' + B + '</span><b>' + eur(r.half) + '</b></div></div>' +
      '  <p class="lg-phase-s">' + (r.raggiunto ? 'In corso.' : 'Si sblocca dopo il break-even.') + '</p>' +
      '</div>' +
      // Totali
      '<div class="lg-tot3">' +
      '  <div class="a"><span>' + A + '</span><b>' + netto(r.andrea) + '</b><small>' + (k.andrea ? eur(r.half) + ' utile − ' + eur(k.andrea) + ' per ' + paiaTxt(n.andrea) + ' tenut' + (n.andrea === 1 ? 'o' : 'i') : '50% dell\'utile') + '</small></div>' +
      '  <div class="b"><span>' + B + '</span><b>' + eur(r.benny) + '</b><small>' + eur(r.rimb) + ' capitale + ' + eur(r.half) + ' utile + ' + eur(r.quotaBenny) + ' quota spedizioni' + (k.benedetto ? ' · + ' + paiaTxt(n.benedetto) + ' in scarpe (' + eur(k.benedetto) + ')' : '') + '</small></div>' +
      '  <div class="g"><span>' + G + '</span><b>' + netto(r.gianluigi) + '</b><small>' + feeP + '% di ' + eur(r.incassato) + (k.gianluigi ? ' − ' + eur(k.gianluigi) + ' per ' + paiaTxt(n.gianluigi) + ' tenut' + (n.gianluigi === 1 ? 'o' : 'i') : '') + '</small></div>' +
      '</div>';
  }

  function bilancioHTML(paia, imp, incassato, quotaBenny) {
    var b = imp.bilancio || { fee_percentuale: 5, soci: {} }, so = b.soci || {};
    var feeP = num(b.fee_percentuale), cap = num((imp.acquisto || {}).totale);
    var keep = paiaTenute(paia, imp), vendibili = paia.length - keep.tot;
    var r = ripartisci(incassato, feeP, cap, keep, quotaBenny);
    return '<section class="lg-section lg-bil2">' +
      '<header class="lg-bil2-h"><h2>Bilancio</h2><p class="lg-sub">Incassato dalle vendite: <b>' + eur(incassato) + '</b>. Quota Benny sulle vendite incassate: <b>' + eur(quotaBenny) + '</b>.</p></header>' +
      '<div class="lg-bil2-now">' + bilancioVista(r, so, cap, feeP, 'now-') + '</div>' +
      '<div class="lg-sim2"><div class="lg-sim2-h"><h3>Simulazione</h3><label>Se vendo le ' + vendibili + ' paia non tenute a una media di ' +
      '<span class="lg-eur"><span>€</span><input id="sim-p" type="number" min="0" step="10" value="' + esc(store('lg-sim') || 200) + '" inputmode="numeric" aria-label="Prezzo medio a paio"></span> a paio' +
      ' <span class="lg-sim2-tot">= <b id="sim-tot"></b> incassati</span></label></div>' +
      '<p class="lg-sub">La simulazione ipotizza la spedizione per le paia senza modalità di consegna.</p><div id="sim-box">' + bilancioVista(r, so, cap, feeP, 'sim-') + '</div></div>' +
      '</section>';
  }

  function bindBilancio(n, imp, keep, quotaBenny) {
    var inp = $('#sim-p'), box = $('#sim-box'); if (!inp || !box) return;
    var b = imp.bilancio || { fee_percentuale: 5 }, so = b.soci || {}, feeP = num(b.fee_percentuale), cap = num((imp.acquisto || {}).totale);
    function calcSim() {
      var tot = n * Math.max(0, num(inp.value));
      $('#sim-tot').textContent = eur(tot);
      box.innerHTML = bilancioVista(ripartisci(tot, feeP, cap, keep, quotaBenny), so, cap, feeP, 'sim-');
      store('lg-sim', inp.value);
    }
    inp.addEventListener('input', calcSim); calcSim();
  }

  /* =====================================================================
     DETTAGLIO — minimal, guidato passo per passo
     ===================================================================== */
  function kv(label, value, cls) {
    if (value === '' || value == null) return '';
    return '<div' + (cls ? ' class="' + cls + '"' : '') + '><dt>' + label + '</dt><dd>' + value + '</dd></div>';
  }

  // Cosa si compila per arrivare a ogni stato
  var PASSI = {
    venduto: {
      quando: 'Quando hai venduto la scarpa.',
      campi: [
        ['vendita', 'Prezzo di vendita (€)', 'number', { req: true }],
        ['canale', 'Dove l\'hai venduta', 'text', { list: 'dl-canali' }],
        ['data_vendita', 'Data di vendita', 'date', { def: 'oggi' }]
      ],
      upload: 'Carica lo screenshot della vendita',
      file: 'lo screenshot della vendita'
    },
    spedito: {
      quando: 'Quando hai spedito la scarpa o l’hai consegnata a mano.',
      campi: [
        ['modalita_consegna', 'Modalità di consegna', 'select', { options: [SPEDIZIONE, A_MANO] }],
        ['data_spedizione', 'Data di spedizione', 'date', { def: 'oggi', sped: true }],
        ['data_consegna', 'Data di consegna a mano', 'date', { def: 'oggi', mano: true }]
      ],
      file: 'eventuali documenti di spedizione'
    },
    concluso: {
      quando: 'Quando l\'acquirente l\'ha ricevuta e la vendita è chiusa.',
      campi: [['data_conclusione', 'Data di chiusura', 'date', { def: 'oggi' }]],
      file: 'eventuali documenti finali'
    }
  };

  function campo(c, p, prefill) {
    var name = c[0], label = c[1], type = c[2], o = c[3] || {};
    var v = p[name];
    if ((v == null || v === '') && prefill && o.def === 'oggi') v = oggi();
    if (v == null) v = '';
    var id = 'f-' + name, cls = 'lg-f' + (o.sped ? ' sped' : '') + (o.mano ? ' mano' : '') + (o.req ? ' req' : '');
    if (type === 'checkbox') return '<label class="lg-f lg-f-check' + (o.req ? ' req' : '') + '"><input type="checkbox" id="' + id + '" name="' + name + '"' + (v ? ' checked' : '') + '><span>' + label + '</span></label>';
    var input;
    if (type === 'select') input = '<select id="' + id + '" name="' + name + '">' + o.options.map(function (x) { return '<option value="' + esc(x) + '"' + (x === v ? ' selected' : '') + '>' + esc(x === A_MANO ? 'Consegna a mano' : x) + '</option>'; }).join('') + '</select>';
    else input = '<input id="' + id + '" name="' + name + '" type="' + type + '" value="' + esc(v) + '"' + (o.list ? ' list="' + o.list + '"' : '') + (type === 'number' ? ' step="0.01" min="0" inputmode="decimal"' : '') + (o.ph ? ' placeholder="' + esc(o.ph) + '"' : '') + '>';
    return '<label class="' + cls + '" for="' + id + '"><span>' + label + (o.req ? ' <i>*</i>' : '') + '</span>' + input + '</label>';
  }

  var DATALISTS =
    '<datalist id="dl-canali"><option>Vinted</option><option>Instagram</option><option>WhatsApp</option><option>Subito</option><option>Di persona</option></datalist>' +
    '<datalist id="dl-pag"><option>PayPal</option><option>Bonifico</option><option>Contanti</option><option>Satispay</option><option>Revolut</option><option>Vinted</option></datalist>' +
    '<datalist id="dl-corr"><option>BRT</option><option>GLS</option><option>Poste Italiane</option><option>SDA</option><option>InPost</option><option>DHL</option><option>UPS</option></datalist>';

  function blocoScreenshot() {
    return '<div class="lg-stepfiles lg-drop" id="att-drop"><div class="lg-shots sm" id="att-list"></div>' +
      '<p class="lg-drop-hint">Puoi anche trascinare il file qui o incollarlo con <kbd>⌘V</kbd>.</p></div>';
  }

  function formPasso(key, p, modo) {
    // modo: 'avanza' (prossimo passo) | 'modifica' (passo già fatto)
    var P = PASSI[key];
    return '<form class="lg-stepform" data-passo="' + key + '" data-modo="' + modo + '" novalidate>' +
      '<div class="lg-fgrid">' + P.campi.map(function (c) { return campo(c, p, modo === 'avanza'); }).join('') + '</div>' +
      (P.upload && modo === 'avanza' ? '<div class="lg-stepup"><label class="lg-btn" for="att-file">📎 ' + P.upload + '</label><span class="lg-stepup-n" data-att-count></span></div>' + blocoScreenshot() : '') +
      '<p class="lg-form-err" hidden></p>' +
      '<div class="lg-form-foot">' +
      (modo === 'avanza'
        ? '<button type="submit" class="lg-btn primary big">Salva e segna come ' + LABEL[key].toLowerCase() + ' →</button><button type="button" class="lg-link" data-act="solo-salva">Salva senza cambiare stato</button>'
        : '<button type="submit" class="lg-btn primary">Salva</button><button type="button" class="lg-link" data-act="annulla">Annulla</button>') +
      '</div></form>';
  }

  function riepilogoPasso(key, p, c) {
    var r = '';
    if (key === 'venduto') r = kv('Prezzo', p.vendita ? '<b>' + eur(p.vendita) + '</b>' : '') + kv('Dove', esc(p.canale || '')) + kv('Data', dataIt(p.data_vendita));
    else if (key === 'spedito') {
      var modalita = p.modalita_consegna === A_MANO ? 'Consegna a mano' : c.quotaBenny ? SPEDIZIONE : 'Da indicare';
      r = kv('Modalità', modalita) +
        kv('Data', dataIt(p[campoDataStato(key, p.modalita_consegna)])) + kv('Quota Benny', eur(c.quotaBenny));
    }
    else if (key === 'concluso') r = kv('Data', dataIt(p.data_conclusione));
    return r ? '<dl class="lg-kv sm">' + r + '</dl>' : '<p class="lg-empty">Nessun dato inserito.</p>';
  }

  function renderDetail(p) {
    var paia = S.paia, imp = S.imp, c = calc(p, paia, imp), acq = imp.acquisto || {};
    var idx = paia.indexOf(p), prev = paia[idx - 1], next = paia[idx + 1];
    var cur = Math.max(0, ORDER.indexOf(p.stato));
    var nextKey = (STATI[cur + 1] || {}).key;

    var h = topbar();
    h += '<div class="lg-detail lg-min"><nav class="lg-nav"><a href="#/" class="lg-back">← Tutte le paia</a><span class="lg-prevnext">' +
      (prev ? '<a href="#/' + prev.id + '" title="' + esc(prev.nome) + ' (tasto ←)">‹ ' + prev.id + '</a>' : '') +
      '<span class="lg-pos">' + (idx + 1) + ' / ' + paia.length + '</span>' +
      (next ? '<a href="#/' + next.id + '" title="' + esc(next.nome) + ' (tasto →)">' + next.id + ' ›</a>' : '') + '</span></nav>';

    // Intestazione compatta
    h += '<header class="lg-mhead"><div class="lg-ph lg-mhead-ph"><img src="' + foto(p) + '" alt="' + esc(p.nome) + '" width="1200" height="900"></div>' +
      '<div class="lg-mhead-b"><div class="lg-hero-top"><span class="lg-id big">' + esc(p.id) + '</span><span class="lg-status s-' + esc(p.stato) + '"><i class="lg-dot"></i>' + esc(etichettaStato(p)) + '</span></div>' +
      '<h1>' + esc(p.nome) + '</h1><p class="lg-mhead-sub">' + esc(p.sesso) + ' · Taglia <b>' + esc(p.taglia) + '</b></p>' +
      '<dl class="lg-mnums"><div><dt>Costo</dt><dd>' + eur(c.costo) + '</dd></div><div><dt>Listino</dt><dd>' + eur(p.listino) + '</dd></div>' +
      (c.venduta && p.vendita
        ? '<div><dt>Venduta a</dt><dd>' + eur(p.vendita) + '</dd></div><div><dt>Guadagno</dt><dd class="' + (c.margine < 0 ? 'neg' : 'pos') + '">' + (c.margine > 0 ? '+' : '') + eur(c.margine) + '</dd></div>'
        : '') + '</dl></div></header>';

    // Paio tenuto da un socio: niente percorso di vendita
    if (p.stato === 'tenuta') {
      var socio = nomeDi(p.tenuta_da), primo = socio.split(' ')[0];
      h += '<section class="lg-next s-tenuta"><div class="lg-next-h"><div class="lg-next-top"><span class="lg-next-tag">Tenuta da un socio</span>' +
        '<button type="button" class="lg-back-step" data-rimetti>↩ Rimetti in vendita</button></div><h2>Tenuta da ' + esc(socio) + '</h2>' +
        '<p>' + (p.tenuta_da === 'benedetto'
          ? 'Vale come ' + eur(c.costo) + ' di capitale restituito a ' + esc(primo) + ' in scarpe.'
          : esc(primo) + ' la paga al costo reale: <b>' + eur(c.costo) + '</b>, senza il 5%.') +
        (p.data_tenuta ? ' Dal ' + esc(dataIt(p.data_tenuta)) + '.' : '') + '</p></div></section>';
    } else {
    // Avanzamento
    h += '<ol class="lg-steps four">';
    STATI.forEach(function (s, i) {
      var date = s.key === 'disponibile' ? acq.data : p[campoDataStato(s.key, p.modalita_consegna)];
      var label = labelStato(s.key, p.modalita_consegna);
      h += '<li class="s-' + s.key + ' ' + (i < cur ? 'done' : i === cur ? 'now' : '') + '"><button type="button" class="lg-step" data-stato="' + s.key + '" title="Imposta stato: ' + label + '"><i>' + (i < cur ? '✓' : i + 1) + '</i><b>' + label + '</b><small>' + (date && i <= cur ? dataIt(date) : '&nbsp;') + '</small></button></li>';
    });
    h += '</ol>';

    // Prossimo passo
    if (nextKey) {
      var P = PASSI[nextKey];
      h += '<section class="lg-next s-' + nextKey + '"><div class="lg-next-h"><div class="lg-next-top"><span class="lg-next-tag">Prossimo passo</span>' + (cur > 0 ? '<button type="button" class="lg-back-step" data-back="' + STATI[cur - 1].key + '">↩ Torna a ' + STATI[cur - 1].label.toLowerCase() + '</button>' : '') + '</div><h2>' + (cur + 2) + '. ' + (nextKey === 'spedito' ? 'Spedizione o consegna a mano' : LABEL[nextKey]) + '</h2>' +
        '<p>' + esc(P.quando) + ' Compila i campi e premi il pulsante.</p></div>' + formPasso(nextKey, p, 'avanza') +
        (nextKey === 'venduto' ? '<details class="lg-ad"><summary>Testo per l\'annuncio</summary><textarea id="ad" rows="5">Golden Goose – ' + esc(p.nome) + '\nTaglia ' + esc(p.taglia) + ' EU (' + esc(p.sesso) + ')\nNuove, mai indossate, con scatola originale.\nCodice articolo: ' + esc(p.codice) + '\nPrezzo di listino: ' + eur(p.listino) + '</textarea><button type="button" class="lg-btn" id="copy-ad">Copia testo</button></details>' : '') +
        '</section>';
    } else {
      h += '<section class="lg-next done"><div class="lg-next-h"><div class="lg-next-top"><span class="lg-next-tag">Completato</span><button type="button" class="lg-back-step" data-back="' + STATI[cur - 1].key + '">↩ Torna a ' + STATI[cur - 1].label.toLowerCase() + '</button></div><h2>Pratica chiusa</h2>' +
        '<p>Venduta a ' + eur(p.vendita) + ' · guadagno netto <b class="' + (c.margine < 0 ? 'neg' : 'pos') + '">' + eur(c.margine) + '</b>.</p></div></section>';
    }

    }
    if (p.stato === 'disponibile') {
      var soK = nomiSoci(S.imp);
      h += '<section class="lg-keep"><p><b>Oppure la tiene uno di voi?</b> Si paga al costo reale (' + eur(c.costo) + '), senza 5%.</p><div class="lg-keep-b">' +
        Object.keys(soK).map(function (k) { return '<button type="button" class="lg-btn" data-keep="' + esc(k) + '">Tienila per ' + esc(soK[k].split(' ')[0]) + '</button>'; }).join('') + '</div></section>';
    }

    // Passi completati
    var fatti = STATI.slice(1, cur + 1);
    if (fatti.length) {
      h += '<section class="lg-done"><h3>Passi completati</h3>';
      fatti.forEach(function (s, i) {
        h += '<div class="lg-done-i s-' + s.key + '" data-passo="' + s.key + '"><div class="lg-done-h"><span><i class="lg-dot"></i><b>' + (i + 2) + '. ' + labelStato(s.key, p.modalita_consegna) + '</b></span><button type="button" class="lg-link" data-edit="' + s.key + '">Modifica</button></div>' +
          '<div class="lg-done-v">' + riepilogoPasso(s.key, p, c) + '</div><div class="lg-done-f" hidden>' + formPasso(s.key, p, 'modifica') + '</div>' +
          (s.key === 'venduto' ? '<div class="lg-stepup"><label class="lg-btn" for="att-file">📎 Aggiungi screenshot della vendita</label><span class="lg-stepup-n" data-att-count></span></div>' + blocoScreenshot() : '') + '</div>';
      });
      h += '</section>';
    }

    h += '<input type="file" id="att-file" accept="image/*,application/pdf" multiple hidden>';

    // Altro (chiuso)
    h += '<section class="lg-hist"><div class="lg-box-h"><h3>Storico <small>· non modificabile</small></h3></div>' +
      '<ul class="lg-ev" id="lg-hist"><li class="lg-empty">Caricamento…</li></ul>' +
      '<form class="lg-logadd" id="log-add"><input type="text" name="t" placeholder="Aggiungi una nota allo storico…" aria-label="Nota" maxlength="500" required><button class="lg-btn">Aggiungi</button></form></section>';
    h += '<details class="lg-more"' + (p.note ? ' open' : '') + '><summary>Note</summary>' +
      '<form class="lg-note-f" id="note-f"><label class="lg-f wide"><span>Note (modificabili; ogni modifica resta nello storico)</span><textarea name="note" rows="3">' + esc(p.note || '') + '</textarea></label><button class="lg-btn">Salva nota</button></form></details>';
    h += '<details class="lg-more"><summary>Dettagli prodotto e costo</summary><dl class="lg-kv sm">' +
      kv('Codice articolo', '<span class="mono">' + esc(p.codice) + '</span>') + kv('Condizione', esc(p.condizione || 'Nuova')) + kv('Dove si trova', esc(p.posizione || '')) +
      kv('Prezzo pagato', eur(p.pagato) + ' <small>(−' + pct(c.sconto) + ' sul listino)</small>') +
      kv('Quota spedizione acquisto', eur(c.quota) + ' <small>(' + eur(acq.spedizione) + ' ÷ ' + paia.length + ')</small>') +
      kv('Costo reale', '<b>' + eur(c.costo) + '</b>', 'tot') + kv('Acquistata il', dataIt(acq.data)) + '</dl>' +
      '<details class="lg-sub-more"><summary>Modifica dati prodotto</summary><form id="prod-f" class="lg-stepform"><div class="lg-fgrid">' +
      campo(['nome', 'Modello', 'text'], p) + campo(['codice', 'Codice articolo', 'text'], p) + campo(['sesso', 'Uomo / Donna', 'select', { options: ['Uomo', 'Donna'] }], p) +
      campo(['taglia', 'Taglia', 'number'], p) + campo(['listino', 'Listino (€)', 'number'], p) + campo(['pagato', 'Pagato (€)', 'number'], p) +
      campo(['condizione', 'Condizione', 'text', { ph: 'Nuova' }], p) + campo(['posizione', 'Dove si trova', 'text', { ph: 'Es. Scatola 3' }], p) +
      '</div><div class="lg-form-foot"><button class="lg-btn primary">Salva</button></div></form></details></details>';

    h += DATALISTS + '</div><dialog id="lb" class="lg-lb"><img alt=""><form method="dialog"><button aria-label="Chiudi">✕</button></form></dialog>';
    root.innerHTML = h;
    bindTopbar();
    bindDetail(p, prev, next);
    loadAllegati(p.id);
    loadStorico(p.id);
  }

  function loadStorico(id) {
    var ul = $('#lg-hist'); if (!ul) return;
    S.be.registro({ paio: id, limit: 300 }).then(function (rows) {
      if (currentId() !== id || !$('#lg-hist')) return;
      if (rows === null) { ul.innerHTML = '<li class="lg-empty">Il registro attività non è ancora attivo sul database.</li>'; return; }
      ul.innerHTML = rows.length ? rows.map(function (e) { return eventoHTML(e, false); }).join('') : '<li class="lg-empty">Nessuna attività registrata.</li>';
    });
  }

  var NUMERIC = ['vendita', 'commissioni', 'costo_spedizione', 'taglia', 'listino', 'pagato'];

  function readForm(form, p) {
    var d = clone(p);
    $$('input,select,textarea', form).forEach(function (el) {
      if (!el.name || el.disabled) return;
      var v;
      if (el.type === 'checkbox') v = el.checked;
      else { v = el.value.trim(); if (NUMERIC.indexOf(el.name) !== -1 && v !== '') v = num(v.replace(',', '.')); }
      if (v === '' || v === false) delete d[el.name]; else d[el.name] = v;
    });
    return d;
  }

  function logModifiche(p, d) {
    if (d.pagamento_ricevuto && !p.pagamento_ricevuto && !d.data_pagamento) d.data_pagamento = oggi();
  }

  function setEditing(on) { S.editing = on; if (!on && S.pendingRefresh) { S.pendingRefresh = false; rerender(); } showSyncBadge(); }

  function bindDetail(p, prev, next) {
    $$('select[name=modalita_consegna]').forEach(function (sel) {
      var form = sel.form;
      function upd() {
        var aMano = sel.value === A_MANO;
        $$('.lg-f.sped, .lg-f.mano', form).forEach(function (l) {
          l.hidden = l.classList.contains('mano') !== aMano;
          $('input', l).disabled = l.hidden;
        });
        var avanti = $('button[type=submit].big', form);
        if (avanti) avanti.textContent = 'Salva e segna come ' + labelStato('spedito', sel.value).toLowerCase() + ' →';
      }
      sel.addEventListener('change', upd); upd();
    });

    // i form segnano "sto modificando" appena si tocca un campo
    $$('.lg-stepform, #note-f').forEach(function (f) { f.addEventListener('input', function () { if (!S.editing) setEditing(true); }); });

    $$('.lg-stepform[data-passo]').forEach(function (form) {
      var key = form.dataset.passo, avanza = form.dataset.modo === 'avanza';
      var err = $('.lg-form-err', form);
      function salva(cambiaStato) {
        var d = readForm(form, p);
        if (cambiaStato) {
          var manca = PASSI[key].campi.filter(function (c) { return (c[3] || {}).req && !d[c[0]]; }).map(function (c) { return c[1]; });
          if (manca.length) { err.textContent = 'Per segnare come ' + LABEL[key].toLowerCase() + ' serve: ' + manca.join(', ') + '.'; err.hidden = false; return; }
          d.stato = key;
        }
        if (cambiaStato || (!avanza && key === 'spedito')) {
          var campoData = campoDataStato(key, d.modalita_consegna);
          if (campoData && !d[campoData]) d[campoData] = oggi();
        }
        logModifiche(p, d);
        $$('button', form).forEach(function (b) { b.disabled = true; });
        S.editing = false;
        savePaio(d, cambiaStato ? 'Stato: ' + labelStato(key, d.modalita_consegna) : 'Salvato').catch(function () { $$('button', form).forEach(function (b) { b.disabled = false; }); });
      }
      form.addEventListener('submit', function (e) { e.preventDefault(); salva(avanza); });
      var solo = $('[data-act=solo-salva]', form); if (solo) solo.onclick = function () { salva(false); };
      var ann = $('[data-act=annulla]', form);
      if (ann) ann.onclick = function () {
        var box = form.closest('.lg-done-i'); $('.lg-done-f', box).hidden = true; $('.lg-done-v', box).hidden = false; setEditing(false);
      };
    });

    $$('[data-edit]').forEach(function (b) {
      b.onclick = function () {
        var box = b.closest('.lg-done-i'); $('.lg-done-v', box).hidden = true; $('.lg-done-f', box).hidden = false;
        var f = $('input,select', box); if (f) f.focus();
      };
    });

    function vaiA(k, conferma) {
      if (k === p.stato) return;
      var da = ORDER.indexOf(p.stato), a = ORDER.indexOf(k);
      var msg = a < da
        ? 'Riportare ' + p.id + ' a "' + LABEL[k] + '"?\nLe date dei passi successivi verranno tolte; prezzo, file e note restano.'
        : 'Impostare lo stato di ' + p.id + ' su "' + LABEL[k] + '"?';
      if (conferma && !confirm(msg)) return;
      var d = clone(p);
      d.stato = k;
      if (a < da) STATI.slice(a + 1).forEach(function (st) {
        if (st.campo) delete d[st.campo];
        if (st.key === 'spedito') delete d.data_consegna;
      });
      else {
        if (k === 'spedito' && !d.modalita_consegna) d.modalita_consegna = SPEDIZIONE;
        var campoData = campoDataStato(k, d.modalita_consegna);
        if (campoData && !d[campoData]) d[campoData] = oggi();
      }
      savePaio(d, a < da ? 'Riportata a ' + LABEL[k].toLowerCase() : 'Stato: ' + LABEL[k]);
    }
    $$('.lg-step').forEach(function (b) { b.onclick = function () { vaiA(b.dataset.stato, true); }; });
    $$('[data-keep]').forEach(function (b) {
      b.onclick = function () {
        var chi = b.dataset.keep, nome = nomeDi(chi);
        if (!confirm(p.id + ' la tiene ' + nome + '?\nPrezzo: costo reale, senza 5%. Si può sempre rimettere in vendita.')) return;
        var d = clone(p); d.stato = 'tenuta'; d.tenuta_da = chi; d.data_tenuta = oggi();
        savePaio(d, 'Tenuta da ' + nome.split(' ')[0]);
      };
    });
    var rim = $('[data-rimetti]');
    if (rim) rim.onclick = function () {
      if (!confirm('Rimettere in vendita ' + p.id + '?')) return;
      var d = clone(p); d.stato = 'disponibile'; delete d.tenuta_da; delete d.data_tenuta;
      savePaio(d, 'Rimessa in vendita');
    };
    $$('[data-back]').forEach(function (b) { b.onclick = function () { vaiA(b.dataset.back, true); }; });

    $('#note-f').addEventListener('submit', function (e) {
      e.preventDefault(); var d = clone(p); var t = e.target.note.value.trim();
      if (t) d.note = t; else delete d.note; S.editing = false; savePaio(d, 'Nota salvata');
    });
    $('#prod-f').addEventListener('submit', function (e) { e.preventDefault(); S.editing = false; savePaio(readForm(e.target, p), 'Dati prodotto salvati'); });

    $('#log-add').addEventListener('submit', function (e) {
      e.preventDefault();
      var t = e.target.t.value.trim(); if (!t) return;
      var btn = $('button', e.target); btn.disabled = true;
      S.be.nota(p.id, t).then(function () {
        e.target.t.value = ''; btn.disabled = false; S.be.notify({ id: p.id }); toast('Nota aggiunta allo storico'); loadStorico(p.id); refresh();
      }).catch(function (err) { btn.disabled = false; toast('Nota non salvata: ' + (err.message || err), true); });
    });

    var cp = $('#copy-ad');
    if (cp) cp.onclick = function () { var b = this; navigator.clipboard.writeText($('#ad').value).then(function () { var o = b.textContent; b.textContent = 'Copiato ✓'; setTimeout(function () { b.textContent = o; }, 1500); }); };

    // File
    var fileIn = $('#att-file'), drop = $('#att-drop');
    fileIn.addEventListener('change', function () { uploadFiles(p.id, fileIn.files); fileIn.value = ''; });
    if (drop) {
      ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
      ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
      drop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files.length) uploadFiles(p.id, e.dataTransfer.files); });
    }
    document.onpaste = function (e) {
      if (currentId() !== p.id) return;
      var items = (e.clipboardData || {}).items || [], files = [];
      for (var i = 0; i < items.length; i++) if (items[i].kind === 'file') { var f = items[i].getAsFile(); if (f) files.push(f); }
      if (files.length) { e.preventDefault(); uploadFiles(p.id, files); }
    };

    var lb = $('#lb');
    lb.addEventListener('click', function (e) { if (e.target === lb || e.target.tagName === 'IMG') lb.close(); });

    document.onkeydown = function (e) {
      if (currentId() !== p.id || lb.open || S.editing || /INPUT|TEXTAREA|SELECT/.test((document.activeElement || {}).tagName)) return;
      if (e.key === 'ArrowLeft' && prev) location.hash = '#/' + prev.id;
      if (e.key === 'ArrowRight' && next) location.hash = '#/' + next.id;
    };
  }

  /* ---------------- Allegati ---------------- */
  var thumbCache = {};
  function loadAllegati(id) {
    var list = $('#att-list'); if (!list) return;
    S.be.listAllegati(id).then(function (rows) {
      if (currentId() !== id) return;
      var an = $('#att-n'); if (an) an.textContent = rows.length ? '· ' + rows.length : '';
      document.querySelectorAll('[data-att-count]').forEach(function (el) { el.textContent = rows.length ? (rows.length === 1 ? '1 file caricato ✓' : rows.length + ' file caricati ✓') : ''; });
      if (!rows.length) { list.innerHTML = ''; return; }
      list.innerHTML = rows.map(function (a) {
        var img = a.tipo.indexOf('image/') === 0;
        return '<div class="lg-shot" data-aid="' + esc(a.id) + '">' +
          (img ? '<button type="button" class="lg-shot-open" title="Apri"><img alt="' + esc(a.nome) + '" data-aid="' + esc(a.id) + '"></button>'
               : '<button type="button" class="lg-shot-open file" title="Apri"><b>' + esc((a.nome.split('.').pop() || 'FILE').toUpperCase()) + '</b></button>') +
          '<span class="lg-shot-meta"><span title="' + esc(a.nome) + '">' + esc(a.nome) + '</span><button type="button" class="lg-shot-del" title="Elimina">Elimina</button></span></div>';
      }).join('');
      rows.forEach(function (a) {
        var el = $('.lg-shot[data-aid="' + a.id + '"]', list);
        var img = $('img', el);
        function get() { return thumbCache[a.id] ? Promise.resolve(thumbCache[a.id]) : S.be.getAllegato(a.id).then(function (r) { thumbCache[a.id] = 'data:' + r.tipo + ';base64,' + r.dati; return thumbCache[a.id]; }); }
        if (img) get().then(function (u) { img.src = u; });
        $('.lg-shot-open', el).onclick = function () {
          get().then(function (u) {
            if (a.tipo.indexOf('image/') === 0) { var lb = $('#lb'); $('img', lb).src = u; lb.showModal(); }
            else { fetch(u).then(function (r) { return r.blob(); }).then(function (b) { window.open(URL.createObjectURL(b), '_blank'); }); }
          });
        };
        $('.lg-shot-del', el).onclick = function () {
          if (!confirm('Eliminare "' + a.nome + '"?')) return;
          S.be.delAllegato(a.id).then(function () { delete thumbCache[a.id]; S.be.notify({ id: id }); toast('File eliminato'); loadAllegati(id); loadStorico(id); refresh(); })
            .catch(function (e) { toast('Eliminazione non riuscita: ' + (e.message || e), true); });
        };
      });
    }).catch(function (e) { list.innerHTML = '<p class="lg-empty">Errore nel caricamento dei file: ' + esc(e.message || e) + '</p>'; });
  }

  function fileToPayload(file) {
    var isImg = /^image\//.test(file.type) && !/svg|gif/.test(file.type);
    if (!isImg) {
      if (file.size > 6 * 1024 * 1024) return Promise.reject(new Error(file.name + ': massimo 6 MB'));
      return readB64(file).then(function (b64) { return { nome: file.name, tipo: file.type || 'application/octet-stream', dimensione: file.size, dati: b64 }; });
    }
    // immagini: ridimensiono a max 2000px e comprimo in JPEG
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), im = new Image();
      im.onload = function () {
        var max = 2000, w = im.naturalWidth, h = im.naturalHeight, s = Math.min(1, max / Math.max(w, h));
        var cv = document.createElement('canvas'); cv.width = Math.round(w * s); cv.height = Math.round(h * s);
        var cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(im, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        cv.toBlob(function (b) {
          readB64(b).then(function (b64) {
            var nome = (file.name && file.name !== 'image.png' ? file.name.replace(/\.[^.]+$/, '') : 'screenshot-' + oggi()) + '.jpg';
            res({ nome: nome, tipo: 'image/jpeg', dimensione: b.size, dati: b64 });
          });
        }, 'image/jpeg', 0.85);
      };
      im.onerror = function () { URL.revokeObjectURL(url); rej(new Error(file.name + ': immagine non leggibile')); };
      im.src = url;
    });
  }
  function readB64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1]); };
      r.onerror = rej; r.readAsDataURL(blob);
    });
  }
  function uploadFiles(id, files) {
    files = Array.prototype.slice.call(files || []);
    if (!files.length) return;
    toast('Caricamento di ' + files.length + ' file…');
    var chain = Promise.resolve(), ok = 0;
    files.forEach(function (f) {
      chain = chain.then(function () { return fileToPayload(f); }).then(function (pl) { return S.be.addAllegato(id, pl); }).then(function () { ok++; })
        .catch(function (e) { toast('Upload non riuscito: ' + (e.message || e), true); });
    });
    chain.then(function () {
      if (ok) {
        var p = byId(id);
        S.be.notify({ id: id }); refresh().then(function () { loadStorico(id); });
        toast(ok === 1 ? 'File caricato' : ok + ' file caricati');
      }
      loadAllegati(id);
    });
  }

  /* ---------------- Toast ---------------- */
  var toastT;
  function toast(msg, err) {
    var t = $('#lg-toast');
    if (!t) { t = document.createElement('div'); t.id = 'lg-toast'; document.body.appendChild(t); }
    t.textContent = msg; t.className = 'lg-toast show' + (err ? ' err' : '');
    clearTimeout(toastT); toastT = setTimeout(function () { t.className = 'lg-toast'; }, err ? 5000 : 2200);
  }

  /* =====================================================================
     Avvio
     ===================================================================== */
  if (!DEMO && !window.supabase) { root.innerHTML = '<p class="lg-loading">Impossibile caricare la libreria di sincronizzazione. Controlla la connessione e ricarica.</p>'; return; }
  var saved = store('lg-pass');
  if (saved) { root.innerHTML = '<p class="lg-loading">Caricamento…</p>'; start(saved).catch(function () { renderLogin(); }); }
  else renderLogin();
})();
