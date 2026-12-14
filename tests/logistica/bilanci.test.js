/* Test della logica dei bilanci.
   Node:            node tests/logistica/bilanci.test.js
   JavaScriptCore:  jsc assets/logistica/bilanci-core.js tests/logistica/bilanci.test.js
   (oppure semplicemente: sh tests/logistica/run.sh) */
/* global LgBilanci, print, require, process */
var B = typeof require === 'function' ? require('../../assets/logistica/bilanci-core.js') : LgBilanci;
var log = typeof print === 'function' ? print : console.log;

var passed = 0, failed = [];
function test(name, fn) {
  try { fn(); passed++; log('  ✓ ' + name); }
  catch (e) { failed.push(name); log('  ✗ ' + name + '\n      ' + (e && e.message || e)); }
}
function eq(a, b, msg) {
  var A = JSON.stringify(a), Bb = JSON.stringify(b);
  if (A !== Bb) throw new Error((msg ? msg + ': ' : '') + 'atteso ' + Bb + ', ottenuto ' + A);
}
function ok(v, msg) { if (!v) throw new Error(msg || 'condizione falsa'); }
function throws(fn, msg) { var t = false; try { fn(); } catch (e) { t = true; } if (!t) throw new Error(msg || 'doveva lanciare un errore'); }

/* ---------------- fixture ---------------- */
function paio(id, pagato, extra) {
  var p = { id: id, nome: 'Modello ' + id, codice: 'C-' + id, taglia: 42, sesso: 'Uomo', listino: 500, pagato: pagato, stato: 'disponibile' };
  Object.keys(extra || {}).forEach(function (k) { p[k] = extra[k]; });
  return p;
}
function tenuta(chi) { return { stato: 'tenuta', tenuta_da: chi, data_tenuta: '2026-12-01' }; }
function spedita(prezzo) { return { stato: 'spedito', modalita_consegna: 'Spedizione', vendita: prezzo }; }
function aMano(prezzo) { return { stato: 'concluso', modalita_consegna: 'A mano', vendita: prezzo }; }
var ACQ = { spedizione: 0, totale: 400 };
function quattroSpedite() { return [1, 2, 3, 4].map(function (i) { return paio('GG-00' + i, 100, spedita(200)); }); }
var nInc = 0;
function inc(persona, euro, paia, data) { nInc++; return { id: 'i' + nInc, persona: persona, importo_cent: Math.round(euro * 100), data: data || '2026-12-0' + (1 + nInc % 9), nota: '', paia: paia || [] }; }
function run(paia, incassi, config, acquisto) { return B.calcola({ paia: paia, acquisto: acquisto || ACQ, incassi: incassi || [], config: config }); }
function sommaSaldi(r) { return r.saldi.andrea + r.saldi.benny + r.saldi.gigi; }
function trasf(r) { return r.trasferimenti.map(function (t) { return t.da + '>' + t.a + ':' + t.importo; }); }

/* Scenario base: 4 paia comprate a 100 € e vendute a 200 €, tutte spedite.
   Ricavi 800, costo 400, lordo 400, compenso Benny 28, netto 372, Gigi 18,60, distribuibile 353,40 → 176,70 a testa.
   Anticipi (dato del gestionale): Benny 400 €. */
log('\nImporti e arrotondamenti');
test('parseEuro accetta i formati italiani e rifiuta gli importi ambigui', function () {
  eq(B.parseEuro('1.250,50'), 125050); eq(B.parseEuro('1250,5'), 125050); eq(B.parseEuro('1250.50'), 125050);
  eq(B.parseEuro('1.250'), 125000); eq(B.parseEuro('€ 12'), 1200); eq(B.parseEuro('0,01'), 1); eq(B.parseEuro('1,234,5'), null);
  eq(B.parseEuro('12,345'), null); eq(B.parseEuro('abc'), null); eq(B.parseEuro(''), null); eq(B.parseEuro(0.1 + 0.2), 30);
});
test('formatEuro usa il formato italiano', function () {
  eq(B.formatEuro(125050), '1.250,50 €'); eq(B.formatEuro(-5), '−0,05 €'); eq(B.formatEuro(100, { segno: true }), '+1,00 €');
  eq(B.formatEuro(123456789), '1.234.567,89 €');
});
test('quota percentuale in aritmetica intera (metà lontano da zero)', function () {
  eq(B.quota(37200, 500), 1860); eq(B.quota(1, 5000), 1); eq(B.quota(-1, 5000), -1); eq(B.quota(3, 3333), 1); eq(B.quota(0, 500), 0);
  eq(B.quota(27900, 500), 1395); eq(B.quota(10, 550), 1);
});
test('allocate divide senza perdere centesimi', function () {
  eq(B.allocate(100, [1, 1, 1]), [34, 33, 33]); eq(B.allocate(-100, [1, 1, 1]), [-34, -33, -33]); eq(B.allocate(7500, new Array(34).fill(1)).reduce(function (a, b) { return a + b; }), 7500);
  eq(B.allocate(10, [0, 0]), [5, 5]); eq(B.allocate(5, [1, 2]), [2, 3]);
});
test('la spedizione d\'acquisto è divisa al centesimo sulle paia', function () {
  var r = run([paio('GG-1', 10), paio('GG-2', 10), paio('GG-3', 10)], [], null, { spedizione: 1, totale: 31 });
  eq(r.righe.map(function (x) { return x.costo; }), [1034, 1033, 1033]);
  eq(r.economia.costoTotale, 3100); eq(r.economia.totaleAcquisto, 3100);
});
test('arrotondamenti: la somma dei saldi resta esattamente zero', function () {
  var paia = [paio('GG-1', 33.33, spedita(77.77)), paio('GG-2', 33.33, aMano(41.11)), paio('GG-3', 33.34, spedita(99.99))];
  var r = run(paia, [inc('andrea', 100.01), inc('benny', 118.86)], null, { spedizione: 0, totale: 100 });
  eq(r.economia.ricavi, 21887); eq(r.incassi.differenza, 0); eq(sommaSaldi(r), 0);
  eq(r.economia.quotaAndrea + r.economia.quotaBenny, r.economia.distribuibile);
  ok(B.verificaTrasferimenti(r.saldi, r.trasferimenti), 'i bonifici azzerano i saldi');
});

log('\nIncassi');
test('tutti gli incassi ricevuti da Andrea', function () {
  var r = run(quattroSpedite(), [inc('andrea', 800)]);
  var e = r.economia;
  eq([e.ricavi, e.costoVenduto, e.lordo, e.compensoSpedizioni, e.netto, e.gigi, e.distribuibile], [80000, 40000, 40000, 2800, 37200, 1860, 35340]);
  eq([e.quotaAndrea, e.quotaBenny], [17670, 17670]);
  eq(r.saldi, { andrea: -62330, benny: 60470, gigi: 1860 });
  eq(trasf(r), ['andrea>benny:60470', 'andrea>gigi:1860']);
});
test('tutti gli incassi ricevuti da Benny', function () {
  var r = run(quattroSpedite(), [inc('benny', 800)]);
  eq(r.saldi, { andrea: 17670, benny: -19530, gigi: 1860 });
  eq(trasf(r), ['benny>andrea:17670', 'benny>gigi:1860']);
});
test('incassi distribuiti equamente', function () {
  var r = run(quattroSpedite(), [inc('andrea', 400), inc('benny', 400)]);
  eq(r.saldi, { andrea: -22330, benny: 20470, gigi: 1860 });
  eq(trasf(r), ['andrea>benny:20470', 'andrea>gigi:1860']);
  eq(r.incassi.stato, 'verde');
});
test('incassi mancanti: arancione, compensazione provvisoria comunque a somma zero', function () {
  var r = run(quattroSpedite(), [inc('andrea', 300), inc('benny', 300)]);
  eq(r.incassi.stato, 'arancione'); eq(r.incassi.differenza, -20000); eq(r.residuo, 20000);
  var c = r.saldiCompensabili; eq(c.andrea + c.benny + c.gigi, 0);
  ok(B.verificaTrasferimenti(c, r.trasferimenti));
  ok(!B.verificaChiusura(r).ok, 'non chiudibile');
});
test('incassi eccedenti: rosso', function () {
  var r = run(quattroSpedite(), [inc('andrea', 500), inc('benny', 400)]);
  eq(r.incassi.stato, 'rosso'); eq(r.incassi.differenza, 10000); eq(r.residuo, -10000);
  var c = r.saldiCompensabili; eq(c.andrea + c.benny + c.gigi, 0);
});
test('modifica ed eliminazione di un incasso ricalcolano tutto', function () {
  var a = inc('andrea', 400), b = inc('benny', 400), paia = quattroSpedite();
  var r1 = run(paia, [a, b]);
  var a2 = JSON.parse(JSON.stringify(a)); a2.importo_cent = 30000; a2.persona = 'benny';
  var r2 = run(paia, [a2, b]);
  eq(r2.incassi.perPersona, { andrea: 0, benny: 70000 }); eq(r2.incassi.differenza, -10000);
  var r3 = run(paia, [b]);
  eq(r3.incassi.totale, 40000); eq(r3.incassi.stato, 'arancione');
  eq(r1.economia, r3.economia, 'gli incassi non cambiano il conto economico');
});
test('riconciliazione per scarpa: pagata, parziale, senza incasso, nessun doppio conteggio', function () {
  var paia = quattroSpedite();
  var incassi = [inc('andrea', 300, ['GG-001', 'GG-002'], '2026-12-01'), inc('benny', 250, ['GG-002'], '2026-12-02'), inc('benny', 50, ['GG-009'], '2026-12-03')];
  var r = run(paia, incassi).incassi;
  eq(r.perPaio['GG-001'].stato, 'pagata'); eq(r.perPaio['GG-001'].attribuito, 20000);
  eq(r.perPaio['GG-002'].stato, 'pagata'); eq(r.perPaio['GG-002'].attribuito, 20000, 'mai oltre il prezzo');
  eq(r.perPaio['GG-003'].stato, 'non_associata');
  eq(r.avvisi.filter(function (a) { return a.tipo === 'eccedente'; })[0].importo, 15000);
  eq(r.avvisi.filter(function (a) { return a.tipo === 'non_venduta'; })[0].paio, 'GG-009');
  eq(r.totale, 60000, 'ogni pagamento contato una sola volta');
  var p = run(paia, [inc('andrea', 50, ['GG-003', 'GG-003'])]).incassi;
  eq(p.perPaio['GG-003'].stato, 'parziale'); eq(p.perPaio['GG-003'].attribuito, 5000);
});
test('gli incassi sono indipendenti dal flag "pagamento ricevuto" dell\'inventario', function () {
  var paia = quattroSpedite(); paia.forEach(function (p) { p.pagamento_ricevuto = true; });
  var r = run(paia, []);
  eq(r.incassi.totale, 0); eq(r.incassi.stato, 'arancione');
});

log('\nScarpe trattenute');
test('scarpa trattenuta da Andrea: al costo, nessun profitto fittizio', function () {
  var paia = quattroSpedite(); paia[3] = paio('GG-004', 100, tenuta('andrea'));
  var r = run(paia, [inc('benny', 600)]);
  var e = r.economia;
  eq([e.ricavi, e.costoVenduto, e.lordo, e.compensoSpedizioni, e.netto, e.gigi], [60000, 30000, 30000, 2100, 27900, 1395]);
  eq(r.persone.andrea.trattenute, 10000); eq(r.persone.andrea.spettanteDenaro, 13253 - 10000);
  eq(r.saldi, { andrea: 3253, benny: -4648, gigi: 1395 }); eq(sommaSaldi(r), 0);
  eq(r.incassi.stato, 'verde', 'la trattenuta non genera incassi mancanti');
  eq(r.conteggi.trattenute, 1); eq(r.conteggi.vendute, 3);
});
test('scarpe trattenute da entrambi', function () {
  var paia = quattroSpedite(); paia[2] = paio('GG-003', 100, tenuta('benedetto')); paia[3] = paio('GG-004', 100, tenuta('andrea'));
  var r = run(paia, [inc('andrea', 200), inc('benny', 200)]);
  eq(r.economia.trattenute, { andrea: 10000, benny: 10000, gigi: 0 }); eq(r.incassi.stato, 'verde'); eq(sommaSaldi(r), 0);
  ok(B.verificaChiusura(r).ok, 'chiudibile');
});
test('il costo trattenuto include la quota di spedizione d\'acquisto', function () {
  var paia = [paio('GG-1', 100, tenuta('benedetto')), paio('GG-2', 100, spedita(150))];
  var r = run(paia, [inc('andrea', 150)], null, { spedizione: 10, totale: 210 });
  eq(r.persone.benny.trattenute, 10500); eq(sommaSaldi(r), 0);
});
test('scarpa tenuta da Gigi: scalata dalla sua quota, anche se il saldo diventa negativo', function () {
  var paia = quattroSpedite(); paia[3] = paio('GG-004', 100, tenuta('gianluigi'));
  var r = run(paia, [inc('benny', 600)]);
  eq(r.economia.gigi, 1395, 'la quota di Gigi resta il 5% del netto');
  eq(r.gigi, { quota: 1395, trattenute: 10000, saldo: -8605 });
  eq(r.saldi, { andrea: 13253, benny: -4648, gigi: -8605 }); eq(sommaSaldi(r), 0);
  eq(trasf(r).sort(), ['benny>andrea:4648', 'gigi>andrea:8605']);
  eq(r.conteggi.trattenuteDa, { andrea: 0, benny: 0, gigi: 1, nessuno: 0 });
  ok(B.verificaChiusura(r).ok, 'chiudibile');
  var s = B.riepilogo(r)[3]; eq(s.titolo, 'Gigi'); eq(s.righe[2], ['Da versare', 8605]);
});
test('le chiavi dei soci del gestionale sono riconosciute', function () {
  eq(B.classifica({ stato: 'tenuta', tenuta_da: 'andrea' }).trattenutaDa, 'andrea');
  eq(B.classifica({ stato: 'tenuta', tenuta_da: 'benedetto' }).trattenutaDa, 'benny');
  eq(B.classifica({ stato: 'tenuta', tenuta_da: 'gianluigi' }).trattenutaDa, 'gigi');
  eq(B.classifica({ stato: 'disponibile', tenuta_da: 'andrea' }).tipo, 'disponibile', 'conta solo lo stato');
  eq(B.classifica({ stato: 'riservato' }).tipo, 'disponibile', 'stati sconosciuti restano in magazzino');
});
test('una scarpa tenuta senza indicare da chi blocca la chiusura', function () {
  var paia = quattroSpedite(); paia[3] = paio('GG-004', 100, { stato: 'tenuta' });
  var r = run(paia, [inc('benny', 600)]);
  eq(r.righe[3].tipo, 'trattenuta'); eq(r.righe[3].trattenutaDa, null); eq(r.conteggi.trattenuteDa.nessuno, 1);
  eq(r.residuo, 10000, 'il costo non è assegnato a nessuno');
  ok(B.verificaTrasferimenti(r.saldiCompensabili, r.trasferimenti));
  var d = B.verificaChiusura(r).controlli.filter(function (c) { return c.id === 'dati'; })[0];
  ok(!d.ok); ok(/GG-004/.test(d.dettaglio));
  ok(/Da indicare/.test(B.csv(r)));
});

log('\nSpedizioni e consegne a mano');
test('vendite esclusivamente spedite: 7 € a paio per Benny', function () {
  var r = run(quattroSpedite(), [inc('andrea', 800)]);
  eq(r.conteggi.spedite, 4); eq(r.conteggi.mano, 0); eq(r.economia.compensoSpedizioni, 2800); eq(r.persone.benny.compensi, 2800);
});
test('vendite esclusivamente consegnate a mano: nessun compenso', function () {
  var paia = [1, 2, 3, 4].map(function (i) { return paio('GG-00' + i, 100, aMano(200)); });
  var r = run(paia, [inc('andrea', 800)]);
  var e = r.economia;
  eq(r.conteggi.mano, 4); eq(e.compensoSpedizioni, 0); eq(e.netto, 40000); eq(e.gigi, 2000); eq([e.quotaAndrea, e.quotaBenny], [19000, 19000]);
  eq(r.saldi, { andrea: -61000, benny: 59000, gigi: 2000 });
});
test('compenso di spedizione e percentuali configurabili', function () {
  var r = run(quattroSpedite(), [inc('andrea', 800)], { gigi_percentuale: 10, quota_andrea_percentuale: 60, compenso_spedizione_cent: 1000 });
  var e = r.economia;
  eq([e.compensoSpedizioni, e.netto, e.gigi, e.distribuibile, e.quotaAndrea, e.quotaBenny], [4000, 36000, 3600, 32400, 19440, 12960]);
  eq(sommaSaldi(r), 0);
});
test('modifica dello stato di una scarpa nell\'inventario', function () {
  var paia = quattroSpedite();
  var prima = run(paia, [inc('andrea', 800)]);
  paia[0].modalita_consegna = 'A mano';                       // da spedita a consegnata a mano
  var dopo = run(paia, [inc('andrea', 800)]);
  eq(dopo.economia.compensoSpedizioni, prima.economia.compensoSpedizioni - 700);
  paia[1].stato = 'disponibile'; delete paia[1].vendita;      // vendita annullata
  var r = run(paia, [inc('andrea', 800)]);
  eq(r.conteggi.disponibili, 1); eq(r.economia.ricavi, 60000); eq(r.incassi.stato, 'rosso');
  eq(r.persone.benny.capitaleInMagazzino, 10000, 'il capitale della scarpa invenduta resta in magazzino');
  paia[2].stato = 'venduto';                                 // venduta ma non ancora consegnata
  var r2 = run(paia, []);
  eq(r2.conteggi.inAttesa, 1); eq(r2.economia.compensoSpedizioni, 700, 'resta spedita solo GG-004');
});
test('concluso senza modalità né tracking: da classificare', function () {
  var r = run([paio('GG-1', 100, { stato: 'concluso', vendita: 200 })], [inc('andrea', 200)], null, { spedizione: 0, totale: 100 });
  eq(r.conteggi.nonClassificate, 1); eq(r.economia.compensoSpedizioni, 0);
  ok(!B.verificaChiusura(r).ok);
});

log('\nCapitale');
test('anticipi di default dal gestionale: Benny ha anticipato il totale dell\'acquisto', function () {
  var r = run(quattroSpedite(), []);
  eq(r.config.anticipiFonte, 'gestionale'); eq(r.config.anticipi, { andrea: 0, benny: 40000 });
});
test('capitale iniziale anticipato in proporzioni differenti', function () {
  var cfg = { anticipi_cent: { andrea: 10000, benny: 30000 } };
  var r = run(quattroSpedite(), [inc('andrea', 400), inc('benny', 400)], cfg);
  eq(r.persone.andrea.capitale, 10000); eq(r.persone.benny.capitale, 30000);
  eq(r.saldi, { andrea: -12330, benny: 10470, gigi: 1860 }); eq(sommaSaldi(r), 0);
  // durante le vendite il capitale fermo in magazzino si divide in proporzione agli anticipi
  var paia = quattroSpedite(); paia[3] = paio('GG-004', 100);
  var p = run(paia, [inc('andrea', 600)], cfg);
  eq([p.persone.andrea.capitale, p.persone.benny.capitale], [7500, 22500]);
  eq([p.persone.andrea.capitaleInMagazzino, p.persone.benny.capitaleInMagazzino], [2500, 7500]);
  eq(sommaSaldi(p), 0);
});
test('anticipi diversi dal costo totale: incoerenza segnalata', function () {
  var r = run(quattroSpedite(), [inc('andrea', 800)], { anticipi_cent: { andrea: 10000, benny: 10000 } });
  eq(r.residuo, -20000);
  var c = B.verificaChiusura(r).controlli.filter(function (x) { return x.id === 'coerenza'; })[0];
  ok(!c.ok); ok(/anticipi/.test(c.dettaglio));
});

log('\nProfitto negativo o nullo');
test('profitto negativo: Gigi non riceve commissioni negative, la perdita si divide', function () {
  var paia = [1, 2, 3, 4].map(function (i) { return paio('GG-00' + i, 100, spedita(80)); });
  var r = run(paia, [inc('andrea', 320)]);
  var e = r.economia;
  eq([e.lordo, e.netto, e.gigi, e.distribuibile, e.quotaAndrea, e.quotaBenny], [-8000, -10800, 0, -10800, -5400, -5400]);
  eq(r.saldi, { andrea: -37400, benny: 37400, gigi: 0 });
  eq(trasf(r), ['andrea>benny:37400']);
});
test('profitto nullo', function () {
  var paia = [1, 2].map(function (i) { return paio('GG-00' + i, 100, aMano(100)); });
  var r = run(paia, [inc('benny', 200)], null, { spedizione: 0, totale: 200 });
  eq([r.economia.netto, r.economia.gigi, r.economia.distribuibile], [0, 0, 0]);
  eq(r.saldi, { andrea: 0, benny: 0, gigi: 0 }); eq(r.trasferimenti, []);
});
test('profitto lordo positivo ma netto negativo per il compenso spedizioni', function () {
  var paia = [paio('GG-1', 100, spedita(105))];
  var r = run(paia, [inc('benny', 105)], null, { spedizione: 0, totale: 100 });
  eq([r.economia.lordo, r.economia.netto, r.economia.gigi], [500, -200, 0]);
  eq(r.persone.benny.compensi, 700); eq(sommaSaldi(r), 0);
});

log('\nCompensazione ottimale');
test('saldi a somma diversa da zero: compensazione rifiutata', function () {
  throws(function () { B.compensa({ andrea: 100, benny: -50, gigi: 0 }); });
});
test('un solo bonifico quando un partecipante è già in pari', function () {
  eq(B.compensa({ andrea: 500, benny: -500, gigi: 0 }), [{ da: 'benny', a: 'andrea', importo: 500 }]);
  eq(B.compensa({ andrea: 0, benny: 0, gigi: 0 }), []);
});
test('ottimo verificato per esaustione su tutti i saldi piccoli', function () {
  // Per ogni terna di saldi in [-6, 6] a somma zero si provano TUTTE le combinazioni di
  // bonifici (fino a 3 su 6 direzioni possibili, importi 1..12) e si confronta con il risultato.
  var dirs = [['andrea', 'benny'], ['andrea', 'gigi'], ['benny', 'andrea'], ['benny', 'gigi'], ['gigi', 'andrea'], ['gigi', 'benny']];
  var checked = 0;
  for (var a = -6; a <= 6; a++) for (var b = -6; b <= 6; b++) {
    var s = { andrea: a, benny: b, gigi: -a - b };
    var best = a === 0 && b === 0 ? { n: 0, tot: 0 } : null;
    (function search(start, picked) {
      if (picked.length) {
        var ts = picked.map(function (p) { return { da: dirs[p.d][0], a: dirs[p.d][1], importo: p.v }; });
        if (B.verificaTrasferimenti(s, ts)) {
          var tot = ts.reduce(function (x, t) { return x + t.importo; }, 0);
          if (!best || ts.length < best.n || (ts.length === best.n && tot < best.tot)) best = { n: ts.length, tot: tot };
        }
      }
      if (picked.length === 3) return;
      for (var d = start; d < 6; d++) for (var v = 1; v <= 12; v++) search(d + 1, picked.concat([{ d: d, v: v }]));
    })(0, []);
    var res = B.compensa(s);
    var n = best ? best.n : 0, tot = best ? best.tot : 0;
    eq(res.length, n, 'numero di bonifici per ' + JSON.stringify(s));
    eq(res.reduce(function (x, t) { return x + t.importo; }, 0), tot, 'importo totale per ' + JSON.stringify(s));
    ok(B.verificaTrasferimenti(s, res));
    var paga = {}, riceve = {};
    res.forEach(function (t) { paga[t.da] = 1; riceve[t.a] = 1; });
    Object.keys(paga).forEach(function (k) { ok(!riceve[k], 'nessun intermediario'); });
    checked++;
  }
  eq(checked, 169);
});
test('invarianti su 500 scenari casuali (somma saldi = scarto incassi + scarto anticipi)', function () {
  var seed = 42;
  function rnd(n) { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; }
  for (var k = 0; k < 500; k++) {
    var np = 1 + rnd(8), paia = [], incassi = [];
    for (var i = 0; i < np; i++) {
      var x = rnd(5), p = paio('GG-' + (i + 1), 50 + rnd(10000) / 100);
      if (x === 1) { p.stato = 'spedito'; p.modalita_consegna = 'Spedizione'; p.vendita = rnd(40000) / 100; }
      if (x === 2) { p.stato = 'concluso'; p.modalita_consegna = 'A mano'; p.vendita = rnd(40000) / 100; }
      if (x === 3) { p.stato = 'tenuta'; p.tenuta_da = ['andrea', 'benedetto', 'gianluigi'][rnd(3)]; }
      paia.push(p);
    }
    for (i = 0; i < rnd(4); i++) incassi.push(inc(rnd(2) ? 'andrea' : 'benny', 1 + rnd(50000) / 100));
    var sped = rnd(5000), tot = paia.reduce(function (s, p) { return s + Math.round(p.pagato * 100); }, 0) + sped;
    var cfg = { gigi_percentuale: rnd(1001) / 100, quota_andrea_percentuale: rnd(101), compenso_spedizione_cent: rnd(1500), anticipi_cent: { andrea: rnd(tot + 1), benny: 0 } };
    cfg.anticipi_cent.benny = tot - cfg.anticipi_cent.andrea;
    var r = run(paia, incassi, cfg, { spedizione: sped / 100, totale: tot / 100 });
    eq(sommaSaldi(r), r.residuo);
    eq(r.residuo, (r.economia.anticipiTotale - r.economia.costoTotale) - r.incassi.differenza);
    eq(r.economia.costoTotale, tot);
    ok(r.economia.gigi >= 0); eq(r.gigi.saldo, r.economia.gigi - r.economia.trattenute.gigi);
    eq(r.economia.quotaAndrea + r.economia.quotaBenny, r.economia.distribuibile);
    ok(B.verificaTrasferimenti(r.saldiCompensabili, r.trasferimenti));
    ok(r.trasferimenti.length <= 2);
  }
});

log('\nChiusura definitiva');
test('chiusura consentita quando tutto è coerente, con snapshot completo', function () {
  var paia = quattroSpedite(); paia[3] = paio('GG-004', 100, tenuta('benedetto'));
  var incassi = [inc('andrea', 350, ['GG-001', 'GG-002']), inc('benny', 250, ['GG-002', 'GG-003'])];
  var input = { paia: paia, acquisto: ACQ, incassi: incassi, config: null };
  var r = B.calcola(input), v = B.verificaChiusura(r);
  ok(v.ok, JSON.stringify(v.controlli.filter(function (c) { return !c.ok; })));
  var s = B.creaSnapshot(input, r, { chiuso_il: '2026-12-14T10:00:00.000Z', chiuso_da: 'andrea' });
  eq(s.saldi, r.saldi); eq(s.trasferimenti, r.trasferimenti); eq(s.paia.length, 4); eq(s.incassi.length, 2);
  eq(s.chiuso_da, 'andrea'); eq(s.config.anticipi, { andrea: 0, benny: 40000 });
  var copia = JSON.parse(JSON.stringify(s));
  eq(B.csv(copia).split('\n')[0], 'Bilancio Golden Goose;', 'CSV generabile anche dallo snapshot salvato');
  ok(/Andrea;Benny;/.test(B.csv(copia)) || /Andrea;Gigi;|Benny;Andrea;|Benny;Gigi;/.test(B.csv(copia)), 'CSV con i bonifici');
});
test('chiusura negata: scarpe ancora da vendere', function () {
  var paia = quattroSpedite(); paia[3] = paio('GG-004', 100);
  var r = run(paia, [inc('andrea', 600)]), v = B.verificaChiusura(r);
  ok(!v.ok); ok(!v.controlli[0].ok); ok(/GG-004/.test(v.controlli[0].dettaglio));
  throws(function () { B.creaSnapshot({ paia: paia }, r, { chiuso_il: 'x', chiuso_da: 'andrea' }); });
});
test('chiusura negata: vendita non ancora consegnata', function () {
  var paia = quattroSpedite(); paia[0].stato = 'venduto';
  var v = B.verificaChiusura(run(paia, [inc('andrea', 800)]));
  ok(!v.ok); ok(!v.controlli.filter(function (c) { return c.id === 'consegne'; })[0].ok);
});
test('chiusura negata: prezzo di vendita mancante', function () {
  var paia = quattroSpedite(); delete paia[0].vendita;
  var v = B.verificaChiusura(run(paia, [inc('andrea', 600)]));
  ok(!v.controlli.filter(function (c) { return c.id === 'dati'; })[0].ok);
});
test('chiusura negata: incassi non riconciliati', function () {
  var v = B.verificaChiusura(run(quattroSpedite(), [inc('andrea', 799.99)]));
  ok(!v.controlli.filter(function (c) { return c.id === 'incassi'; })[0].ok);
});

log('\nInventario completo');
test('34 paia con spedizione d\'acquisto non divisibile: costi coerenti con il totale, al centesimo', function () {
  var paia = [], sub = 0;
  for (var i = 0; i < 34; i++) { var v = 90 + (i * 7) % 50; sub += v; paia.push(paio('GG-' + String(i + 1).padStart(3, '0'), v)); }
  var r = run(paia, [], null, { spedizione: 75, subtotale: sub, totale: sub + 75 });
  eq(r.economia.costoTotale, (sub + 75) * 100); eq(r.economia.magazzinoCosto, (sub + 75) * 100); eq(r.persone.benny.capitale, 0);
  eq(r.saldi, { andrea: 0, benny: 0, gigi: 0 }); eq(r.completamento, 0);
});

log('\n' + passed + ' test superati' + (failed.length ? ', ' + failed.length + ' FALLITI' : ''));
if (failed.length) {
  if (typeof process !== 'undefined') process.exitCode = 1;
  else throw new Error(failed.length + ' test falliti');
}
