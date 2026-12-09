// wwElement.test.mjs — Zeiterfassung (Imploya). Lauf: npm test (Node-Test-Runner, keine neuen Abhaengigkeiten).
// A-020 / Frontend-Audit G6-24. Muster wie zeit-chef: <script> ausschneiden, als ESM laden, Optionen mit Fake-`this` pruefen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sfc = readFileSync(join(here, "..", "src", "wwElement.vue"), "utf8");
const a = sfc.indexOf("<script>");
const b = sfc.indexOf("\n</script>");
assert.ok(a > -1 && b > a, "Script-Block nicht gefunden");
const dir = mkdtempSync(join(tmpdir(), "zeiterfassung-test-"));
const modPath = join(dir, "opts.mjs");
writeFileSync(modPath, sfc.slice(a + 8, b), "utf8");
const options = (await import(pathToFileURL(modPath).href)).default;

function makeVm(over = {}) {
  const vm = { ...JSON.parse(JSON.stringify(options.data.call({}))), content: { apiKey: "k", authToken: "t" }, emitted: [], $refs: {},
    $emit(n, p) { this.emitted.push({ n, p }); }, $nextTick(f) { f && f(); }, ...over };
  for (const [n, fn] of Object.entries(options.computed)) Object.defineProperty(vm, n, { get: () => fn.call(vm), configurable: true });
  for (const [n, fn] of Object.entries(options.methods)) vm[n] = fn.bind(vm);
  return vm;
}
const okRes = (row) => ({ status: 200, ok: true, json: async () => [row] });
const tag = (o) => ({ date: "2026-11-23", weekday: "Mo", start: "08:00", end: "16:30", pause: 30, note: "", entryId: "e1", source: "clock",
  workedMinutes: 480, saving: false, saved: true, error: "", hinweis: "", ...o });

test("G6-24: Zeit eines Stempel-Eintrags ändern -> Hinweis auf «Zeit anpassen», Speichern klappt trotzdem", async () => {
  const vm = makeVm({ selectedEmployee: "emp1", vorEintritt: () => null });
  vm.authedFetch = async () => okRes({ id: "e1", worked_minutes: 450 });
  const day = tag({});
  vm.markiereGeladen(day);           // Stand wie nach dem Laden
  day.end = "16:00";
  await vm.saveDay(day);
  assert.equal(day.error, "");
  assert.match(day.hinweis, /Stempeluhr/);
  assert.match(day.hinweis, /Zeit anpassen/);
});
test("G6-24: nur Notiz geändert oder Eintrag von Hand -> kein Hinweis", async () => {
  const vm = makeVm({ selectedEmployee: "emp1", vorEintritt: () => null });
  vm.authedFetch = async () => okRes({ id: "e1", worked_minutes: 480 });
  const d1 = tag({}); vm.markiereGeladen(d1); d1.note = "Inventur";
  await vm.saveDay(d1);
  assert.equal(d1.hinweis, "");
  const d2 = tag({ source: "manual" }); vm.markiereGeladen(d2); d2.end = "16:00";
  await vm.saveDay(d2);
  assert.equal(d2.hinweis, "");
});
test("G6-24: Zeit unverändert (Stempel-Eintrag) -> kein Hinweis", async () => {
  const vm = makeVm({ selectedEmployee: "emp1", vorEintritt: () => null });
  vm.authedFetch = async () => okRes({ id: "e1", worked_minutes: 480 });
  const day = tag({}); vm.markiereGeladen(day);
  await vm.saveDay(day);
  assert.equal(day.hinweis, "");
});
test("Nachbesserung: Merkstand ist der gesendete Stand, nicht der Stand nach dem Request", async () => {
  const vm = makeVm({ selectedEmployee: "emp1", vorEintritt: () => null });
  const day = tag({}); vm.markiereGeladen(day);
  day.end = "16:00";
  vm.authedFetch = async () => { day.end = "15:00"; return okRes({ id: "e1", worked_minutes: 450 }); }; // tippt weiter während des Sendens
  await vm.saveDay(day);
  assert.equal(day.stempelSig, "08:00|16:00|30", "Merkstand = gesendeter Stand");
  assert.equal(day.saved, false, "Zeile wurde seit dem Senden geändert");
  // Zweiter Speichervorgang mit der neuen Zeit: wieder Hinweis, weil 15:00 noch nie gespeichert war
  vm.authedFetch = async () => okRes({ id: "e1", worked_minutes: 390 });
  await vm.saveDay(day);
  assert.match(day.hinweis, /Zeit anpassen/);
});
test("Nachbesserung: Eintritts-Hinweis und Stempel-Hinweis stehen zusammen", async () => {
  const vm = makeVm({ selectedEmployee: "emp1" });
  vm.vorEintritt = () => "2026-11-30"; // makeVm bindet die Methoden nach `over`, darum hier setzen
  vm.authedFetch = async () => okRes({ id: "e1", worked_minutes: 450 });
  const day = tag({}); vm.markiereGeladen(day);
  day.end = "16:00";
  await vm.saveDay(day);
  assert.match(day.hinweis, /vor dem Eintritt am 30\.11\.2026/);
  assert.match(day.hinweis, /Zeit anpassen/);
});
test("Texte: kein scharfes s", () => { assert.ok(!/ß/.test(sfc)); });

// ── N-1209-03 / N-1209-04 (Aufbaulauf 09.12.2026, P154) ───────────────────────
// Fake-Datenbank mit Primärschlüssel: POST ohne id bekommt eine neue id (wie gen_random_uuid()),
// POST mit schon vorhandener id gibt 409 mit Code 23505 (wie PostgREST).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function fakeDb({ verliereAntwortBeim = [], schreibeNichtBeim = [] } = {}) {
  const rows = [];
  const calls = [];
  let n = 0;
  const fetch = async (url, opts = {}) => {
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ method, url, body });
    if (method === "POST") {
      n += 1;
      if (schreibeNichtBeim.includes(n)) throw new Error("Netz weg vor dem Schreiben");
      const id = body.id || `srv-${n}`;
      if (rows.some((r) => r.id === id)) {
        return { status: 409, ok: false, json: async () => ({ code: "23505", message: "duplicate key value violates unique constraint \"time_entries_pkey\"" }) };
      }
      const row = { ...body, id, start_time: body.start_time ? `${body.start_time}:00` : null, end_time: body.end_time ? `${body.end_time}:00` : null, worked_minutes: 450 };
      rows.push(row);
      if (verliereAntwortBeim.includes(n)) throw new Error("AbortError: Antwort kam nach 10 s");
      return { status: 201, ok: true, json: async () => [row] };
    }
    const m = /id=eq\.([^&]+)/.exec(url);
    const id = m ? decodeURIComponent(m[1]) : "";
    if (method === "GET") return { status: 200, ok: true, json: async () => rows.filter((r) => r.id === id) };
    if (method === "PATCH") {
      const r = rows.find((x) => x.id === id);
      if (!r) return { status: 200, ok: true, json: async () => [] };
      Object.assign(r, body, { start_time: body.start_time ? `${body.start_time}:00` : null, end_time: body.end_time ? `${body.end_time}:00` : null });
      if ("worked_minutes" in body && body.worked_minutes === null) r.worked_minutes = 999; // Trigger rechnet neu
      return { status: 200, ok: true, json: async () => [r] };
    }
    throw new Error("unerwartet " + method);
  };
  return { rows, calls, fetch };
}
const neuerTag = (o) => ({ date: "2026-12-08", weekday: "Di", start: "08:00", end: "16:00", pause: 30, note: "", entryId: null, source: "",
  workedMinutes: null, saving: false, saved: false, error: "", hinweis: "", ...o });

test("N-1209-03: Antwort geht nach dem Schreiben verloren, nochmal speichern -> genau 1 Zeile", async () => {
  const db = fakeDb({ verliereAntwortBeim: [1] });
  const vm = makeVm({ selectedEmployee: "emp1" });
  vm.vorEintritt = () => "";
  vm.authedFetch = db.fetch;
  const day = neuerTag({});
  await vm.saveDay(day);
  assert.match(day.error, /Keine Verbindung/);
  await vm.saveDay(day);
  assert.equal(db.rows.length, 1, "zweites Speichern darf keine zweite Zeile anlegen");
  assert.equal(day.error, "");
  assert.equal(day.saved, true);
  assert.equal(day.entryId, db.rows[0].id);
});

test("N-1209-03: erstes POST nie geschrieben -> Wiederholung legt genau 1 Zeile an", async () => {
  const db = fakeDb({ schreibeNichtBeim: [1] });
  const vm = makeVm({ selectedEmployee: "emp1" });
  vm.vorEintritt = () => "";
  vm.authedFetch = db.fetch;
  const day = neuerTag({});
  await vm.saveDay(day);
  await vm.saveDay(day);
  assert.equal(db.rows.length, 1);
  assert.equal(day.entryId, db.rows[0].id);
  assert.equal(day.saved, true);
});

test("N-1209-03: neue Zeile schickt eine gültige UUID als id, dieselbe bei der Wiederholung", async () => {
  const db = fakeDb({ verliereAntwortBeim: [1] });
  const vm = makeVm({ selectedEmployee: "emp1" });
  vm.vorEintritt = () => "";
  vm.authedFetch = db.fetch;
  const day = neuerTag({});
  await vm.saveDay(day);
  await vm.saveDay(day);
  const posts = db.calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 2);
  assert.match(String(posts[0].body.id), UUID_RE);
  assert.equal(posts[1].body.id, posts[0].body.id);
  assert.equal(posts[0].body.source, "manual");
});

test("N-1209-03: dazwischen geändert -> Zeile holen und Änderung per PATCH nachschieben (ohne id und source)", async () => {
  const db = fakeDb({ verliereAntwortBeim: [1] });
  const vm = makeVm({ selectedEmployee: "emp1" });
  vm.vorEintritt = () => "";
  vm.authedFetch = db.fetch;
  const day = neuerTag({});
  await vm.saveDay(day);
  day.end = "17:00";
  await vm.saveDay(day);
  assert.equal(db.rows.length, 1);
  assert.equal(db.rows[0].end_time, "17:00:00");
  const patch = db.calls.find((c) => c.method === "PATCH");
  assert.ok(patch, "PATCH erwartet");
  assert.ok(!("id" in patch.body) && !("source" in patch.body));
  assert.equal(patch.body.worked_minutes, null, "Zeit geändert -> Minuten neu rechnen lassen");
  assert.equal(day.saved, true);
});

test("N-1209-03: dazwischen nichts geändert -> kein PATCH", async () => {
  const db = fakeDb({ verliereAntwortBeim: [1] });
  const vm = makeVm({ selectedEmployee: "emp1" });
  vm.vorEintritt = () => "";
  vm.authedFetch = db.fetch;
  const day = neuerTag({});
  await vm.saveDay(day);
  await vm.saveDay(day);
  assert.equal(db.calls.filter((c) => c.method === "PATCH").length, 0);
  assert.equal(day.workedMinutes, 450);
});

test("N-1209-03: 409 mit anderem Code (23503) bleibt ein Fehler", async () => {
  const vm = makeVm({ selectedEmployee: "emp1" });
  vm.vorEintritt = () => "";
  const calls = [];
  vm.authedFetch = async (url, opts = {}) => { calls.push(opts.method || "GET"); return { status: 409, ok: false, json: async () => ({ code: "23503" }) }; };
  const day = neuerTag({});
  await vm.saveDay(day);
  assert.match(day.error, /nicht geklappt/);
  assert.equal(day.entryId, null);
  assert.deepEqual(calls, ["POST"], "kein GET/PATCH nach fremdem 409");
});

test("N-1209-03: 23505, aber die Zeile gehört zu einem anderen Tag -> Fehler, nichts übernehmen", async () => {
  const vm = makeVm({ selectedEmployee: "emp1" });
  vm.vorEintritt = () => "";
  vm.authedFetch = async (url, opts = {}) => {
    if (opts.method === "POST") return { status: 409, ok: false, json: async () => ({ code: "23505" }) };
    return { status: 200, ok: true, json: async () => [{ id: "x", employee_id: "emp1", work_date: "2026-12-09" }] };
  };
  const day = neuerTag({});
  await vm.saveDay(day);
  assert.match(day.error, /nicht geklappt/);
  assert.equal(day.entryId, null);
});

// N-1209-04: Woche mit zwei Zeilen am selben Tag
function wocheMit(entriesFn) {
  const vm = makeVm({ selectedEmployee: "emp1", weekOffset: 0 });
  const woche = vm.buildEmptyWeek();
  vm.authedFetch = async () => ({ status: 200, ok: true, json: async () => entriesFn(woche) });
  return { vm, woche };
}

test("N-1209-04: zwei Zeilen am selben Tag -> Wochentotal zählt beide, erste Zeile bleibt bearbeitbar", async () => {
  const { vm, woche } = wocheMit((w) => [
    { id: "a", work_date: w[1].date, start_time: "08:00:00", end_time: "16:00:00", break_minutes: 30, worked_minutes: 450, note: "", source: "manual" },
    { id: "b", work_date: w[1].date, start_time: "08:00:00", end_time: "16:00:00", break_minutes: 30, worked_minutes: 450, note: "", source: "clock" },
  ]);
  await vm.loadWeek();
  const di = vm.weekDays[1];
  assert.equal(di.entryId, "a");
  assert.equal(di.start, "08:00");
  assert.equal(di.end, "16:00");
  assert.equal(vm.weekTotal, "15 Std.", "Wochentotal = Summe aller Zeilen");
  assert.equal(vm.formatNet(di), "7 Std. 30 Min.", "Netto der bearbeitbaren Zeile bleibt die erste Zeile");
  assert.equal(di.weitere.length, 1);
  assert.equal(vm.weitereHinweis(di), "+ 7 Std. 30 Min. aus einem weiteren Eintrag");
  assert.match(vm.weitereWochenHinweis, /An einem Tag dieser Woche gibt es mehr als einen Eintrag/);
  assert.equal(woche.length, 7);
});

test("N-1209-04: drei Zeilen, zweite ohne Serverwert -> Rest aus Start/Ende/Pause", async () => {
  const { vm } = wocheMit((w) => [
    { id: "a", work_date: w[2].date, start_time: "08:00:00", end_time: "12:00:00", break_minutes: 0, worked_minutes: 240, note: "", source: "manual" },
    { id: "b", work_date: w[2].date, start_time: "13:00:00", end_time: "15:00:00", break_minutes: 0, worked_minutes: null, note: "", source: "manual" },
    { id: "c", work_date: w[2].date, start_time: null, end_time: null, break_minutes: 0, worked_minutes: 60, note: "", source: "manual" },
    { id: "d", work_date: w[4].date, start_time: "09:00:00", end_time: "10:00:00", break_minutes: 0, worked_minutes: 60, note: "", source: "manual" },
    { id: "e", work_date: w[4].date, start_time: "11:00:00", end_time: "12:00:00", break_minutes: 0, worked_minutes: 60, note: "", source: "manual" },
  ]);
  await vm.loadWeek();
  assert.equal(vm.weitereHinweis(vm.weekDays[2]), "+ 3 Std. aus 2 weiteren Einträgen");
  assert.equal(vm.weekTotal, "9 Std.");
  assert.match(vm.weitereWochenHinweis, /An 2 Tagen dieser Woche/);
});

test("N-1209-04: eine Zeile je Tag -> kein Hinweis, Total wie bisher", async () => {
  const { vm } = wocheMit((w) => [
    { id: "a", work_date: w[0].date, start_time: "08:00:00", end_time: "16:00:00", break_minutes: 30, worked_minutes: 450, note: "", source: "manual" },
  ]);
  await vm.loadWeek();
  assert.equal(vm.weitereHinweis(vm.weekDays[0]), "");
  assert.equal(vm.weitereWochenHinweis, "");
  assert.equal(vm.weekTotal, "7 Std. 30 Min.");
});

test("N-1209-04: Speichern an einem Doppel-Tag ändert nur die erste Zeile, ohne Summe", async () => {
  const { vm } = wocheMit((w) => [
    { id: "a", work_date: w[1].date, start_time: "08:00:00", end_time: "16:00:00", break_minutes: 30, worked_minutes: 450, note: "", source: "manual" },
    { id: "b", work_date: w[1].date, start_time: "08:00:00", end_time: "16:00:00", break_minutes: 30, worked_minutes: 450, note: "", source: "manual" },
  ]);
  await vm.loadWeek();
  const di = vm.weekDays[1];
  vm.vorEintritt = () => "";
  const calls = [];
  vm.authedFetch = async (url, opts = {}) => { calls.push({ url, method: opts.method, body: JSON.parse(opts.body) }); return okRes({ id: "a", worked_minutes: 450 }); };
  di.note = "Inventur";
  await vm.saveDay(di);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PATCH");
  assert.match(calls[0].url, /id=eq\.a$/);
  assert.equal(calls[0].body.start_time, "08:00");
  assert.equal(calls[0].body.end_time, "16:00");
  assert.equal(calls[0].body.break_minutes, 30);
});

test("N-1209-03: Rückfall ohne crypto.randomUUID gibt ebenfalls eine gültige UUID", () => {
  const vm = makeVm({});
  const alt = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  try {
    Object.defineProperty(globalThis, "crypto", { value: { getRandomValues: (b) => { for (let i = 0; i < b.length; i++) b[i] = (i * 37 + 11) & 255; return b; } }, configurable: true, writable: true });
    assert.match(vm.neueUuid(), UUID_RE);
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
    assert.match(vm.neueUuid(), UUID_RE);
  } finally {
    if (alt) Object.defineProperty(globalThis, "crypto", alt); else delete globalThis.crypto;
  }
  assert.match(vm.neueUuid(), UUID_RE);
});

// Prüfung P154, F2/F3: Wochenhinweis je Modus, mit ehrlichem nächstem Schritt (ohne Löschweg).
const doppelTag = (w) => [
  { id: "a", work_date: w[1].date, start_time: "08:00:00", end_time: "16:00:00", break_minutes: 30, worked_minutes: 450, note: "", source: "manual" },
  { id: "b", work_date: w[1].date, start_time: "08:00:00", end_time: "16:00:00", break_minutes: 30, worked_minutes: 450, note: "", source: "clock" },
];
test("P154 F2: im Modus «Nur lesen» kein Satz über Bearbeiten", async () => {
  const { vm } = wocheMit(doppelTag);
  vm.content = { apiKey: "k", authToken: "t", readonly: true };
  await vm.loadWeek();
  assert.doesNotMatch(vm.weitereWochenHinweis, /[Bb]earbeiten|ändere/);
  assert.match(vm.weitereWochenHinweis, /Das Wochentotal zählt alle Einträge mit\./);
  assert.match(vm.weitereWochenHinweis, /melde es dem imploya-Support/);
});
test("P154 F3: Hinweis sagt, was bei einem doppelten Eintrag zu tun ist, ohne Löschen zu versprechen", async () => {
  const { vm } = wocheMit(doppelTag);
  await vm.loadWeek();
  assert.match(vm.weitereWochenHinweis, /Bearbeiten kannst du hier nur den ersten\./);
  assert.match(vm.weitereWochenHinweis, /Ist ein Eintrag doppelt, .*melde es dem imploya-Support\./);
  assert.doesNotMatch(vm.weitereWochenHinweis, /lösch/i);
});
