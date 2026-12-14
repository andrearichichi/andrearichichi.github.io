/* =====================================================================
   Bilanci — logica finanziaria (nessun DOM, nessun accesso al backend)
   - Tutti gli importi sono CENTESIMI INTERI: niente virgola mobile sui soldi.
   - Le percentuali sono punti base interi (5% = 500).
   - Usato dal browser (window.LgBilanci) e dai test (Node o JavaScriptCore).
   ===================================================================== */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LgBilanci = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PERSONE = ['andrea', 'benny'];
  var PARTECIPANTI = ['andrea', 'benny', 'gigi'];
  var NOMI = { andrea: 'Andrea', benny: 'Benny', gigi: 'Gigi' };
  var STATI_VENDUTI = ['venduto', 'spedito', 'concluso'];
  var SPEDIZIONE = 'Spedizione';
  var A_MANO = 'A mano';
  var DEFAULTS = { gigi_percentuale: 5, quota_andrea_percentuale: 50, compenso_spedizione_cent: 700 };

  /* ---------------- numeri e importi ---------------- */
  function isInt(n) { return typeof n === 'number' && isFinite(n) && Math.floor(n) === n; }
  function sum(a, f) { var s = 0; for (var i = 0; i < a.length; i++) s += f ? f(a[i]) : a[i]; return s; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function groupIt(s) { return s.replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function cmpId(a, b) { return String(a.id).localeCompare(String(b.id), undefined, { numeric: true }); }
  function uniq(a) { var o = []; (a || []).forEach(function (x) { if (o.indexOf(x) === -1) o.push(x); }); return o; }

  /** Testo in euro scritto da una persona ("1.250,50", "1250.5", "€ 12") → centesimi, o null se non valido. */
  function parseEuro(v) {
    if (typeof v === 'number') return isFinite(v) ? Math.round(parseFloat((v * 100).toFixed(6))) : null;
    var s = String(v == null ? '' : v).replace(/[\s €]|EUR/gi, '');
    if (!s) return null;
    var neg = s.charAt(0) === '-' || s.charAt(0) === '−';
    if (neg) s = s.slice(1);
    var lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
    var intPart, dec = '';
    if (lastDot !== -1 && lastComma !== -1) {
      var sep = lastDot > lastComma ? '.' : ',', thou = sep === '.' ? ',' : '.';
      var i = s.lastIndexOf(sep);
      intPart = s.slice(0, i); dec = s.slice(i + 1);
      if (!new RegExp('^\\d{1,3}(\\' + thou + '\\d{3})*$').test(intPart)) return null;
      intPart = intPart.split(thou).join('');
    } else if (lastComma !== -1) {
      if (s.indexOf(',') !== lastComma) return null;
      intPart = s.slice(0, lastComma); dec = s.slice(lastComma + 1);
    } else if (lastDot !== -1) {
      if (/^\d{1,3}(\.\d{3})+$/.test(s)) intPart = s.split('.').join('');   // "1.250" = milleduecentocinquanta
      else if (s.indexOf('.') !== lastDot) return null;
      else { intPart = s.slice(0, lastDot); dec = s.slice(lastDot + 1); }
    } else intPart = s;
    if (intPart === '') intPart = '0';
    if (!/^\d+$/.test(intPart) || !/^\d{0,2}$/.test(dec)) return null;
    var c = parseInt(intPart, 10) * 100 + (dec ? parseInt((dec + '0').slice(0, 2), 10) : 0);
    if (!isFinite(c) || c > 9e15) return null;
    return neg ? -c : c;
  }

  /** Valore in euro proveniente dall'inventario (numero o stringa) → centesimi (0 se assente). */
  function toCents(v) {
    if (v == null || v === '') return 0;
    var c = parseEuro(v);
    return c == null ? 0 : c;
  }

  /** Centesimi → "1.250,00 €" (formato italiano). opt.segno: mostra "+" per i positivi. */
  function formatEuro(c, opt) {
    c = Math.round(c || 0);
    var a = Math.abs(c);
    var s = groupIt(String(Math.floor(a / 100))) + ',' + pad2(a % 100) + ' €';
    if (c < 0) return '−' + s;
    return opt && opt.segno && c > 0 ? '+' + s : s;
  }

  /** Percentuale (5, "5,5") → punti base interi (500, 550), o null se fuori da 0–100. */
  function pctToBp(p) {
    var c = typeof p === 'number' ? Math.round(parseFloat((p * 100).toFixed(6))) : parseEuro(p);
    return c == null || c < 0 || c > 10000 ? null : c;
  }
  function bpToPct(bp) { return bp / 100; }

  /** Quota percentuale di un importo, arrotondata al centesimo (metà lontano da zero), solo aritmetica intera. */
  function quota(cents, bp) {
    var n = Math.abs(cents) * bp, q = Math.floor(n / 10000), r = n - q * 10000;
    if (r * 2 >= 10000) q++;
    return cents < 0 ? -q : q;
  }

  /**
   * Divide un importo intero in parti proporzionali ai pesi, senza perdere centesimi
   * (metodo dei resti maggiori; a parità vince l'indice più basso). La somma è sempre esatta.
   */
  function allocate(total, weights) {
    var n = weights.length;
    if (!n) return [];
    if (total < 0) return allocate(-total, weights).map(function (x) { return x ? -x : 0; });
    var w = weights.map(function (x) { return Math.max(0, x || 0); }), sw = sum(w);
    if (!sw) { w = weights.map(function () { return 1; }); sw = n; }
    var base = [], rem = [], used = 0;
    w.forEach(function (x, i) {
      var b = Math.floor(total * x / sw);
      base.push(b); rem.push({ i: i, r: total * x - b * sw }); used += b;
    });
    rem.sort(function (a, b) { return b.r - a.r || a.i - b.i; });
    for (var k = 0; k < total - used; k++) base[rem[k].i]++;
    return base;
  }

  /* ---------------- inventario ---------------- */

  /** Costo reale di ogni paio = prezzo pagato + quota della spedizione d'acquisto (divisa al centesimo). */
  function costiPaia(paia, acquisto) {
    var ord = paia.slice().sort(cmpId);
    var quote = allocate(toCents((acquisto || {}).spedizione), ord.map(function () { return 1; }));
    var out = {};
    ord.forEach(function (p, i) { out[p.id] = { pagato: toCents(p.pagato), quotaSpedizione: quote[i], costo: toCents(p.pagato) + quote[i] }; });
    return out;
  }

  /**
   * Classifica un paio per il bilancio.
   * tipo: venduta | trattenuta | disponibile
   * Le scarpe tenute sono quelle con stato "tenuta" nell'inventario; tenuta_da usa le chiavi dei soci
   * del gestionale (andrea, benedetto, gianluigi). trattenutaDa = null se la persona non è indicata.
   * consegna (solo vendute): spedita | mano | in_attesa (venduta ma non ancora consegnata) | non_classificata
   * Stesse regole dell'inventario per la quota spedizioni di Benny.
   */
  var SOCI = { andrea: 'andrea', benedetto: 'benny', benny: 'benny', gianluigi: 'gigi', gigi: 'gigi' };
  function classifica(p) {
    var tenuta = p.stato === 'tenuta';
    var tr = tenuta ? SOCI[String(p.tenuta_da || '').toLowerCase()] || null : null;
    var venduto = STATI_VENDUTI.indexOf(p.stato) !== -1;
    var consegna = null;
    if (tenuta) return { tipo: 'trattenuta', trattenutaDa: tr, conflitto: false, consegna: null };
    if (venduto) {
      if (p.stato === 'venduto') consegna = 'in_attesa';
      else if (p.modalita_consegna === A_MANO) consegna = 'mano';
      else if (p.modalita_consegna === SPEDIZIONE || p.stato === 'spedito' || p.data_spedizione || p.tracking) consegna = 'spedita';
      else consegna = 'non_classificata';
    }
    return { tipo: venduto ? 'venduta' : 'disponibile', trattenutaDa: null, conflitto: false, consegna: consegna };
  }

  /* ---------------- impostazioni ---------------- */

  /**
   * Impostazioni salvate (chiave "bilanci") → valori interi validati.
   * Se gli anticipi non sono mai stati impostati, usa il dato già presente nel gestionale:
   * il capitale dell'acquisto (acquisto.totale) è stato anticipato da Benny.
   */
  function normalizzaConfig(raw, acquisto) {
    raw = raw || {};
    var errori = [];
    var gigiBp = pctToBp(raw.gigi_percentuale != null ? raw.gigi_percentuale : DEFAULTS.gigi_percentuale);
    var qaBp = pctToBp(raw.quota_andrea_percentuale != null ? raw.quota_andrea_percentuale : DEFAULTS.quota_andrea_percentuale);
    var comp = raw.compenso_spedizione_cent != null ? raw.compenso_spedizione_cent : DEFAULTS.compenso_spedizione_cent;
    if (gigiBp == null) { errori.push('Percentuale di Gigi non valida'); gigiBp = 0; }
    if (qaBp == null) { errori.push('Percentuale di divisione Andrea/Benny non valida'); qaBp = 5000; }
    if (!isInt(comp) || comp < 0) { errori.push('Compenso per spedizione non valido'); comp = 0; }
    var ant = raw.anticipi_cent, fonte = 'impostazioni';
    if (!ant) { ant = { andrea: 0, benny: toCents((acquisto || {}).totale) }; fonte = 'gestionale'; }
    var anticipi = {};
    PERSONE.forEach(function (k) {
      var v = ant[k] == null ? 0 : ant[k];
      if (!isInt(v) || v < 0) { errori.push('Anticipo di ' + NOMI[k] + ' non valido'); v = 0; }
      anticipi[k] = v;
    });
    return { gigiBp: gigiBp, quotaAndreaBp: qaBp, quotaBennyBp: 10000 - qaBp, compensoSpedizione: comp, anticipi: anticipi, anticipiFonte: fonte, errori: errori };
  }

  /* ---------------- riconciliazione incassi ↔ vendite ---------------- */

  function cmpIncasso(a, b) {
    return String(a.data || '').localeCompare(String(b.data || '')) ||
      String(a.creato || '').localeCompare(String(b.creato || '')) || String(a.id).localeCompare(String(b.id));
  }

  /**
   * Gli incassi sono indipendenti dalle vendite. Quando un incasso indica una o più scarpe,
   * il suo importo viene attribuito a quelle scarpe nell'ordine indicato, senza mai superare
   * il prezzo di vendita residuo: la stessa vendita non può risultare pagata due volte e
   * lo stesso pagamento non può coprire più del suo importo.
   */
  function riconcilia(vendute, incassi) {
    var dovuto = {}, attribuito = {}, collegati = {};
    vendute.forEach(function (v) { dovuto[v.id] = v.vendita; attribuito[v.id] = 0; });
    var perIncasso = {}, avvisi = [], perPersona = { andrea: 0, benny: 0 };
    var totale = 0, associato = 0;
    incassi.slice().sort(cmpIncasso).forEach(function (inc) {
      var importo = inc.importo_cent, resto = importo, righe = [];
      totale += importo;
      if (perPersona[inc.persona] != null) perPersona[inc.persona] += importo;
      var paia = uniq(inc.paia);
      paia.forEach(function (pid) {
        if (!Object.prototype.hasOwnProperty.call(dovuto, pid)) { avvisi.push({ tipo: 'non_venduta', incasso: inc.id, paio: pid }); return; }
        (collegati[pid] = collegati[pid] || []).push(inc.id);
        var q = Math.max(0, Math.min(resto, dovuto[pid] - attribuito[pid]));
        attribuito[pid] += q; resto -= q;
        righe.push({ paio: pid, importo: q });
      });
      if (paia.length) {
        associato += importo - resto;
        if (resto > 0) avvisi.push({ tipo: 'eccedente', incasso: inc.id, importo: resto });
      }
      perIncasso[inc.id] = { righe: righe, nonAttribuito: resto, conScarpe: paia.length > 0 };
    });
    var perPaio = {};
    vendute.forEach(function (v) {
      var a = attribuito[v.id], stato;
      if (!v.vendita) stato = 'senza_prezzo';
      else if (a >= v.vendita) stato = 'pagata';
      else if (a > 0) stato = 'parziale';
      else stato = collegati[v.id] ? 'da_incassare' : 'non_associata';
      perPaio[v.id] = { attribuito: a, residuo: Math.max(0, v.vendita - a), stato: stato, incassi: collegati[v.id] || [] };
    });
    var R = sum(vendute, function (v) { return v.vendita; });
    var diff = totale - R;
    return {
      totale: totale, perPersona: perPersona, associato: associato, nonAssociato: totale - associato,
      vendite: R, differenza: diff, stato: diff === 0 ? 'verde' : diff < 0 ? 'arancione' : 'rosso',
      perIncasso: perIncasso, perPaio: perPaio, avvisi: avvisi
    };
  }

  /* ---------------- compensazione ottimale ---------------- */

  /**
   * Trasferimenti che azzerano i saldi (positivo = deve ricevere, negativo = deve versare).
   * Ottimo esatto, non greedy generico:
   *  - Numero di bonifici minimo = (partecipanti con saldo ≠ 0) − (massimo numero di gruppi
   *    disgiunti a somma zero). I gruppi si trovano provando TUTTI i sottoinsiemi (bitmask DP).
   *  - Dentro ogni gruppo chi deve versare paga direttamente chi deve ricevere: nessuno fa da
   *    intermediario, quindi l'importo totale trasferito è la somma dei crediti (il minimo possibile).
   */
  function compensa(saldi) {
    var ids = PARTECIPANTI.filter(function (k) { return saldi[k]; })
      .concat(Object.keys(saldi).filter(function (k) { return PARTECIPANTI.indexOf(k) === -1 && saldi[k]; }));
    ids.forEach(function (k) { if (!isInt(saldi[k])) throw new Error('Saldo non intero per ' + k); });
    if (sum(ids, function (k) { return saldi[k]; }) !== 0) throw new Error('La somma dei saldi non è zero: compensazione impossibile');
    var n = ids.length;
    if (n > 16) throw new Error('Troppi partecipanti');
    var full = (1 << n) - 1, somme = new Array(full + 1), best = new Array(full + 1), scelta = new Array(full + 1);
    somme[0] = 0;
    for (var m = 1; m <= full; m++) { var lb = m & -m; somme[m] = somme[m ^ lb] + saldi[ids[Math.log2(lb)]]; }
    best[0] = 0;
    for (m = 1; m <= full; m++) {
      if (somme[m] !== 0) continue;
      var low = m & -m, rest = m ^ low;
      // sottoinsiemi di m che contengono il bit più basso
      for (var s = rest; ; s = (s - 1) & rest) {
        var g = s | low;
        if (somme[g] === 0 && best[m ^ g] != null && (best[m] == null || best[m ^ g] + 1 > best[m])) { best[m] = best[m ^ g] + 1; scelta[m] = g; }
        if (s === 0) break;
      }
    }
    var trasferimenti = [];
    for (m = full; m; m ^= scelta[m]) {
      var gruppo = [];
      for (var b = 0; b < n; b++) if (scelta[m] & (1 << b)) gruppo.push({ id: ids[b], v: saldi[ids[b]] });
      var cred = gruppo.filter(function (x) { return x.v > 0; }).sort(function (a, b) { return b.v - a.v; });
      var deb = gruppo.filter(function (x) { return x.v < 0; }).map(function (x) { return { id: x.id, v: -x.v }; }).sort(function (a, b) { return b.v - a.v; });
      var i = 0, j = 0;
      while (i < deb.length && j < cred.length) {
        var q = Math.min(deb[i].v, cred[j].v);
        trasferimenti.push({ da: deb[i].id, a: cred[j].id, importo: q });
        deb[i].v -= q; cred[j].v -= q;
        if (!deb[i].v) i++;
        if (!cred[j].v) j++;
      }
    }
    trasferimenti.sort(function (x, y) { return PARTECIPANTI.indexOf(x.da) - PARTECIPANTI.indexOf(y.da) || PARTECIPANTI.indexOf(x.a) - PARTECIPANTI.indexOf(y.a); });
    if (!verificaTrasferimenti(saldi, trasferimenti)) throw new Error('Compensazione incoerente');
    return trasferimenti;
  }

  /** true se i trasferimenti portano esattamente a zero tutti i saldi. */
  function verificaTrasferimenti(saldi, trasferimenti) {
    var r = {};
    Object.keys(saldi).forEach(function (k) { r[k] = saldi[k]; });
    for (var i = 0; i < trasferimenti.length; i++) {
      var t = trasferimenti[i];
      if (!isInt(t.importo) || t.importo <= 0 || t.da === t.a) return false;
      r[t.da] = (r[t.da] || 0) + t.importo; r[t.a] = (r[t.a] || 0) - t.importo;
    }
    return Object.keys(r).every(function (k) { return r[k] === 0; });
  }

  /**
   * Durante le vendite la somma dei saldi può non essere zero (un cliente non ha ancora pagato,
   * oppure c'è un incasso in più). Per la compensazione PROVVISORIA lo scarto resta in sospeso:
   * se mancano soldi, i crediti vengono ridotti in proporzione; se ce ne sono in più, i debiti.
   */
  function saldiCompensabili(saldi, residuo) {
    var out = {};
    Object.keys(saldi).forEach(function (k) { out[k] = saldi[k]; });
    if (!residuo) return out;
    var lato = residuo > 0 ? function (v) { return v > 0; } : function (v) { return v < 0; };
    var keys = Object.keys(saldi).filter(function (k) { return lato(saldi[k]); });
    var tagli = allocate(Math.abs(residuo), keys.map(function (k) { return Math.abs(saldi[k]); }));
    keys.forEach(function (k, i) { out[k] = saldi[k] - (residuo > 0 ? tagli[i] : -tagli[i]); });
    return out;
  }

  /* ---------------- calcolo completo ---------------- */

  /**
   * input: { paia, acquisto, incassi, config }
   *  - paia: righe dell'inventario (pagato, vendita in euro; stato; modalita_consegna; trattenuta)
   *  - incassi: { id, persona, importo_cent, data, nota, paia: [id…] }
   *  - config: impostazioni salvate (vedi normalizzaConfig)
   */
  function calcola(input) {
    var acquisto = input.acquisto || {};
    var cfg = normalizzaConfig(input.config, acquisto);
    var incassi = (input.incassi || []).filter(function (x) { return x && isInt(x.importo_cent); });
    var paia = (input.paia || []).slice().sort(cmpId);
    var costi = costiPaia(paia, acquisto);

    var righe = paia.map(function (p) {
      var c = classifica(p), k = costi[p.id];
      return {
        id: p.id, nome: p.nome || '', codice: p.codice || '', taglia: p.taglia, sesso: p.sesso || '', stato: p.stato,
        modalita: p.modalita_consegna || '', tipo: c.tipo, consegna: c.consegna, trattenutaDa: c.trattenutaDa, conflitto: c.conflitto,
        pagato: k.pagato, quotaSpedizione: k.quotaSpedizione, costo: k.costo, listino: toCents(p.listino),
        vendita: c.tipo === 'venduta' ? (isInt(p._venditaCent) ? p._venditaCent : toCents(p.vendita)) : 0
      };
    });
    var vendute = righe.filter(function (r) { return r.tipo === 'venduta'; });
    var trattenute = righe.filter(function (r) { return r.tipo === 'trattenuta'; });
    var disponibili = righe.filter(function (r) { return r.tipo === 'disponibile'; });
    function n(c) { return vendute.filter(function (r) { return r.consegna === c; }).length; }
    function nT(k) { return trattenute.filter(function (r) { return r.trattenutaDa === k; }).length; }

    // 1–7: profitto e quote
    var ricavi = sum(vendute, function (r) { return r.vendita; });
    var costoVenduto = sum(vendute, function (r) { return r.costo; });
    var costoTotale = sum(righe, function (r) { return r.costo; });
    var lordo = ricavi - costoVenduto;
    var nSpedite = n('spedita');
    var compenso = nSpedite * cfg.compensoSpedizione;
    var netto = lordo - compenso;
    var gigi = netto > 0 ? quota(netto, cfg.gigiBp) : 0;           // mai negativa
    var distribuibile = netto - gigi;                                 // può essere negativo: la perdita si divide
    var quotaA = quota(distribuibile, cfg.quotaAndreaBp);
    var quotaB = distribuibile - quotaA;                              // il centesimo di arrotondamento va a Benny

    // 8: capitale. Quello ancora fermo in magazzino rientrerà quando le scarpe saranno vendute o trattenute.
    var magazzino = sum(disponibili, function (r) { return r.costo; });
    var anticipiTot = cfg.anticipi.andrea + cfg.anticipi.benny;
    var capitale = allocate(anticipiTot - magazzino, [cfg.anticipi.andrea, cfg.anticipi.benny]);

    // 9–10: trattenute e incassi
    var tratt = { andrea: 0, benny: 0, gigi: 0 };
    trattenute.forEach(function (r) { if (r.trattenutaDa) tratt[r.trattenutaDa] += r.costo; });
    var ric = riconcilia(vendute, incassi);

    var persone = {};
    PERSONE.forEach(function (k, i) {
      var q = k === 'andrea' ? quotaA : quotaB, comp = k === 'benny' ? compenso : 0;
      var spettante = capitale[i] + q + comp;
      var denaro = spettante - tratt[k];
      persone[k] = {
        incassato: ric.perPersona[k], anticipo: cfg.anticipi[k], capitale: capitale[i], capitaleInMagazzino: cfg.anticipi[k] - capitale[i],
        quotaProfitto: q, compensi: comp, trattenute: tratt[k], spettante: spettante, spettanteDenaro: denaro, saldo: denaro - ric.perPersona[k]
      };
    });

    // 11: saldi e trasferimenti
    // Gigi: quota maturata meno le scarpe che ha tenuto (al prezzo di acquisto).
    var saldi = { andrea: persone.andrea.saldo, benny: persone.benny.saldo, gigi: gigi - tratt.gigi };
    var residuo = saldi.andrea + saldi.benny + saldi.gigi;
    var compensabili = saldiCompensabili(saldi, residuo);
    var trasferimenti = compensa(compensabili);

    return {
      config: cfg, righe: righe, vendute: vendute, trattenute: trattenute, disponibili: disponibili,
      conteggi: {
        totale: righe.length, vendute: vendute.length, trattenute: trattenute.length, disponibili: disponibili.length,
        spedite: nSpedite, mano: n('mano'), inAttesa: n('in_attesa'), nonClassificate: n('non_classificata'),
        trattenuteDa: { andrea: nT('andrea'), benny: nT('benny'), gigi: nT('gigi'), nessuno: nT(null) }
      },
      economia: {
        ricavi: ricavi, costoVenduto: costoVenduto, costoTotale: costoTotale, totaleAcquisto: toCents(acquisto.totale),
        lordo: lordo, compensoSpedizioni: compenso, netto: netto, gigi: gigi, distribuibile: distribuibile,
        quotaAndrea: quotaA, quotaBenny: quotaB, magazzinoCosto: magazzino, magazzinoListino: sum(disponibili, function (r) { return r.listino; }),
        anticipiTotale: anticipiTot, trattenute: tratt
      },
      incassi: ric, persone: persone, gigi: { quota: gigi, trattenute: tratt.gigi, saldo: gigi - tratt.gigi },
      saldi: saldi, residuo: residuo, saldiCompensabili: compensabili, trasferimenti: trasferimenti,
      completamento: righe.length ? (vendute.length + trattenute.length) / righe.length : 0
    };
  }

  /**
   * Proiezione (NON dati effettivi): le paia ancora disponibili vendute e spedite al prezzo medio indicato.
   * Restituisce solo grandezze economiche, mai bonifici.
   */
  function proiezione(input, prezzoMedioCent) {
    var paia = (input.paia || []).map(function (p) {
      if (classifica(p).tipo !== 'disponibile') return p;
      var q = {}; Object.keys(p).forEach(function (k) { q[k] = p[k]; });
      q.stato = 'spedito'; q.modalita_consegna = SPEDIZIONE; q._venditaCent = Math.max(0, prezzoMedioCent | 0);
      return q;
    });
    var r = calcola({ paia: paia, acquisto: input.acquisto, incassi: [], config: input.config });
    return { economia: r.economia, conteggi: r.conteggi, prezzoMedio: prezzoMedioCent, paiaStimate: (input.paia || []).filter(function (p) { return classifica(p).tipo === 'disponibile'; }).length };
  }

  /* ---------------- chiusura ---------------- */

  /** Controlli per la chiusura definitiva: ok solo se TUTTI sono superati. */
  function verificaChiusura(res) {
    var e = res.economia, c = res.conteggi, ctrl = [];
    function add(id, label, ok, dettaglio) { ctrl.push({ id: id, label: label, ok: !!ok, dettaglio: ok ? '' : dettaglio }); }
    function ids(a) { return a.map(function (r) { return r.id; }).join(', '); }

    add('inventario', 'Tutte le scarpe sono vendute o trattenute', c.disponibili === 0,
      c.disponibili + (c.disponibili === 1 ? ' paio ancora da vendere: ' : ' paia ancora da vendere: ') + ids(res.disponibili));

    var nonConsegnate = res.vendute.filter(function (r) { return r.consegna !== 'spedita' && r.consegna !== 'mano'; });
    add('consegne', 'Ogni vendita è spedita o consegnata a mano', !nonConsegnate.length,
      'Da classificare o ancora da consegnare: ' + ids(nonConsegnate));

    add('incassi', 'Gli incassi corrispondono alle vendite', res.incassi.differenza === 0,
      res.incassi.differenza < 0 ? 'Mancano ' + formatEuro(-res.incassi.differenza) + ' di incassi' : 'Incassi in eccesso di ' + formatEuro(res.incassi.differenza));

    var mancanti = [];
    var senzaPrezzo = res.vendute.filter(function (r) { return r.vendita <= 0; });
    if (senzaPrezzo.length) mancanti.push('prezzo di vendita mancante per ' + ids(senzaPrezzo));
    var senzaCosto = res.righe.filter(function (r) { return r.pagato <= 0; });
    if (senzaCosto.length) mancanti.push('prezzo di acquisto mancante per ' + ids(senzaCosto));
    if (e.totaleAcquisto <= 0) mancanti.push("totale dell'acquisto mancante");
    var senzaSocio = res.trattenute.filter(function (r) { return !r.trattenutaDa; });
    if (senzaSocio.length) mancanti.push('scarpe tenute senza indicare da chi: ' + ids(senzaSocio));
    var nonVend = res.incassi.avvisi.filter(function (a) { return a.tipo === 'non_venduta'; });
    if (nonVend.length) mancanti.push('incassi collegati a scarpe non vendute: ' + uniq(nonVend.map(function (a) { return a.paio; })).join(', '));
    if (res.config.errori.length) mancanti.push(res.config.errori.join('; '));
    add('dati', 'Nessun dato economico mancante', !mancanti.length, mancanti.join(' · '));

    var incoer = [];
    if (e.totaleAcquisto && e.costoTotale !== e.totaleAcquisto) incoer.push('costo delle paia (' + formatEuro(e.costoTotale) + ") diverso dal totale dell'acquisto (" + formatEuro(e.totaleAcquisto) + ')');
    if (e.anticipiTotale !== e.costoTotale) incoer.push('anticipi (' + formatEuro(e.anticipiTotale) + ') diversi dal costo totale (' + formatEuro(e.costoTotale) + ')');
    if (res.residuo !== 0) incoer.push('la somma dei saldi è ' + formatEuro(res.residuo) + ' invece di zero');
    if (!verificaTrasferimenti(res.saldiCompensabili, res.trasferimenti) || (res.residuo === 0 && !verificaTrasferimenti(res.saldi, res.trasferimenti))) incoer.push('i bonifici non azzerano i saldi');
    add('coerenza', 'I calcoli sono contabilmente coerenti', !incoer.length, incoer.join(' · '));

    return { ok: ctrl.every(function (x) { return x.ok; }), controlli: ctrl };
  }

  /** Snapshot definitivo: dati di partenza + tutti i risultati usati per la liquidazione. */
  function creaSnapshot(input, res, meta) {
    var v = verificaChiusura(res);
    if (!v.ok) throw new Error('Chiusura non consentita: ' + v.controlli.filter(function (x) { return !x.ok; }).map(function (x) { return x.label; }).join(', '));
    return {
      versione: 1, chiuso_il: meta.chiuso_il, chiuso_da: meta.chiuso_da,
      config: res.config, acquisto: input.acquisto || {},
      paia: res.righe.map(function (r) {
        return { id: r.id, nome: r.nome, codice: r.codice, taglia: r.taglia, stato: r.stato, tipo: r.tipo, consegna: r.consegna, trattenuta_da: r.trattenutaDa, costo_cent: r.costo, vendita_cent: r.vendita };
      }),
      incassi: (input.incassi || []).map(function (x) { return { id: x.id, persona: x.persona, importo_cent: x.importo_cent, data: x.data, nota: x.nota || '', paia: x.paia || [] }; }),
      conteggi: res.conteggi, economia: res.economia, persone: res.persone, gigi: res.gigi,
      saldi: res.saldi, trasferimenti: res.trasferimenti
    };
  }

  /** Riepilogo tabellare (usato per anteprima, CSV e PDF). Funziona sia sul calcolo sia su uno snapshot. */
  function riepilogo(r) {
    var e = r.economia, P = r.persone;
    function riga(l, v) { return [l, v]; }
    return [
      { titolo: 'Conto economico', righe: [
        riga('Ricavi delle vendite', e.ricavi), riga('Costo di acquisto delle scarpe vendute', -e.costoVenduto), riga('Profitto lordo', e.lordo),
        riga('Compenso spedizioni Benny (' + r.conteggi.spedite + ' paia)', -e.compensoSpedizioni), riga('Profitto netto', e.netto),
        riga('Quota Gigi', -e.gigi), riga('Profitto distribuibile', e.distribuibile)
      ] },
      { titolo: 'Andrea', righe: personaRighe(P.andrea) },
      { titolo: 'Benny', righe: personaRighe(P.benny) },
      { titolo: 'Gigi', righe: [riga('Quota maturata', r.gigi.quota), riga('Valore scarpe trattenute', -(r.gigi.trattenute || 0)), riga(r.gigi.saldo >= 0 ? 'Da ricevere' : 'Da versare', Math.abs(r.gigi.saldo))] }
    ];
    function personaRighe(p) {
      return [
        riga('Capitale anticipato', p.anticipo), riga('Capitale da recuperare', p.capitale), riga('Quota di profitto', p.quotaProfitto),
        riga('Compensi aggiuntivi', p.compensi), riga('Valore scarpe trattenute', -p.trattenute), riga('Totale spettante in denaro', p.spettanteDenaro),
        riga('Incassato personalmente', -p.incassato), riga(p.saldo >= 0 ? 'Da ricevere' : 'Da versare', Math.abs(p.saldo))
      ];
    }
  }

  function csvCell(v) { v = String(v == null ? '' : v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function centsCsv(c) { var a = Math.abs(c); return (c < 0 ? '-' : '') + Math.floor(a / 100) + ',' + pad2(a % 100); }

  /** Righe delle paia nel formato dello snapshot (funziona sia sul calcolo sia su uno snapshot salvato). */
  function righeExport(r) {
    if (r.paia) return r.paia;
    return r.righe.map(function (x) {
      return { id: x.id, nome: x.nome, codice: x.codice, taglia: x.taglia, stato: x.stato, tipo: x.tipo, consegna: x.consegna, trattenuta_da: x.trattenutaDa, costo_cent: x.costo, vendita_cent: x.vendita };
    });
  }
  var CONSEGNE = { spedita: 'Spedita', mano: 'Consegnata a mano', in_attesa: 'Da consegnare', non_classificata: 'Da classificare' };

  /** CSV (separatore ";", decimali con virgola: si apre direttamente in Excel italiano). meta.incassi: elenco incassi. */
  function csv(r, meta) {
    meta = meta || {};
    var L = [];
    function row() { L.push(Array.prototype.map.call(arguments, csvCell).join(';')); }
    row('Bilancio Golden Goose', meta.titolo || '');
    if (meta.data) row('Data', meta.data);
    row('');
    riepilogo(r).forEach(function (s) {
      row(s.titolo, 'Importo (EUR)');
      s.righe.forEach(function (x) { row(x[0], centsCsv(x[1])); });
      row('');
    });
    row('Bonifici', 'Da', 'A', 'Importo (EUR)');
    if (!r.trasferimenti.length) row('Nessun bonifico necessario');
    r.trasferimenti.forEach(function (t, i) { row(i + 1, NOMI[t.da], NOMI[t.a], centsCsv(t.importo)); });
    var paia = righeExport(r);
    row('');
    row('Vendite', 'Modello', 'Taglia', 'Consegna', 'Prezzo di vendita (EUR)', 'Costo di acquisto (EUR)');
    paia.filter(function (p) { return p.tipo === 'venduta'; }).forEach(function (p) { row(p.id, p.nome, p.taglia, CONSEGNE[p.consegna] || '', centsCsv(p.vendita_cent), centsCsv(p.costo_cent)); });
    row('');
    row('Scarpe trattenute', 'Modello', 'Taglia', 'Trattenuta da', 'Costo di acquisto (EUR)');
    paia.filter(function (p) { return p.tipo === 'trattenuta'; }).forEach(function (p) { row(p.id, p.nome, p.taglia, NOMI[p.trattenuta_da] || 'Da indicare', centsCsv(p.costo_cent)); });
    var disp = paia.filter(function (p) { return p.tipo === 'disponibile'; });
    if (disp.length) {
      row('');
      row('Ancora da vendere', 'Modello', 'Taglia', '', 'Costo di acquisto (EUR)');
      disp.forEach(function (p) { row(p.id, p.nome, p.taglia, '', centsCsv(p.costo_cent)); });
    }
    var inc = meta.incassi || r.incassi;
    if (inc && inc.length != null) {
      row('');
      row('Incassi', 'Ricevuto da', 'Importo (EUR)', 'Scarpe', 'Nota');
      inc.slice().sort(cmpIncasso).forEach(function (x) { row(x.data, NOMI[x.persona], centsCsv(x.importo_cent), (x.paia || []).join(' '), x.nota || ''); });
    }
    return L.join('\n');
  }

  return {
    PERSONE: PERSONE, PARTECIPANTI: PARTECIPANTI, NOMI: NOMI, DEFAULTS: DEFAULTS, SPEDIZIONE: SPEDIZIONE, A_MANO: A_MANO,
    parseEuro: parseEuro, toCents: toCents, formatEuro: formatEuro, pctToBp: pctToBp, bpToPct: bpToPct, quota: quota, allocate: allocate,
    costiPaia: costiPaia, classifica: classifica, normalizzaConfig: normalizzaConfig, riconcilia: riconcilia,
    compensa: compensa, verificaTrasferimenti: verificaTrasferimenti, saldiCompensabili: saldiCompensabili,
    calcola: calcola, proiezione: proiezione, verificaChiusura: verificaChiusura, creaSnapshot: creaSnapshot,
    riepilogo: riepilogo, righeExport: righeExport, csv: csv, CONSEGNE: CONSEGNE
  };
});
