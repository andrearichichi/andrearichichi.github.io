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
  // Bilanci: tabelle create dalla migrazione supabase/migrations/20261214000000_bilanci.sql
  var INCASSI_COLS = 'id,persona,importo_cent,data,nota,paia,creato,aggiornato';
  var CHIUSURE_COLS = 'id,chiuso_il,chiuso_da,snapshot,annullata_il,annullata_da,motivo_annullamento';
  function normIncasso(r) { r.importo_cent = Number(r.importo_cent); r.paia = r.paia || []; return r; }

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
      /* ---- Bilanci ---- */
      bilanci: function () {
        function opt(q) { return q.then(chk).catch(function (e) { return { err: e }; }); }
        return Promise.all([
          opt(sb.from('incassi').select(INCASSI_COLS).order('data').order('creato')),
          opt(sb.from('bilanci_chiusure').select(CHIUSURE_COLS).order('chiuso_il'))
        ]).then(function (res) {
          var err = res[0].err || res[1].err;
          return {
            incassi: res[0].err ? [] : res[0].map(normIncasso), chiusure: res[1].err ? [] : res[1],
            err: err ? 'Per registrare incassi e chiusure va applicata in Supabase la migrazione supabase/migrations/20261214000000_bilanci.sql (' + (err.message || err) + ')' : null
          };
        });
      },
      addIncasso: function (row) { return sb.from('incassi').insert(row).select(INCASSI_COLS).single().then(chk); },
      updIncasso: function (id, patch) {
        patch.aggiornato = new Date().toISOString();
        return sb.from('incassi').update(patch).eq('id', id).select('id').then(chk)
          .then(function (rows) { if (!rows || !rows.length) throw new Error('Incasso non trovato (eliminato da qualcun altro?)'); });
      },
      delIncasso: function (id) {
        return sb.from('incassi').delete().eq('id', id).select('id').then(chk)
          .then(function (rows) { if (!rows || !rows.length) throw new Error('Incasso non trovato (già eliminato?)'); });
      },
      addChiusura: function (row) { return sb.from('bilanci_chiusure').insert(row).select('id').single().then(chk); },
      annullaChiusura: function (id, patch) {
        return sb.from('bilanci_chiusure').update(patch).eq('id', id).is('annullata_il', null).select('id').then(chk)
          .then(function (rows) { if (!rows || !rows.length) throw new Error('Chiusura già annullata'); });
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
            paia: db.paia.map(function (p) {
              return { id: p.id, codice: p.codice, nome: p.nome, taglia: p.taglia, sesso: p.sesso };
            })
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
      /* ---- Bilanci (demo) ---- */
      bilanci: function () {
        return ensure().then(function () { reload(); return { incassi: clone(db.incassi || []), chiusure: clone(db.chiusure || []), err: null }; });
      },
      addIncasso: function (row) {
        return ensure().then(function () {
          reload();
          var r = clone(row); r.id = 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); r.creato = r.aggiornato = new Date().toISOString();
          db.incassi = (db.incassi || []).concat([r]); persist(); return clone(r);
        });
      },
      updIncasso: function (id, patch) {
        return ensure().then(function () {
          reload();
          var r = (db.incassi || []).filter(function (x) { return x.id === id; })[0];
          if (!r) throw new Error('Incasso non trovato (eliminato da qualcun altro?)');
          Object.keys(patch).forEach(function (k) { r[k] = patch[k]; }); r.aggiornato = new Date().toISOString(); persist();
        });
      },
      delIncasso: function (id) {
        return ensure().then(function () {
          reload();
          var n = (db.incassi || []).length;
          db.incassi = (db.incassi || []).filter(function (x) { return x.id !== id; });
          if (db.incassi.length === n) throw new Error('Incasso non trovato (già eliminato?)');
          persist();
        });
      },
      addChiusura: function (row) {
        return ensure().then(function () {
          reload();
          db.chiusure = db.chiusure || [];
          if (db.chiusure.some(function (c) { return !c.annullata_il; })) throw new Error('Esiste già una chiusura valida');
          var r = clone(row); r.id = 'c' + Date.now().toString(36); r.chiuso_il = r.chiuso_il || new Date().toISOString();
          db.chiusure.push(r); persist(); return { id: r.id };
        });
      },
      annullaChiusura: function (id, patch) {
        return ensure().then(function () {
          reload();
          var c = (db.chiusure || []).filter(function (x) { return x.id === id && !x.annullata_il; })[0];
          if (!c) throw new Error('Chiusura già annullata');
          Object.keys(patch).forEach(function (k) { c[k] = patch[k]; }); persist();
        });
      },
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
    assegnazioniAttive: false, assegnazioniInCorso: new Map(), filtroAssegnazione: '',
    incassi: [], chiusure: [], bilanciErr: null, sig: '', busy: false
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
     Vista ospite
     ===================================================================== */
  // Codici con la scritta GGDB/PRIVATE EDT nella foto laterale.
  var MODELLI_PTD = new Set([
    'GMF00101.F000639-10351',
    'GMF00746.F007135-10735',
    'GWF00101.F000861-10417'
  ]);

  function tipoModello(nome) {
    var descrizione = String(nome || '').trim().replace(/^sneakers\s+/i, '').replace(/\s+(?:da\s+)?(?:uomo|donna)\b/i, '');
    var modello = descrizione.match(/^(Super[- ]Star|Ball\s*Star|Pure\s*Star)(?:\s+(LTD|LAB))?\b/i);
    if (!modello) return descrizione.split(/\s+(?:in|con)\s+/i)[0] || 'Modello da indicare';
    var tipi = { superstar: 'Super-Star', ballstar: 'Ball Star', purestar: 'Purestar' };
    return tipi[modello[1].toLowerCase().replace(/[-\s]/g, '')] + (modello[2] ? ' ' + modello[2].toUpperCase() : '');
  }

  function renderOspite(v) {
    var paia = (v.paia || []).slice().sort(sortById);
    var h = '<div class="lg-topbar"><span class="lg-sync">Accesso ospite · sola lettura</span><span class="lg-topbar-r"><button type="button" class="lg-link" id="lg-logout">Esci</button></span></div>' +
      '<header class="lg-head"><h1>Scarpe</h1><p class="lg-sub">' + (paia.length === 1 ? '1 paio' : paia.length + ' paia') + '</p></header>';

    if (paia.length) {
      h += '<section class="lg-cards ospite" aria-label="Foto delle scarpe">' + paia.map(function (p, i) {
        var modello = tipoModello(p.nome) + (MODELLI_PTD.has(p.codice) ? ' · PTD' : '');
        return '<div class="lg-card s-ospite"><div class="lg-ph"><img src="' + foto(p) +
          '" alt="Paio ' + (i + 1) + ' di ' + paia.length + '" loading="lazy" width="1200" height="900"></div>' +
          '<div class="lg-ospite-spec"><strong>' + esc(modello) + '</strong>' +
          '<span>' + esc(p.sesso || 'Categoria da indicare') + ' · Taglia ' + esc(String(p.taglia || 'da indicare').replace('.', ',')) + '</span></div></div>';
      }).join('') + '</section>';
    } else {
      h += '<p class="lg-emptyres">Nessun paio disponibile nella vetrina.</p>';
    }
    root.innerHTML = h;
    $('#lg-logout').onclick = logout;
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
    S.syncP = Promise.all([S.be.load(), S.be.registro({ limit: 200 }), S.be.bilanci()]).then(function (res) {
      var d = res[0], b = res[2]; S.reg = res[1];
      S.paia = d.paia.sort(sortById); S.imp = d.imp || {}; S.loaded = true; S.lastSync = new Date();
      S.assegnazioniAttive = !!d.assegnazioniAttive;
      S.incassi = b.incassi; S.chiusure = b.chiusure; S.bilanciErr = b.err;
      updateBell();
      S.syncing = false;
      // Bilanci: se non è cambiato nulla non ridisegno (restano aperti dettagli, filtri e campi)
      var sig = JSON.stringify([d.paia, d.imp, S.incassi, S.chiusure, S.bilanciErr]);
      var same = sig === S.sig; S.sig = sig;
      if (same && isBilanci() && !S.editing && !S.busy) { showSyncBadge(); return; }
      if (S.editing || S.busy) { S.pendingRefresh = true; showSyncBadge(); return; }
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
    if (isBilanci()) renderBilanci();
    else if (id && byId(id)) renderDetail(byId(id)); else renderList();
    showSyncBadge();
  }

  function topbar() {
    var bil = isBilanci();
    return '<nav class="lg-tabs" aria-label="Sezioni del gestionale"><a href="#/"' + (bil ? '' : ' aria-current="page"') + '>Inventario</a>' +
      '<a href="#/bilanci"' + (bil ? ' aria-current="page"' : '') + '>Bilanci</a></nav>' +
      '<div class="lg-topbar"><span id="lg-sync" class="lg-sync"></span>' +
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
    { s: '.lg-bl-mini', t: 'Bilancio', d: 'I saldi provvisori di Andrea, Benny e Gigi. Tocca “Apri Bilanci” per incassi, compensazione, proiezione e chiusura.' },
    { s: '.lg-tabs', t: 'Bilanci', d: 'Da qui passi tra l’inventario e la pagina Bilanci.' },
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
    if (isBilanci()) { location.hash = '#/'; return setTimeout(avviaGuida, 60); }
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

    h += bilancioListaHTML();
    root.innerHTML = h;
    bindTopbar();
    bindList();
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

  /* ---------------- Bilancio (riepilogo; il dettaglio è nella pagina Bilanci) ---------------- */
  function bilancioListaHTML() {
    if (!BL) return '';
    var r; try { r = BL.calcola(bilanciInput()); } catch (e) { return ''; }
    var ch = chiusuraAttiva();
    function voce(k, saldo, nota) {
      return '<div class="lg-blm-p st-' + sgn(saldo) + '"><span class="lg-pc-av av-' + k + '" aria-hidden="true">' + nome(k).charAt(0) + '</span><span><b>' + nome(k) + '</b><small>' + nota + '</small></span>' +
        '<strong>' + (saldo > 0 ? 'Riceve ' : saldo < 0 ? 'Versa ' : '') + (saldo ? fe(Math.abs(saldo)) : 'In pari') + '</strong></div>';
    }
    return '<section class="lg-section lg-box lg-bl lg-bl-mini"><div class="lg-box-h"><h2>Bilancio</h2><a class="lg-btn primary" href="#/bilanci">Apri Bilanci →</a></div>' +
      '<p class="lg-sub">' + (ch ? 'Bilancio chiuso: saldi definitivi.' : 'Saldi provvisori, come se le vendite finissero oggi.') + ' Profitto netto <b>' + fe(r.economia.netto) + '</b> · incassi ' + fe(r.incassi.totale) + ' su ' + fe(r.incassi.vendite) + ' di vendite.</p>' +
      '<div class="lg-blm">' + voce('andrea', r.saldi.andrea, 'quota ' + fe(r.economia.quotaAndrea)) + voce('benny', r.saldi.benny, 'capitale, quota e spedizioni') + voce('gigi', r.saldi.gigi, pctBp(r.config.gigiBp) + ' del netto, a fine vendite') + '</div></section>';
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

  /* =====================================================================
     BILANCI (#/bilanci)
     Tutti i calcoli stanno in bilanci-core.js (window.LgBilanci): qui solo interfaccia e salvataggi.
     ===================================================================== */
  var BL = window.LgBilanci || null;
  var PDF_LIB = 'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js';
  // Chiavi dei soci nel gestionale (tenuta_da, utente) ↔ partecipanti dei bilanci
  var SOCIO_DI = { andrea: 'andrea', benny: 'benedetto', gigi: 'gianluigi' };
  var BL_DI = { andrea: 'andrea', benedetto: 'benny', gianluigi: 'gigi' };
  var scripts = {};
  function loadScript(url) {
    if (!scripts[url]) scripts[url] = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = url; s.async = true;
      s.onload = res; s.onerror = function () { delete scripts[url]; rej(new Error('impossibile caricare ' + url.split('/npm/')[1])); };
      document.head.appendChild(s);
    });
    return scripts[url];
  }
  function shortName(s) { s = String(s || ''); return s.length > 44 ? s.slice(0, 42) + '…' : s; }
  function chiOpzioni(conGigi) {
    var io = BL_DI[S.chi] || '';
    return '<option value="">Scegli…</option>' + (conGigi ? BL.PARTECIPANTI : BL.PERSONE).map(function (k) {
      return '<option value="' + k + '"' + (k === io ? ' selected' : '') + '>' + nome(k) + '</option>';
    }).join('');
  }
  var BS = { persona: '', da: '', a: '', open: {}, prezzoMedio: null, bound: false };
  var PAG_ST = {
    pagata: ['ok', 'Pagata'], parziale: ['warn', 'Parziale'], da_incassare: ['warn', 'Da incassare'],
    non_associata: ['muted', 'Nessun incasso collegato'], senza_prezzo: ['bad', 'Prezzo mancante']
  };
  var CONSEGNA_L = { spedita: 'Spedita', mano: 'A mano', in_attesa: 'Da consegnare', non_classificata: 'Da classificare' };

  function isBilanci() { return /^#\/?bilanci\b/i.test(location.hash); }
  function fe(c, o) { return BL.formatEuro(c, o); }
  function nome(k) { return BL.NOMI[k] || k; }
  function pctBp(bp) { return String(bp / 100).replace('.', ',') + '%'; }
  function sgn(c) { return c > 0 ? 'pos' : c < 0 ? 'neg' : 'zero'; }
  function centsIn(c) { var a = Math.abs(c || 0), d = a % 100; return (c < 0 ? '-' : '') + Math.floor(a / 100) + (d ? ',' + (d < 10 ? '0' : '') + d : ''); }
  function fmtTs(iso) {
    var d = new Date(iso); if (isNaN(d)) return String(iso || '');
    return d.toLocaleDateString('it-IT') + ' alle ' + d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  }
  function tip(t) { return '<button type="button" class="lg-ftip" data-tip="' + esc(t) + '" aria-label="Come si calcola">i</button>'; }
  function chiusuraAttiva() { return S.chiusure.filter(function (c) { return !c.annullata_il; })[0] || null; }
  function bilanciInput() { return { paia: S.paia, acquisto: S.imp.acquisto || {}, incassi: S.incassi, config: S.imp.bilanci || null }; }
  function incassoById(id) { return S.incassi.filter(function (x) { return x.id === id; })[0] || null; }
  function sumBy(a, f) { return a.reduce(function (s, x) { return s + f(x); }, 0); }
  function paiaN(n) { return n + (n === 1 ? ' paio' : ' paia'); }

  function renderBilanci() {
    function fail(msg) { root.innerHTML = topbar() + '<p class="lg-ferr">' + esc(msg) + '</p>'; bindTopbar(); }
    if (!BL) return fail('Impossibile caricare il modulo dei bilanci: ricarica la pagina.');
    var input = bilanciInput(), r;
    try { r = BL.calcola(input); } catch (e) { return fail('Errore nel calcolo dei bilanci: ' + (e.message || e)); }
    var v = BL.verificaChiusura(r), ch = chiusuraAttiva(), attivi = !S.bilanciErr, lock = !!ch || !attivi;

    var h = topbar() + '<div class="lg-bl">';
    h += '<header class="lg-head lg-bl-head"><div><h1>Bilanci</h1><p class="lg-sub">Situazione economica delle vendite, ricalcolata in tempo reale da inventario e incassi registrati.</p></div>' +
      (ch ? '<span class="lg-bl-state closed">✓ Bilancio chiuso</span>' : '<span class="lg-bl-state">Provvisorio · vendite in corso</span>') + '</header>';
    h += '<nav class="lg-bl-jump" aria-label="Vai alla sezione">' + [['bl-sit', 'Situazione'], ['bl-saldi', 'Saldi'], ['bl-comp', 'Compensazione'], ['bl-inc', 'Incassi'], ['bl-tratt', 'Trattenute'], ['bl-proi', 'Proiezione'], ['bl-imp', 'Impostazioni'], ['bl-chiusura', 'Chiusura']]
      .map(function (x) { return '<button type="button" data-jump="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</nav>';

    if (S.bilanciErr) h += '<p class="lg-ferr">' + esc(S.bilanciErr) + '</p>';
    if (ch) h += bannerChiusura(ch, r);
    if (r.config.anticipiFonte === 'gestionale') {
      h += '<p class="lg-bl-note">Capitale iniziale: uso il dato già presente nel gestionale, cioè che Benny ha anticipato l’intero acquisto (' + fe(r.config.anticipi.benny) +
        '). Se non è così, correggilo nelle <button type="button" class="lg-link" data-jump="bl-imp">impostazioni</button>.</p>';
    }
    var senza = r.trattenute.filter(function (x) { return !x.trattenutaDa; });
    if (senza.length) h += '<p class="lg-ferr">' + senza.map(function (x) { return '<a href="#/' + esc(x.id) + '">' + esc(x.id) + '</a>'; }).join(', ') + (senza.length === 1 ? ' è segnata come tenuta' : ' sono segnate come tenute') + ' senza indicare da chi: il costo non è scalato a nessuno. Correggi dalla scheda del paio.</p>';

    h += kpiHTML(r) + avanzamentoHTML(r) + riconciliazioneHTML(r) + saldiHTML(r, ch) + compensazioneHTML(r, ch) + ricaviHTML(r) + dettaglioHTML(r) +
      incassiHTML(lock) + trattenuteHTML(r, !!ch) + proiezioneHTML(r) + impostazioniHTML(r, !!ch) + chiusuraHTML(r, v, ch, attivi);
    h += '</div>';
    root.innerHTML = h;
    bindTopbar();
    bindBilanci(r, lock);
  }

  /* ---------------- KPI ---------------- */
  function kpiB(label, value, sub, formula, cls) {
    return '<div class="lg-kpi lg-bl-kpi"><span class="lg-kpi-l">' + label + tip(formula) + '</span><b class="' + (cls || '') + '">' + value + '</b><small>' + sub + '</small></div>';
  }
  function kpiHTML(r) {
    var e = r.economia, c = r.conteggi, ri = r.incassi, cfg = r.config, acq = S.imp.acquisto || {};
    var recSub = ri.stato === 'verde' ? 'Incassi e vendite corrispondono' : ri.stato === 'arancione' ? 'Incassi ancora mancanti' : 'Incassi oltre le vendite';
    return '<section id="bl-sit" class="lg-bl-sec"><h2 class="lg-bl-h2">Situazione attuale <span class="lg-bl-tag eff">Dati effettivi</span></h2><div class="lg-bl-kpis">' +
      kpiB('Incassi effettivi', fe(ri.totale), 'Andrea ' + fe(ri.perPersona.andrea) + ' · Benny ' + fe(ri.perPersona.benny), 'Somma degli incassi registrati a mano in questa pagina, da chiunque li abbia ricevuti.') +
      kpiB('Ricavi registrati', fe(e.ricavi), paiaN(c.vendute) + ' vendute nell’inventario', 'Somma dei prezzi di vendita delle paia vendute, spedite o concluse nell’inventario. Le scarpe trattenute non sono vendite.') +
      kpiB('Costo di acquisto', fe(e.costoTotale), 'Delle sole vendute: ' + fe(e.costoVenduto), 'Per ogni paio: prezzo pagato + quota della spedizione d’acquisto (' + fe(BL.toCents(acq.spedizione)) + ' divisa al centesimo su ' + paiaN(c.totale) + ').') +
      kpiB('Profitto lordo', fe(e.lordo), 'Ricavi − costo delle vendute', 'Ricavi registrati − costo di acquisto delle sole paia vendute.', sgn(e.lordo)) +
      kpiB('Compenso spedizioni Benny', fe(e.compensoSpedizioni), c.spedite + ' spedite × ' + fe(cfg.compensoSpedizione) + ' · ' + c.mano + ' a mano', 'Paia vendute e spedite × ' + fe(cfg.compensoSpedizione) + '. Le consegne a mano e le vendite non ancora consegnate non danno compenso.') +
      kpiB('Profitto netto', fe(e.netto), 'Lordo − compenso spedizioni', 'Profitto lordo − compenso spedizioni di Benny.', sgn(e.netto)) +
      kpiB('Quota Gigi', fe(e.gigi), pctBp(cfg.gigiBp) + ' del profitto netto', 'max(0, profitto netto) × ' + pctBp(cfg.gigiBp) + ', arrotondato al centesimo. Mai negativa; pagata solo a fine vendite.') +
      kpiB('Distribuibile Andrea + Benny', fe(e.distribuibile), pctBp(cfg.quotaAndreaBp) + ' / ' + pctBp(cfg.quotaBennyBp) + ': ' + fe(e.quotaAndrea) + ' + ' + fe(e.quotaBenny), 'Profitto netto − quota Gigi, diviso tra Andrea e Benny. Se è negativo, la perdita si divide nello stesso modo.', sgn(e.distribuibile)) +
      kpiB('Da vendere (al costo)', fe(e.magazzinoCosto), paiaN(c.disponibili) + ' · listino ' + fe(e.magazzinoListino), 'Costo di acquisto delle paia né vendute né trattenute: capitale ancora fermo in magazzino.') +
      kpiB('Incassi − vendite', fe(ri.differenza, { segno: true }), recSub, 'Incassi effettivi − ricavi registrati. Zero: tutto incassato. Negativo: mancano incassi. Positivo: incassi in più.', ri.stato === 'verde' ? 'pos' : ri.stato === 'arancione' ? 'warn' : 'neg') +
      '</div></section>';
  }

  /* ---------------- grafici (barra segmentata: un intero diviso in parti) ---------------- */
  function segBar(label, parts, fmt) {
    var tot = sumBy(parts, function (p) { return p.v; }) || 1;
    var vis = parts.filter(function (p) { return p.v > 0; });
    return '<div class="lg-seg" role="img" aria-label="' + esc(label + ': ' + parts.map(function (p) { return p.l + ' ' + fmt(p.v); }).join(', ')) + '">' +
      vis.map(function (p) {
        var sh = Math.round(100 * p.v / tot);
        return '<span class="lg-seg-p ' + p.c + '" style="flex-grow:' + p.v + '" tabindex="0" data-tip="' + esc(p.l + ': ' + fmt(p.v) + ' (' + sh + '%)') + '">' + (sh >= 12 ? '<b>' + sh + '%</b>' : '') + '</span>';
      }).join('') + '</div>' +
      '<ul class="lg-seg-leg">' + parts.map(function (p) { return '<li><i class="' + p.c + '"></i>' + esc(p.l) + ' <b>' + fmt(p.v) + '</b></li>'; }).join('') + '</ul>';
  }
  function avanzamentoHTML(r) {
    var c = r.conteggi;
    var det = 'Vendute: ' + c.spedite + ' spedite, ' + c.mano + ' a mano' + (c.inAttesa ? ', ' + c.inAttesa + ' da consegnare' : '') + (c.nonClassificate ? ', ' + c.nonClassificate + ' da classificare' : '') +
      '. Trattenute: Andrea ' + c.trattenuteDa.andrea + ', Benny ' + c.trattenuteDa.benny + ', Gigi ' + c.trattenuteDa.gigi + (c.trattenuteDa.nessuno ? ', ' + c.trattenuteDa.nessuno + ' senza persona' : '') + '.';
    return '<section class="lg-box lg-bl-prog"><div class="lg-box-h"><h2>Avanzamento delle vendite' + tip('Completamento = (paia vendute + paia trattenute) ÷ totale paia.') + '</h2><b class="lg-bl-pct">' + Math.round(r.completamento * 100) + '% completato</b></div>' +
      segBar('Avanzamento', [{ l: 'Vendute', v: c.vendute, c: 's1' }, { l: 'Trattenute', v: c.trattenute, c: 's2' }, { l: 'Ancora disponibili', v: c.disponibili, c: 'rest' }], paiaN) +
      '<p class="lg-bl-small">' + det + '</p></section>';
  }
  function ricaviHTML(r) {
    var e = r.economia, c = r.config;
    var h = '<section class="lg-box"><h2>Dove vanno i ricavi registrati' + tip('Ripartizione dei ricavi delle paia vendute secondo l’ordine di calcolo: costo, compenso spedizioni, Gigi, quote di Andrea e Benny.') + '</h2>';
    if (e.ricavi <= 0) return h + '<p class="lg-empty">Ancora nessuna vendita registrata.</p></section>';
    if (e.netto < 0) return h + '<p class="lg-bl-small">I ricavi (' + fe(e.ricavi) + ') non coprono il costo delle vendute (' + fe(e.costoVenduto) + ') e il compenso spedizioni (' + fe(e.compensoSpedizioni) + '): la perdita di ' + fe(-e.distribuibile) + ' si divide tra Andrea e Benny, Gigi non riceve nulla.</p></section>';
    return h + segBar('Ripartizione dei ricavi', [
      { l: 'Costo delle vendute', v: e.costoVenduto, c: 's1' }, { l: 'Compenso spedizioni Benny', v: e.compensoSpedizioni, c: 's2' },
      { l: 'Gigi (' + pctBp(c.gigiBp) + ')', v: e.gigi, c: 's3' }, { l: 'Quota Andrea', v: e.quotaAndrea, c: 's4' }, { l: 'Quota Benny', v: e.quotaBenny, c: 's5' }
    ], fe) + '</section>';
  }

  /* ---------------- riconciliazione ---------------- */
  function riconciliazioneHTML(r) {
    var ri = r.incassi;
    var st = {
      verde: ['ok', '✓', 'Gli incassi corrispondono alle vendite', 'Tutto quello che è stato venduto risulta incassato.'],
      arancione: ['warn', '!', 'Mancano ' + fe(-ri.differenza) + ' di incassi', 'Non è per forza un errore: qualche cliente potrebbe non aver ancora pagato, oppure l’incasso non è stato ancora registrato.'],
      rosso: ['bad', '✕', 'Gli incassi superano le vendite di ' + fe(ri.differenza), 'Controlla che non ci sia un incasso doppio o una vendita non ancora registrata nell’inventario.']
    }[ri.stato];
    var avv = ri.avvisi.map(function (a) {
      var x = incassoById(a.incasso), lab = x ? fe(x.importo_cent) + ' del ' + dataIt(x.data) + ' (' + nome(x.persona) + ')' : 'un incasso';
      return a.tipo === 'eccedente' ? '<li>L’incasso di ' + esc(lab) + ' supera di ' + fe(a.importo) + ' il residuo delle scarpe collegate.</li>'
        : '<li>L’incasso di ' + esc(lab) + ' è collegato a ' + esc(a.paio) + ', che non risulta venduta.</li>';
    }).join('');
    var rows = r.vendute.map(function (x) {
      var pp = ri.perPaio[x.id], s = PAG_ST[pp.stato], p = byId(x.id) || {};
      return '<tr><td data-l="Paio"><a href="#/' + esc(x.id) + '"><b>' + esc(x.id) + '</b></a></td><td data-l="Modello">' + esc(x.nome) + ' · Tg ' + esc(x.taglia) + (p.acquirente ? '<small> · ' + esc(p.acquirente) + '</small>' : '') + '</td>' +
        '<td data-l="Consegna">' + CONSEGNA_L[x.consegna] + '</td><td data-l="Prezzo" class="num">' + (x.vendita ? fe(x.vendita) : '—') + '</td><td data-l="Incassato" class="num">' + fe(pp.attribuito) + '</td>' +
        '<td data-l="Stato"><span class="lg-bl-badge ' + s[0] + '">' + s[1] + '</span></td></tr>';
    }).join('');
    return '<section class="lg-box lg-rec rec-' + st[0] + '" aria-live="polite"><div class="lg-rec-top"><span class="lg-rec-ic" aria-hidden="true">' + st[1] + '</span><div><h2>' + st[2] + '</h2><p>' + st[3] + '</p></div></div>' +
      '<dl class="lg-rec-n"><div><dt>Incassi registrati</dt><dd>' + fe(ri.totale) + '</dd></div><div><dt>Vendite registrate</dt><dd>' + fe(ri.vendite) + '</dd></div><div><dt>Differenza</dt><dd>' + fe(ri.differenza, { segno: true }) + '</dd></div></dl>' +
      (avv ? '<ul class="lg-rec-avv">' + avv + '</ul>' : '') +
      (r.vendute.length ? '<details class="lg-bl-det" data-k="rec"' + (BS.open.rec ? ' open' : '') + '><summary>Pagamento per scarpa (' + paiaN(r.vendute.length) + ' vendute)</summary>' +
        '<p class="lg-bl-small">Una scarpa risulta pagata solo se un incasso la indica. ' + (ri.nonAssociato ? fe(ri.nonAssociato) + ' di incassi non sono collegati a scarpe specifiche.' : '') + '</p>' +
        '<div class="lg-bl-tw"><table class="lg-bl-t"><thead><tr><th>Paio</th><th>Modello</th><th>Consegna</th><th class="num">Prezzo</th><th class="num">Incassato</th><th>Stato</th></tr></thead><tbody>' + rows + '</tbody></table></div></details>' : '') +
      '</section>';
  }

  /* ---------------- saldi individuali ---------------- */
  function rigaS(l, v, formula, cls) { return '<div' + (cls ? ' class="' + cls + '"' : '') + '><dt>' + l + (formula ? tip(formula) : '') + '</dt><dd>' + v + '</dd></div>'; }
  function personaCard(k, r) {
    var p = r.persone[k], c = r.config, n = nome(k), s = sgn(p.saldo);
    var stato = p.saldo > 0 ? 'Da ricevere' : p.saldo < 0 ? 'Da versare' : 'In pari';
    var bp = k === 'andrea' ? c.quotaAndreaBp : c.quotaBennyBp;
    return '<article class="lg-pc st-' + s + '"><header><h3><span class="lg-pc-av av-' + k + '" aria-hidden="true">' + n.charAt(0) + '</span>' + n + '</h3><span class="lg-pc-st">' + stato + '</span></header>' +
      '<div class="lg-pc-big">' + (p.saldo ? fe(Math.abs(p.saldo)) : fe(0)) + '</div><dl class="lg-pc-rows">' +
      rigaS('Totale incassato personalmente', fe(p.incassato), 'Somma degli incassi registrati come ricevuti da ' + n + '.') +
      rigaS('Capitale anticipato', fe(p.anticipo), 'Dalle impostazioni dei bilanci' + (c.anticipiFonte === 'gestionale' ? ' (dato del gestionale: acquisto anticipato da Benny).' : '.')) +
      rigaS('Capitale da recuperare', fe(p.capitale) + (p.capitaleInMagazzino ? '<small>+ ' + fe(p.capitaleInMagazzino) + ' ancora in magazzino</small>' : ''), 'Capitale anticipato meno la parte ancora ferma nelle paia da vendere (divisa in proporzione agli anticipi). A fine vendite coincide con l’anticipo.') +
      rigaS('Quota di profitto (' + pctBp(bp) + ')', fe(p.quotaProfitto), 'Profitto distribuibile × ' + pctBp(bp) + '. Il centesimo di arrotondamento, se c’è, va a Benny.') +
      rigaS('Compensi aggiuntivi', k === 'benny' ? fe(p.compensi) + '<small>' + r.conteggi.spedite + ' spedite × ' + fe(c.compensoSpedizione) + '</small>' : '<span class="lg-na">—</span>', 'Solo Benny: ' + fe(c.compensoSpedizione) + ' per ogni paio venduto e spedito.') +
      rigaS('Valore scarpe trattenute', p.trattenute ? '−' + fe(p.trattenute) : fe(0), 'Scarpe tenute da ' + n + ', al prezzo di acquisto: valgono come denaro già ricevuto.') +
      rigaS('Totale spettante in denaro', fe(p.spettanteDenaro), 'Capitale da recuperare + quota di profitto + compensi − scarpe trattenute.', 'tot') +
      rigaS('Saldo attuale', '<b class="' + s + '">' + fe(p.saldo, { segno: true }) + '</b>', 'Totale spettante in denaro − incassato personalmente. Positivo: deve ricevere. Negativo: deve versare.', 'tot') +
      '</dl></article>';
  }
  function saldiHTML(r, ch) {
    var g = r.gigi.quota, gt = r.gigi.trattenute || 0, gs = r.gigi.saldo, c = r.config, sg = ch ? ch.snapshot.gigi : null;
    var liq = sg ? (sg.saldo > 0 ? 'Liquidazione definita alla chiusura: riceve ' + fe(sg.saldo) + '.' : sg.saldo < 0 ? 'Alla chiusura deve versare ' + fe(-sg.saldo) + ' per le scarpe tenute.' : 'Alla chiusura è in pari.')
      : (g ? 'Maturata, da liquidare solo alla chiusura del bilancio.' : 'Nessuna quota maturata finora (profitto netto non positivo).') + (gt ? ' Le scarpe che ha tenuto sono scalate dalla quota.' : '');
    return '<section id="bl-saldi" class="lg-bl-sec"><h2 class="lg-bl-h2">Bilanci individuali' + (ch ? '' : ' <span class="lg-bl-tag">Provvisori</span>') + '</h2><div class="lg-pcs">' +
      personaCard('andrea', r) + personaCard('benny', r) +
      '<article class="lg-pc lg-pc-gigi st-' + sgn(gs) + '"><header><h3><span class="lg-pc-av av-gigi" aria-hidden="true">G</span>Gigi</h3><span class="lg-pc-st">' + (gs < 0 ? 'Da versare' : ch ? 'Liquidazione definita' : 'Da liquidare a fine vendite') + '</span></header>' +
      '<div class="lg-pc-big">' + fe(Math.abs(gs)) + '</div><dl class="lg-pc-rows">' +
      rigaS('Quota maturata (' + pctBp(c.gigiBp) + ')', fe(g), 'max(0, profitto netto ' + fe(r.economia.netto) + ') × ' + pctBp(c.gigiBp) + '.') +
      (gt ? rigaS('Valore scarpe trattenute', '−' + fe(gt), 'Scarpe tenute da Gigi, al prezzo di acquisto: scalate dalla sua quota.') +
        rigaS('Saldo attuale', '<b class="' + sgn(gs) + '">' + fe(gs, { segno: true }) + '</b>', 'Quota maturata − scarpe trattenute. Positivo: deve ricevere. Negativo: deve versare.', 'tot') : '') +
      '</dl><p class="lg-bl-small">' + liq + '</p></article></div></section>';
  }

  /* ---------------- compensazione ---------------- */
  function compensazioneHTML(r, ch) {
    var t = ch ? ch.snapshot.trasferimenti : r.trasferimenti;
    var tot = sumBy(t, function (x) { return x.importo; });
    var h = '<section id="bl-comp" class="lg-box lg-bl-comp"><div class="lg-box-h"><h2>Compensazione finale' + tip('Ottimo esatto: si provano tutti i raggruppamenti possibili dei saldi per trovare il minor numero di bonifici; chi deve versare paga direttamente chi deve ricevere, quindi il totale trasferito è il minimo possibile.') + '</h2>' +
      '<span class="lg-bl-tag' + (ch ? ' eff' : '') + '">' + (ch ? 'Definitiva' : 'Provvisoria') + '</span></div>' +
      '<p class="lg-bl-small">' + (ch ? 'Bonifici da effettuare per chiudere i conti. La chiusura del bilancio non esegue alcun pagamento.' : 'Calcolata come se le vendite finissero oggi: è un’indicazione, non un pagamento da fare adesso.') + '</p>';
    if (!t.length) h += '<p class="lg-tr-none">Nessun bonifico necessario: tutti i saldi sono in pari.</p>';
    else h += '<ol class="lg-trs">' + t.map(function (x) {
      return '<li class="lg-tr"><span class="lg-tr-p av-' + x.da + '">' + nome(x.da) + '</span><span class="lg-tr-arr" aria-hidden="true"><b>' + fe(x.importo) + '</b><i></i></span><span class="lg-tr-p av-' + x.a + '">' + nome(x.a) + '</span>' +
        '<span class="lg-sr">' + nome(x.da) + ' → ' + nome(x.a) + ': ' + fe(x.importo) + '</span></li>';
    }).join('') + '</ol>';
    h += '<p class="lg-tr-sum"><b>' + t.length + '</b> ' + (t.length === 1 ? 'bonifico' : 'bonifici') + ' · totale trasferito <b>' + fe(tot) + '</b></p>';
    if (!ch && r.residuo) {
      h += '<p class="lg-bl-note">' + fe(Math.abs(r.residuo)) + (r.residuo > 0 ? ' non sono ancora stati incassati: i crediti sono ridotti in proporzione finché non arrivano.' : ' di incassi in più non sono spiegati dalle vendite: i debiti sono ridotti in proporzione finché la differenza non viene chiarita.') + '</p>';
    }
    return h + '</section>';
  }

  /* ---------------- dettaglio del calcolo ---------------- */
  function dettaglioHTML(r) {
    var e = r.economia, c = r.conteggi, cfg = r.config, P = r.persone;
    function row(n, l, f, v) { return '<tr><td class="lg-bl-n">' + n + '</td><th>' + l + '<small>' + f + '</small></th><td class="num">' + v + '</td></tr>'; }
    return '<details class="lg-box lg-bl-det" data-k="calc"' + (BS.open.calc ? ' open' : '') + '><summary><h2>Dettaglio del calcolo, passo per passo</h2></summary><div class="lg-bl-tw"><table class="lg-bl-t lg-bl-calc"><tbody>' +
      row(1, 'Ricavo complessivo delle vendite', 'Somma dei prezzi di vendita di ' + paiaN(c.vendute), fe(e.ricavi)) +
      row(2, 'Costo di acquisto delle vendute', 'Prezzo pagato + quota spedizione d’acquisto → profitto lordo ' + fe(e.lordo), '−' + fe(e.costoVenduto)) +
      row(3, 'Compenso spedizioni di Benny', c.spedite + ' paia spedite × ' + fe(cfg.compensoSpedizione) + ' (' + c.mano + ' a mano: nessun compenso)', fe(e.compensoSpedizioni)) +
      row(4, 'Profitto netto', 'Profitto lordo − compenso spedizioni', fe(e.netto)) +
      row(5, 'Quota Gigi', 'max(0, profitto netto) × ' + pctBp(cfg.gigiBp), fe(e.gigi)) +
      row(6, 'Profitto distribuibile', 'Netto − Gigi → Andrea ' + fe(e.quotaAndrea) + ' (' + pctBp(cfg.quotaAndreaBp) + '), Benny ' + fe(e.quotaBenny) + ' (' + pctBp(cfg.quotaBennyBp) + ')', fe(e.distribuibile)) +
      row(7, 'Quota personale di Benny', 'Quota di profitto + compenso spedizioni', fe(e.quotaBenny + e.compensoSpedizioni)) +
      row(8, 'Restituzione del capitale', 'Anticipi Andrea ' + fe(cfg.anticipi.andrea) + ' + Benny ' + fe(cfg.anticipi.benny) + ' − capitale in magazzino ' + fe(e.magazzinoCosto), fe(P.andrea.capitale + P.benny.capitale)) +
      row(9, 'Scarpe trattenute (già ricevute)', 'Andrea ' + fe(e.trattenute.andrea) + ' · Benny ' + fe(e.trattenute.benny) + ' · Gigi ' + fe(e.trattenute.gigi) + ', al prezzo di acquisto', fe(e.trattenute.andrea + e.trattenute.benny + e.trattenute.gigi)) +
      row(10, 'Incassi già ricevuti', 'Andrea ' + fe(P.andrea.incassato) + ' · Benny ' + fe(P.benny.incassato), fe(r.incassi.totale)) +
      row(11, 'Saldi individuali', 'Andrea ' + fe(r.saldi.andrea, { segno: true }) + ' · Benny ' + fe(r.saldi.benny, { segno: true }) + ' · Gigi ' + fe(r.saldi.gigi, { segno: true }), 'Somma ' + fe(r.residuo)) +
      '</tbody></table></div><p class="lg-bl-small">Tutti i calcoli sono in centesimi interi: nessun errore di arrotondamento. La somma dei saldi deve essere zero per poter chiudere; durante le vendite può differire per gli incassi mancanti o in eccesso.</p></details>';
  }

  /* ---------------- incassi ---------------- */
  function incassiHTML(lock) {
    return '<section id="bl-inc" class="lg-box lg-bl-inc"><div class="lg-box-h"><h2>Incassi registrati <small>' + S.incassi.length + '</small></h2>' +
      (lock ? '' : '<button type="button" class="lg-btn primary" id="bl-inc-new">+ Registra incasso</button>') + '</div>' +
      '<p class="lg-bl-small">Chi riceve un pagamento da un cliente lo registra qui. Gli incassi sono indipendenti dalle vendite: registrare una vendita non crea un incasso e viceversa.</p>' +
      '<div id="bl-inc-formwrap" hidden></div>' +
      '<div class="lg-tools lg-bl-filters"><select id="bl-f-p" aria-label="Filtra per persona"><option value="">Andrea e Benny</option><option value="andrea">Solo Andrea</option><option value="benny">Solo Benny</option></select>' +
      '<label>Dal <input type="date" id="bl-f-da" aria-label="Dalla data"></label><label>Al <input type="date" id="bl-f-a" aria-label="Alla data"></label>' +
      '<button type="button" class="lg-link" id="bl-f-reset" hidden>Azzera filtri</button></div>' +
      '<p class="lg-countbar" id="bl-inc-count" aria-live="polite"></p>' +
      '<div class="lg-bl-tw"><table class="lg-bl-t lg-bl-inct"><thead><tr><th>Data</th><th>Ricevuto da</th><th class="num">Importo</th><th>Scarpe</th><th>Nota</th><th><span class="lg-sr">Azioni</span></th></tr></thead><tbody id="bl-inc-body"></tbody></table></div></section>';
  }
  function renderIncassi(r, lock) {
    var body = $('#bl-inc-body'); if (!body) return;
    var list = S.incassi.filter(function (x) {
      return (!BS.persona || x.persona === BS.persona) && (!BS.da || x.data >= BS.da) && (!BS.a || x.data <= BS.a);
    }).sort(function (a, b) { return String(b.data).localeCompare(String(a.data)) || String(b.creato || '').localeCompare(String(a.creato || '')); });
    var filtrato = BS.persona || BS.da || BS.a;
    var tot = sumBy(list, function (x) { return x.importo_cent; });
    $('#bl-inc-count').textContent = (filtrato ? list.length + ' di ' + S.incassi.length : list.length) + (list.length === 1 ? ' incasso' : ' incassi') + ' · totale ' + fe(tot);
    $('#bl-f-reset').hidden = !filtrato;
    if (!list.length) { body.innerHTML = '<tr><td colspan="6" class="lg-empty">' + (S.incassi.length ? 'Nessun incasso corrisponde ai filtri.' : 'Nessun incasso registrato.') + '</td></tr>'; return; }
    body.innerHTML = list.map(function (x) {
      var pi = r.incassi.perIncasso[x.id] || { righe: [], nonAttribuito: 0 };
      var sc = (x.paia || []).map(function (id) {
        var pp = r.incassi.perPaio[id];
        return '<a href="#/' + esc(id) + '" class="lg-bl-chip' + (pp ? ' ' + PAG_ST[pp.stato][0] : ' bad') + '" title="' + esc(pp ? PAG_ST[pp.stato][1] : 'Non venduta') + '">' + esc(id) + '</a>';
      }).join(' ');
      if (pi.conScarpe && pi.nonAttribuito > 0) sc += '<small class="lg-warn-t">' + fe(pi.nonAttribuito) + ' oltre il prezzo</small>';
      return '<tr><td data-l="Data">' + dataIt(x.data) + '</td><td data-l="Ricevuto da"><span class="lg-bl-who-b av-' + x.persona + '">' + nome(x.persona) + '</span></td>' +
        '<td data-l="Importo" class="num"><b>' + fe(x.importo_cent) + '</b></td><td data-l="Scarpe">' + (sc || '<span class="lg-na">—</span>') + '</td>' +
        '<td data-l="Nota">' + (x.nota ? esc(x.nota) : '<span class="lg-na">—</span>') + '</td>' +
        '<td class="lg-bl-act">' + (lock ? '' : '<button type="button" class="lg-link" data-edit="' + esc(x.id) + '">Modifica</button><button type="button" class="lg-link lg-del" data-del="' + esc(x.id) + '">Elimina</button>') + '</td></tr>';
    }).join('');
  }
  function incassoForm(x, r) {
    x = x || { persona: BL.PERSONE.indexOf(BL_DI[S.chi]) !== -1 ? BL_DI[S.chi] : '', importo_cent: 0, data: oggi(), nota: '', paia: [] };
    var ids = r.vendute.map(function (v) { return v.id; });
    (x.paia || []).forEach(function (id) { if (ids.indexOf(id) === -1) ids.push(id); });
    var items = ids.map(function (id) {
      var v = r.vendute.filter(function (y) { return y.id === id; })[0], p = byId(id) || { id: id, nome: '' }, pp = r.incassi.perPaio[id];
      var info = v ? (v.vendita ? 'venduta a ' + fe(v.vendita) + ' · incassati ' + fe(pp.attribuito) : 'prezzo di vendita mancante') : 'non risulta venduta';
      return '<label class="lg-bl-pair" data-s="' + esc([id, p.nome, p.acquirente, p.taglia].join(' ').toLowerCase()) + '"><input type="checkbox" name="paia" value="' + esc(id) + '"' + ((x.paia || []).indexOf(id) !== -1 ? ' checked' : '') + '>' +
        '<span><b>' + esc(id) + '</b> ' + esc(p.nome) + (p.taglia ? ' · Tg ' + esc(p.taglia) : '') + (p.acquirente ? ' · ' + esc(p.acquirente) : '') + '<small>' + info + '</small></span>' +
        (pp ? '<span class="lg-bl-badge ' + PAG_ST[pp.stato][0] + '">' + PAG_ST[pp.stato][1] + '</span>' : '') + '</label>';
    }).join('');
    return '<form class="lg-bl-form" id="bl-inc-form" novalidate data-id="' + esc(x.id || '') + '"><h3>' + (x.id ? 'Modifica incasso' : 'Nuovo incasso') + '</h3>' +
      '<fieldset class="lg-bl-who"><legend>Ricevuto da</legend>' + BL.PERSONE.map(function (k) {
        return '<label><input type="radio" name="persona" value="' + k + '"' + (x.persona === k ? ' checked' : '') + '><span>' + nome(k) + '</span></label>';
      }).join('') + '</fieldset>' +
      '<div class="lg-fgrid"><label class="lg-f"><span>Importo (€)</span><input name="importo" inputmode="decimal" autocomplete="off" placeholder="Es. 230,00" value="' + (x.importo_cent ? centsIn(x.importo_cent) : '') + '"></label>' +
      '<label class="lg-f"><span>Data</span><input type="date" name="data" value="' + esc(x.data || oggi()) + '"></label>' +
      '<label class="lg-f wide"><span>Nota (facoltativa)</span><input name="nota" maxlength="500" value="' + esc(x.nota || '') + '" placeholder="Es. PayPal da Mario, contanti alla consegna…"></label></div>' +
      '<fieldset class="lg-bl-pairs"><legend>Scarpe pagate con questo incasso (facoltativo)</legend>' +
      (ids.length ? '<input type="search" id="bl-pair-q" placeholder="Filtra per ID, modello, acquirente…" aria-label="Filtra scarpe"><div class="lg-bl-pairlist">' + items + '</div>'
        : '<p class="lg-empty">Nessuna scarpa venduta nell’inventario.</p>') + '</fieldset>' +
      '<p class="lg-bl-err" id="bl-inc-err" role="alert" hidden></p>' +
      '<div class="lg-form-foot"><button type="button" class="lg-btn" id="bl-inc-cancel">Annulla</button> <button type="submit" class="lg-btn primary">' + (x.id ? 'Salva modifiche' : 'Registra incasso') + '</button></div></form>';
  }
  function apriFormIncasso(x, r) {
    var wrap = $('#bl-inc-formwrap');
    wrap.innerHTML = incassoForm(x, r); wrap.hidden = false; S.editing = true;
    var f = $('#bl-inc-form', wrap), q = $('#bl-pair-q', wrap), err = $('#bl-inc-err', wrap);
    wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(function () { var i = $('input[name=persona]:checked', f) ? f.importo : $('input[name=persona]', f); if (i) i.focus({ preventScroll: true }); }, 250);
    if (q) q.addEventListener('input', function () {
      var t = q.value.trim().toLowerCase();
      $$('.lg-bl-pair', f).forEach(function (l) { l.hidden = !!t && l.dataset.s.indexOf(t) === -1 && !$('input', l).checked; });
    });
    function chiudi() { wrap.hidden = true; wrap.innerHTML = ''; S.editing = false; if (S.pendingRefresh) { S.pendingRefresh = false; rerender(); } else showSyncBadge(); }
    $('#bl-inc-cancel', f).onclick = chiudi;
    f.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var per = ($('input[name=persona]:checked', f) || {}).value, imp = BL.parseEuro(f.importo.value), data = f.data.value, msg = [];
      if (!per) msg.push('indica chi ha ricevuto il pagamento');
      if (imp == null || imp <= 0) msg.push('inserisci un importo valido maggiore di zero (es. 230,50)');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) msg.push('inserisci la data');
      if (msg.length) { err.textContent = 'Controlla: ' + msg.join('; ') + '.'; err.hidden = false; return; }
      var row = { persona: per, importo_cent: imp, data: data, nota: f.nota.value.trim() || null, paia: $$('input[name=paia]:checked', f).map(function (c) { return c.value; }) };
      var id = f.dataset.id, btn = $('button[type=submit]', f);
      btn.disabled = true; btn.textContent = 'Salvataggio…';
      (id ? S.be.updIncasso(id, row) : S.be.addIncasso(row)).then(function () {
        S.be.notify({ bilanci: true });
        toast(id ? 'Incasso modificato' : 'Incasso di ' + fe(imp) + ' registrato');
        wrap.hidden = true; S.editing = false; S.pendingRefresh = false;
        return refresh();
      }).catch(function (e) {
        err.textContent = 'Salvataggio non riuscito: ' + (e.message || e); err.hidden = false;
        btn.disabled = false; btn.textContent = id ? 'Salva modifiche' : 'Registra incasso';
      });
    });
  }
  function eliminaIncasso(id) {
    var x = incassoById(id); if (!x) return;
    if (!confirm('Eliminare l’incasso di ' + BL.formatEuro(x.importo_cent).replace(' ', ' ') + ' ricevuto da ' + nome(x.persona) + ' il ' + dataIt(x.data) + '?\n\nL’operazione non si può annullare.')) return;
    S.be.delIncasso(id).then(function () { S.be.notify({ bilanci: true }); toast('Incasso eliminato'); return refresh(); })
      .catch(function (e) { toast('Eliminazione non riuscita: ' + (e.message || e), true); });
  }

  /* ---------------- scarpe trattenute ---------------- */
  function trattenuteHTML(r, lock) {
    var cols = BL.PARTECIPANTI.map(function (k) {
      var list = r.trattenute.filter(function (x) { return x.trattenutaDa === k; });
      var tot = sumBy(list, function (x) { return x.costo; });
      return '<div class="lg-tt"><h3><span class="lg-pc-av av-' + k + '" aria-hidden="true">' + nome(k).charAt(0) + '</span>' + nome(k) + ' <small>' + paiaN(list.length) + '</small></h3>' +
        (list.length ? '<ul class="lg-tt-list">' + list.map(function (x) {
          var p = byId(x.id) || x;
          return '<li><a class="lg-ph lg-tt-ph" href="#/' + esc(x.id) + '"><img src="' + foto(p) + '" alt="' + esc(x.nome) + '" loading="lazy" width="1200" height="900"></a>' +
            '<div class="lg-tt-b"><span class="lg-id">' + esc(x.id) + '</span><b class="lg-tt-n">' + esc(x.nome) + '</b><span>Taglia <b>' + esc(x.taglia) + '</b></span></div>' +
            '<div class="lg-tt-v"><b>' + fe(x.costo) + '</b><small>pagato ' + fe(x.pagato) + ' + sped. ' + fe(x.quotaSpedizione) + '</small>' +
            (lock ? '' : '<button type="button" class="lg-link lg-del" data-untrat="' + esc(x.id) + '">Rimetti in vendita</button>') + '</div></li>';
        }).join('') + '</ul>' : '<p class="lg-empty">Nessuna scarpa trattenuta.</p>') +
        '<p class="lg-tt-tot"><span>Valore complessivo</span><b>' + fe(tot) + '</b></p></div>';
    }).join('');
    var add = '';
    if (!lock && r.disponibili.length) {
      add = '<form class="lg-tt-add" id="bl-tt-add"><span>Segna una scarpa come trattenuta:</span><select name="paio" aria-label="Scarpa" required><option value="">Scegli il paio…</option>' +
        r.disponibili.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.id + ' · Tg ' + x.taglia + ' · ' + shortName(x.nome) + ' · ' + BL.formatEuro(x.costo).replace(' ', ' ')) + '</option>'; }).join('') +
        '</select><select name="chi" aria-label="Trattenuta da" required><option value="">da…</option>' + BL.PARTECIPANTI.map(function (k) { return '<option value="' + k + '">' + nome(k) + '</option>'; }).join('') + '</select><button class="lg-btn">Segna</button></form>';
    }
    return '<section id="bl-tratt" class="lg-box"><div class="lg-box-h"><h2>Scarpe trattenute personalmente' + tip('Una scarpa trattenuta vale il suo prezzo di acquisto (pagato + quota spedizione) e viene scalata dal saldo di chi l’ha tenuta, come denaro già ricevuto. Non è una vendita e non genera incassi mancanti.') + '</h2></div>' +
      '<p class="lg-bl-small">Il dato viene dall’inventario (stato “Tenuta”, pulsante “La tiene uno di voi?” nella scheda del paio): modificarlo qui o lì è la stessa cosa.</p>' +
      '<div class="lg-tts">' + cols + '</div>' + add + '</section>';
  }
  // Stesso meccanismo della scheda del paio: stato "tenuta" + tenuta_da (chiave del socio)
  function setTrattenuta(id, chi) {
    var p = byId(id); if (!p) return;
    var d = clone(p);
    if (chi) { d.stato = 'tenuta'; d.tenuta_da = SOCIO_DI[chi]; d.data_tenuta = oggi(); }
    else { d.stato = 'disponibile'; delete d.tenuta_da; delete d.data_tenuta; }
    savePaio(d, chi ? 'Tenuta da ' + nome(chi) : 'Rimessa in vendita').catch(function () {});
  }

  /* ---------------- proiezione ---------------- */
  function proiezioneHTML(r) {
    var n = r.conteggi.disponibili;
    var h = '<section id="bl-proi" class="lg-box lg-bl-proi"><div class="lg-box-h"><h2>Proiezione a fine vendite</h2><span class="lg-bl-tag proi">Stima · non sono dati effettivi</span></div>';
    if (!n) return h + '<p class="lg-bl-small">Tutte le paia sono già vendute o trattenute: i valori sopra sono già quelli finali.</p></section>';
    var avg = r.conteggi.vendute ? Math.round(r.economia.ricavi / r.conteggi.vendute) : 20000;
    var val = BS.prezzoMedio != null ? BS.prezzoMedio : avg;
    return h + '<p class="lg-bl-small">Ipotesi: le ' + paiaN(n) + ' ancora disponibili vengono vendute e spedite al prezzo medio indicato' + (r.conteggi.vendute ? ' (di default, la media delle vendite fatte finora)' : '') + '. Le trattenute restano come sono.</p>' +
      '<label class="lg-f lg-bl-proi-in"><span>Prezzo medio previsto per paio (€)</span><input id="bl-proi-p" inputmode="decimal" autocomplete="off" value="' + centsIn(val) + '"></label>' +
      '<div class="lg-bl-kpis proi" id="bl-proi-out"></div></section>';
  }
  function aggiornaProiezione() {
    var inp = $('#bl-proi-p'), out = $('#bl-proi-out'); if (!inp || !out) return;
    var c = BL.parseEuro(inp.value);
    if (c == null || c < 0) { out.innerHTML = '<p class="lg-bl-err">Inserisci un prezzo valido.</p>'; return; }
    BS.prezzoMedio = c;
    var p = BL.proiezione(bilanciInput(), c), e = p.economia;
    function k(l, v, s, cls) { return '<div class="lg-kpi"><span class="lg-kpi-l">' + l + '</span><b class="' + (cls || '') + '">' + v + '</b><small>' + s + '</small></div>'; }
    out.innerHTML = k('Ricavi stimati', fe(e.ricavi), paiaN(p.conteggi.vendute) + ' vendute in totale') +
      k('Profitto netto stimato', fe(e.netto), 'compenso spedizioni ' + fe(e.compensoSpedizioni), sgn(e.netto)) +
      k('Gigi stimato', fe(e.gigi), 'quota sul netto') +
      k('Andrea stimato', fe(e.quotaAndrea), 'quota di profitto', sgn(e.quotaAndrea)) +
      k('Benny stimato', fe(e.quotaBenny + e.compensoSpedizioni), 'quota ' + fe(e.quotaBenny) + ' + spedizioni', sgn(e.quotaBenny + e.compensoSpedizioni));
  }

  /* ---------------- impostazioni ---------------- */
  function impostazioniHTML(r, lock) {
    var c = r.config, tot = r.economia.costoTotale;
    function f(name, label, val, hint) {
      return '<label class="lg-f"><span>' + label + '</span><input name="' + name + '" inputmode="decimal" autocomplete="off" value="' + esc(val) + '"' + (lock ? ' disabled' : '') + '>' + (hint ? '<small>' + hint + '</small>' : '') + '</label>';
    }
    return '<details id="bl-imp" class="lg-box lg-bl-det lg-bl-imp" data-k="imp"' + (BS.open.imp ? ' open' : '') + '><summary><h2>Impostazioni</h2><small>Gigi ' + pctBp(c.gigiBp) + ' · Andrea/Benny ' + pctBp(c.quotaAndreaBp) + '/' + pctBp(c.quotaBennyBp) +
      ' · ' + fe(c.compensoSpedizione) + ' a spedizione · anticipi ' + fe(c.anticipi.andrea) + ' / ' + fe(c.anticipi.benny) + '</small></summary>' +
      '<form id="bl-imp-form" novalidate><div class="lg-fgrid">' +
      f('gigi', 'Quota Gigi (% del profitto netto)', String(c.gigiBp / 100).replace('.', ','), 'Predefinito: 5%') +
      f('andrea', 'Quota Andrea (% del distribuibile)', String(c.quotaAndreaBp / 100).replace('.', ','), 'A Benny va il resto: <b id="bl-imp-benny">' + pctBp(c.quotaBennyBp) + '</b>. Predefinito: 50%') +
      f('comp', 'Compenso Benny per paio spedito (€)', centsIn(c.compensoSpedizione), 'Predefinito: 7 €') +
      f('antA', 'Capitale anticipato da Andrea (€)', centsIn(c.anticipi.andrea)) +
      f('antB', 'Capitale anticipato da Benny (€)', centsIn(c.anticipi.benny)) +
      '</div><p class="lg-bl-small" id="bl-imp-check"></p><p class="lg-bl-err" id="bl-imp-err" role="alert" hidden></p>' +
      (lock ? '<p class="lg-bl-small">Le impostazioni sono bloccate' + (chiusuraAttiva() ? ' perché il bilancio è chiuso.' : '.') + '</p>' :
        '<div class="lg-form-foot"><button type="button" class="lg-btn" id="bl-imp-def">Valori predefiniti</button> <button type="submit" class="lg-btn primary">Salva impostazioni</button></div>') +
      '</form><p class="lg-bl-small">Costo totale delle paia: <b>' + fe(tot) + '</b>. ' +
      (c.anticipiFonte === 'gestionale' ? 'Gli anticipi non sono mai stati salvati: sono presi dal gestionale (acquisto anticipato da Benny).' : 'Anticipi salvati nelle impostazioni condivise.') + '</p></details>';
  }
  function bindImpostazioni(r) {
    var f = $('#bl-imp-form'); if (!f || !f.gigi) return;
    var tot = r.economia.costoTotale, chk = $('#bl-imp-check'), err = $('#bl-imp-err');
    function leggi() {
      return { gigi: BL.pctToBp(f.gigi.value), andrea: BL.pctToBp(f.andrea.value), comp: BL.parseEuro(f.comp.value), antA: BL.parseEuro(f.antA.value), antB: BL.parseEuro(f.antB.value) };
    }
    function check() {
      var v = leggi(), ant = (v.antA || 0) + (v.antB || 0);
      $('#bl-imp-benny').textContent = v.andrea == null ? '—' : pctBp(10000 - v.andrea);
      chk.innerHTML = 'Somma degli anticipi: <b>' + fe(ant) + '</b> ' + (ant === tot ? '<span class="lg-ok">✓ uguale al costo totale</span>' : '<span class="lg-warn-t">≠ costo totale (' + fe(tot) + '): il bilancio non potrà essere chiuso</span>');
    }
    f.addEventListener('input', function () { S.editing = true; check(); });
    check();
    var def = $('#bl-imp-def');
    if (def) def.onclick = function () {
      var d = BL.DEFAULTS;
      f.gigi.value = String(d.gigi_percentuale).replace('.', ','); f.andrea.value = String(d.quota_andrea_percentuale); f.comp.value = centsIn(d.compenso_spedizione_cent);
      f.antA.value = '0'; f.antB.value = centsIn(BL.toCents((S.imp.acquisto || {}).totale));
      S.editing = true; check();
    };
    f.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var v = leggi(), msg = [];
      if (v.gigi == null) msg.push('quota Gigi tra 0 e 100');
      if (v.andrea == null) msg.push('quota Andrea tra 0 e 100');
      if (v.comp == null || v.comp < 0) msg.push('compenso per spedizione valido');
      if (v.antA == null || v.antA < 0 || v.antB == null || v.antB < 0) msg.push('anticipi validi (0 se nessuno)');
      if (msg.length) { err.textContent = 'Controlla: ' + msg.join('; ') + '.'; err.hidden = false; return; }
      if (v.antA + v.antB !== tot && !confirm('La somma degli anticipi (' + BL.formatEuro(v.antA + v.antB) + ') è diversa dal costo totale delle paia (' + BL.formatEuro(tot) + ').\nSalvare comunque? Il bilancio non potrà essere chiuso finché non coincidono.')) return;
      var val = { gigi_percentuale: v.gigi / 100, quota_andrea_percentuale: v.andrea / 100, compenso_spedizione_cent: v.comp, anticipi_cent: { andrea: v.antA, benny: v.antB }, aggiornato: new Date().toISOString() };
      var btn = $('button[type=submit]', f); btn.disabled = true;
      S.be.saveImp('bilanci', val).then(function () {
        S.be.notify({ bilanci: true }); toast('Impostazioni salvate'); S.editing = false; S.pendingRefresh = false; return refresh();
      }).catch(function (e) { err.textContent = 'Salvataggio non riuscito: ' + (e.message || e); err.hidden = false; btn.disabled = false; });
    });
  }

  /* ---------------- chiusura ---------------- */
  function chiusuraHTML(r, v, ch, attivi) {
    var h = '<section id="bl-chiusura" class="lg-box lg-bl-close"><div class="lg-box-h"><h2>Chiusura definitiva del bilancio</h2></div>';
    if (ch) {
      return h + '<p class="lg-bl-small">Chiuso il ' + esc(fmtTs(ch.chiuso_il)) + ' da ' + esc(nome(ch.chiuso_da)) + '. Lo snapshot conserva tutti i dati e i calcoli usati per la liquidazione.</p>' +
        '<div class="lg-bl-exp"><button type="button" class="lg-btn primary" data-export="pdf">Esporta PDF</button><button type="button" class="lg-btn" data-export="csv">Esporta CSV</button></div></section>';
    }
    h += '<p class="lg-bl-small">Si può chiudere solo quando tutti i controlli sono superati. La chiusura salva uno snapshot definitivo e non esegue alcun pagamento.</p><ul class="lg-chk">' +
      v.controlli.map(function (x) {
        return '<li class="' + (x.ok ? 'ok' : 'ko') + '"><span class="lg-chk-i" aria-hidden="true">' + (x.ok ? '✓' : '✕') + '</span><div><b>' + esc(x.label) + '</b><span class="lg-sr">' + (x.ok ? ' — superato' : ' — non superato') + '</span>' + (x.dettaglio ? '<small>' + esc(x.dettaglio) + '</small>' : '') + '</div></li>';
      }).join('') + '</ul>' +
      '<div class="lg-bl-exp"><button type="button" class="lg-btn primary" id="bl-close"' + (v.ok && attivi ? '' : ' disabled') + '>Chiudi bilancio</button>' +
      '<button type="button" class="lg-btn" data-export="pdf">PDF provvisorio</button><button type="button" class="lg-btn" data-export="csv">CSV provvisorio</button></div>' +
      (!attivi ? '<p class="lg-bl-small">Prima applica la migrazione del database (vedi avviso in alto).</p>' : '') + '</section>';
    return h;
  }
  function bannerChiusura(ch, r) {
    var s = ch.snapshot || {};
    var cambiato = JSON.stringify([s.saldi, s.trasferimenti, s.economia]) !== JSON.stringify([r.saldi, r.trasferimenti, r.economia]);
    return '<section class="lg-bl-closed"><div><b>Bilancio chiuso il ' + esc(fmtTs(ch.chiuso_il)) + ' da ' + esc(nome(ch.chiuso_da)) + '.</b> ' +
      'Incassi, trattenute e impostazioni sono bloccati. I bonifici definitivi sono indicati nella compensazione finale.' +
      (cambiato ? '<p class="lg-ferr">Dopo la chiusura sono cambiati dati nell’inventario: i valori qui sotto sono ricalcolati, ma la liquidazione resta quella dello snapshot (vedi bonifici ed export). Se serve correggere, riapri il bilancio.</p>' : '') +
      '</div><div class="lg-bl-exp"><button type="button" class="lg-btn" data-export="pdf">Esporta PDF</button><button type="button" class="lg-btn" data-export="csv">Esporta CSV</button>' +
      '<button type="button" class="lg-link" id="bl-riapri">Riapri bilancio</button></div></section>';
  }
  function riepilogoHTML(r) {
    return '<div class="lg-bl-riep">' + BL.riepilogo(r).map(function (s) {
      return '<table class="lg-bl-t"><caption>' + esc(s.titolo) + '</caption><tbody>' + s.righe.map(function (x) {
        return '<tr><th>' + esc(x[0]) + '</th><td class="num">' + fe(x[1]) + '</td></tr>';
      }).join('') + '</tbody></table>';
    }).join('') + '</div>';
  }
  function dialogo(html, onOk) {
    var dlg = document.createElement('dialog'); dlg.className = 'lg-bl-dlg';
    dlg.innerHTML = '<form method="dialog" novalidate>' + html + '<p class="lg-bl-err" role="alert" hidden></p>' +
      '<div class="lg-form-foot"><button value="annulla" class="lg-btn">Annulla</button> <button type="button" class="lg-btn primary" data-ok>Conferma</button></div></form>';
    root.appendChild(dlg); S.editing = true;
    var err = $('.lg-bl-err', dlg), ok = $('[data-ok]', dlg);
    // Invio in un campo non deve chiudere la finestra senza conferma
    $('form', dlg).addEventListener('submit', function (e) { if (!e.submitter || e.submitter.value !== 'annulla') { e.preventDefault(); if (!ok.disabled) ok.click(); } });
    dlg.addEventListener('close', function () {
      dlg.remove(); S.editing = false;
      if (S.pendingRefresh) { S.pendingRefresh = false; rerender(); } else showSyncBadge();
    });
    ok.onclick = function () {
      err.hidden = true; ok.disabled = true;
      Promise.resolve().then(function () { return onOk($('form', dlg)); }).then(function () { dlg.close(); })
        .catch(function (e) { err.textContent = e.message || String(e); err.hidden = false; ok.disabled = false; });
    };
    dlg.showModal();
    return dlg;
  }
  function apriChiusura(rMostrato) {
    var t = rMostrato.trasferimenti;
    var dlg = dialogo('<h2>Conferma la chiusura del bilancio</h2><p class="lg-bl-small">Controlla il riepilogo. Dopo la conferma viene salvato uno snapshot definitivo con tutti i dati e i calcoli. Nessun pagamento viene eseguito.</p>' +
      riepilogoHTML(rMostrato) + '<h3>Bonifici da effettuare (' + t.length + ')</h3><ul class="lg-bl-dlg-tr">' +
      (t.length ? t.map(function (x) { return '<li><b>' + nome(x.da) + ' → ' + nome(x.a) + '</b>: ' + fe(x.importo) + '</li>'; }).join('') : '<li>Nessun bonifico necessario.</li>') + '</ul>' +
      '<label class="lg-f"><span>Chi sta chiudendo il bilancio?</span><select name="chi">' + chiOpzioni(false) + '</select></label>' +
      '<label class="lg-f-check"><input type="checkbox" name="conferma"><span>Ho verificato importi e bonifici: chiudi definitivamente.</span></label>', function (f) {
      if (!f.chi.value) throw new Error('Indica chi sta chiudendo il bilancio.');
      if (!f.conferma.checked) throw new Error('Spunta la conferma per procedere.');
      S.busy = true;
      // Ricarico i dati dal server: si chiude solo se nel frattempo nessuno ha cambiato nulla.
      return refresh().then(function () {
        S.busy = false;
        var input = bilanciInput(), r = BL.calcola(input);
        if (JSON.stringify([r.saldi, r.trasferimenti, r.economia]) !== JSON.stringify([rMostrato.saldi, rMostrato.trasferimenti, rMostrato.economia])) {
          throw new Error('Nel frattempo qualcuno ha modificato i dati: chiudi questa finestra e ricontrolla il riepilogo.');
        }
        var snap = BL.creaSnapshot(input, r, { chiuso_il: new Date().toISOString(), chiuso_da: f.chi.value });
        return S.be.addChiusura({ chiuso_il: snap.chiuso_il, chiuso_da: f.chi.value, snapshot: snap });
      }, function (e) { S.busy = false; throw e; }).then(function () {
        S.be.notify({ bilanci: true }); toast('Bilancio chiuso: snapshot definitivo salvato');
        return refresh();   // con la finestra aperta il ridisegno avviene alla chiusura
      });
    });
    dlg.classList.add('wide');
  }
  function apriRiapertura(ch) {
    dialogo('<h2>Riaprire il bilancio?</h2><p class="lg-bl-small">La chiusura del ' + esc(fmtTs(ch.chiuso_il)) + ' verrà annullata ma lo snapshot resta salvato nello storico. Incassi, trattenute e impostazioni tornano modificabili.</p>' +
      '<label class="lg-f"><span>Chi riapre?</span><select name="chi">' + chiOpzioni(false) + '</select></label>' +
      '<label class="lg-f"><span>Motivo</span><input name="motivo" maxlength="300" placeholder="Es. incasso registrato due volte"></label>', function (f) {
      if (!f.chi.value) throw new Error('Indica chi riapre il bilancio.');
      if (!f.motivo.value.trim()) throw new Error('Scrivi il motivo della riapertura.');
      return S.be.annullaChiusura(ch.id, { annullata_il: new Date().toISOString(), annullata_da: f.chi.value, motivo_annullamento: f.motivo.value.trim() }).then(function () {
        S.be.notify({ bilanci: true }); toast('Bilancio riaperto'); return refresh();
      });
    });
  }

  /* ---------------- export ---------------- */
  function fonteExport() {
    var ch = chiusuraAttiva();
    if (ch) return { r: ch.snapshot, incassi: ch.snapshot.incassi, definitivo: true, titolo: 'DEFINITIVO', data: 'Chiuso il ' + fmtTs(ch.chiuso_il) + ' da ' + nome(ch.chiuso_da) };
    var input = bilanciInput();
    return { r: BL.calcola(input), incassi: input.incassi, definitivo: false, titolo: 'PROVVISORIO (vendite in corso)', data: 'Situazione al ' + fmtTs(new Date().toISOString()) };
  }
  function scarica(blob, nomeFile) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nomeFile; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function nomeExport(src, ext) { return 'bilancio-' + (src.definitivo ? 'definitivo' : 'provvisorio') + '-' + oggi() + '.' + ext; }
  function esportaCSV() {
    var src = fonteExport();
    scarica(new Blob(['﻿' + BL.csv(src.r, { titolo: src.titolo, data: src.data, incassi: src.incassi })], { type: 'text/csv;charset=utf-8' }), nomeExport(src, 'csv'));
  }
  function esportaPDF() {
    var src = fonteExport(), r = src.r;
    toast('Preparazione del PDF…');
    return loadScript(PDF_LIB).then(function () {
      var doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
      var X = 16, R = 194, y = 18;
      function txt(s) { return String(s == null ? '' : s).replace(/ /g, ' ').replace(/[−–]/g, '-').replace(/→/g, '->').replace(/[’‘]/g, "'"); }
      function money(c) { return txt(BL.formatEuro(c)).replace('€', 'EUR'); }   // i font standard del PDF non garantiscono il simbolo €
      function spazio(h) { if (y + h > 282) { doc.addPage(); y = 18; } }
      function titolo(s) { spazio(14); y += 4; doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.text(txt(s), X, y); y += 2; doc.setDrawColor(180); doc.line(X, y, R, y); y += 5; }
      function riga(l, v, bold) {
        spazio(6); doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(10);
        var lines = doc.splitTextToSize(txt(l), 130); doc.text(lines, X, y); if (v != null) doc.text(txt(v), R, y, { align: 'right' }); y += 5 * lines.length;
      }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.text('Bilancio vendite Golden Goose', X, y); y += 7;
      doc.setFontSize(11); doc.text(txt(src.titolo), X, y); y += 5;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90); doc.text(txt(src.data + ' · Generato il ' + fmtTs(new Date().toISOString())), X, y); doc.setTextColor(0); y += 4;
      BL.riepilogo(r).forEach(function (s) {
        titolo(s.titolo);
        s.righe.forEach(function (x, i) { riga(x[0], money(x[1]), /Profitto (netto|distribuibile)|Totale spettante|Da ricevere|Da versare/.test(x[0]) || (s.titolo === 'Conto economico' && i === 2)); });
      });
      titolo('Bonifici (' + r.trasferimenti.length + ')');
      if (!r.trasferimenti.length) riga('Nessun bonifico necessario.');
      r.trasferimenti.forEach(function (t) { riga(nome(t.da) + ' -> ' + nome(t.a), money(t.importo), true); });
      if (!src.definitivo) { spazio(10); doc.setFontSize(8.5); doc.setTextColor(120); doc.text(txt('Compensazione provvisoria: indicazione, non un pagamento da effettuare ora.'), X, y + 1); doc.setTextColor(0); y += 6; }
      var paia = BL.righeExport(r);
      var tr = paia.filter(function (p) { return p.tipo === 'trattenuta'; });
      titolo('Scarpe trattenute (' + tr.length + ')');
      if (!tr.length) riga('Nessuna.');
      tr.forEach(function (p) { riga(p.id + ' · ' + p.nome + ' · Tg ' + p.taglia + ' · ' + (p.trattenuta_da ? nome(p.trattenuta_da) : 'persona da indicare'), money(p.costo_cent)); });
      var ve = paia.filter(function (p) { return p.tipo === 'venduta'; });
      titolo('Vendite (' + ve.length + ')');
      ve.forEach(function (p) { riga(p.id + ' · ' + p.nome + ' · Tg ' + p.taglia + ' · ' + (BL.CONSEGNE[p.consegna] || ''), money(p.vendita_cent)); });
      var inc = (src.incassi || []).slice().sort(function (a, b) { return String(a.data).localeCompare(String(b.data)); });
      titolo('Incassi (' + inc.length + ')');
      inc.forEach(function (x) { riga(dataIt(x.data) + ' · ' + nome(x.persona) + ((x.paia || []).length ? ' · ' + x.paia.join(', ') : '') + (x.nota ? ' · ' + x.nota : ''), money(x.importo_cent)); });
      var n = doc.getNumberOfPages();
      for (var i = 1; i <= n; i++) { doc.setPage(i); doc.setFontSize(8); doc.setTextColor(140); doc.text('Pagina ' + i + ' di ' + n, R, 290, { align: 'right' }); }
      doc.save(nomeExport(src, 'pdf'));
    }).catch(function (e) { toast('PDF non generato: ' + (e.message || e), true); });
  }

  /* ---------------- tooltip (formule e grafici) ---------------- */
  var tipBox = null;
  function showTip(el) {
    if (!tipBox) { tipBox = document.createElement('div'); tipBox.className = 'lg-tipbox'; tipBox.setAttribute('role', 'tooltip'); document.body.appendChild(tipBox); }
    tipBox.textContent = el.dataset.tip; tipBox.style.display = 'block'; tipBox._for = el;
    var b = el.getBoundingClientRect(), w = tipBox.offsetWidth, hh = tipBox.offsetHeight;
    var x = Math.min(Math.max(8, b.left + b.width / 2 - w / 2), window.innerWidth - w - 8), y = b.top - hh - 8;
    if (y < 8) y = b.bottom + 8;
    tipBox.style.left = x + 'px'; tipBox.style.top = y + 'px';
  }
  function hideTip() { if (tipBox) { tipBox.style.display = 'none'; tipBox._for = null; } }

  function bindBilanci(r, lock) {
    if (!BS.bound) {
      BS.bound = true;
      root.addEventListener('mouseover', function (e) { var t = e.target.closest && e.target.closest('[data-tip]'); if (t && root.contains(t)) showTip(t); });
      root.addEventListener('mouseout', function (e) { var t = e.target.closest && e.target.closest('[data-tip]'); if (t && !t.contains(e.relatedTarget) && document.activeElement !== t) hideTip(); });
      root.addEventListener('focusin', function (e) { var t = e.target.closest && e.target.closest('[data-tip]'); if (t) showTip(t); else hideTip(); });
      root.addEventListener('focusout', function (e) { if (e.target.closest && e.target.closest('[data-tip]')) hideTip(); });
      root.addEventListener('click', function (e) {
        var t = e.target.closest && e.target.closest('.lg-ftip');
        if (t) { e.preventDefault(); if (tipBox && tipBox._for === t && tipBox.style.display === 'block') hideTip(); else showTip(t); }
      });
      window.addEventListener('scroll', hideTip, { passive: true });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideTip(); });
    }
    hideTip();
    $$('[data-jump]', root).forEach(function (b) {
      b.onclick = function () { var el = document.getElementById(b.dataset.jump); if (!el) return; if (el.tagName === 'DETAILS') el.open = true; el.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    });
    $$('details[data-k]', root).forEach(function (d) { d.addEventListener('toggle', function () { BS.open[d.dataset.k] = d.open; }); });

    var fp = $('#bl-f-p'), fda = $('#bl-f-da'), fa = $('#bl-f-a');
    fp.value = BS.persona; fda.value = BS.da; fa.value = BS.a;
    function filtra() { BS.persona = fp.value; BS.da = fda.value; BS.a = fa.value; renderIncassi(r, lock); }
    [fp, fda, fa].forEach(function (el) { el.addEventListener('input', filtra); el.addEventListener('change', filtra); });
    $('#bl-f-reset').onclick = function () { fp.value = fda.value = fa.value = ''; filtra(); };
    renderIncassi(r, lock);
    $('#bl-inc-body').addEventListener('click', function (e) {
      var ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
      if (ed) apriFormIncasso(incassoById(ed.dataset.edit), r);
      if (del) eliminaIncasso(del.dataset.del);
    });
    var nb = $('#bl-inc-new'); if (nb) nb.onclick = function () { apriFormIncasso(null, r); };

    var add = $('#bl-tt-add');
    if (add) add.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!add.paio.value || !add.chi.value) { toast('Scegli il paio e chi lo trattiene', true); return; }
      var p = byId(add.paio.value);
      if (confirm('Segnare ' + p.id + ' (' + p.nome + ', Tg ' + p.taglia + ') come trattenuta da ' + nome(add.chi.value) + '?\nVarrà nel bilancio al prezzo di acquisto.')) setTrattenuta(p.id, add.chi.value);
    });
    $$('[data-untrat]', root).forEach(function (b) {
      b.onclick = function () { var p = byId(b.dataset.untrat); if (p && confirm('Rimettere in vendita ' + p.id + ' (oggi tenuta da ' + nome(BL.classifica(p).trattenutaDa || '—') + ')?')) setTrattenuta(p.id, null); };
    });

    var pi = $('#bl-proi-p');
    if (pi) { pi.addEventListener('input', aggiornaProiezione); aggiornaProiezione(); }
    bindImpostazioni(r);

    var cb = $('#bl-close'); if (cb) cb.onclick = function () { apriChiusura(r); };
    var ra = $('#bl-riapri'); if (ra) ra.onclick = function () { apriRiapertura(chiusuraAttiva()); };
    $$('[data-export]', root).forEach(function (b) { b.onclick = function () { if (b.dataset.export === 'pdf') esportaPDF(); else esportaCSV(); }; });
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
