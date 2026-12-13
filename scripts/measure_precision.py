"""Mesure de la précision du temps réel Pile Poil à partir des relevés du collecteur Cloudflare.

Question posée : quand l'appli annonce « le bus passera à tel arrêt à telle heure », de combien se trompe-t-elle ?

Principe (tout est recalculé après coup, avec le passage réel du bus comme « vérité ») :
  1. on récupère les relevés (position de chaque bus toutes les 20-40 s) ;
  2. on rattache chaque trajet d'un bus à un voyage du GTFS (même méthode que l'appli, js/08-predictions.js) ;
  3. on date le passage réel du bus à chaque arrêt (interpolation entre deux positions qui encadrent l'arrêt) ;
  4. on rejoue ce qu'auraient prédit :
       A. l'horaire théorique seul ;
       B. l'appli : horaire théorique + retard observé à ce moment-là ;
       C. l'historique : horaire théorique + retard habituel (ligne × sens × heure × type de jour),
          calculé sur les AUTRES jours (sans tricher), dès qu'il y a assez de jours ;
  5. on compare ces prédictions au passage réel, selon le temps qui restait avant l'arrivée.

Utilisation (depuis la racine du projet) :
  py scripts/measure_precision.py --fetch          télécharge les relevés (jeton dans EXPORT_TOKEN) puis analyse
  py scripts/measure_precision.py                  analyse le dernier téléchargement (mesures/export.jsonl)
  py scripts/measure_precision.py --since 2027-01-01 --until 2027-01-31   limite la période
  py scripts/measure_precision.py --csv mesures/passages.csv              exporte chaque passage mesuré
  py scripts/measure_precision.py --selftest       vérifie le script sur des bus simulés (retard connu)

Le jeton d'export est un secret Cloudflare (EXPORT_TOKEN) : il se donne par variable d'environnement
ou dans le fichier mesures/.token (ignoré par Git), jamais dans le code.
"""

import argparse
import csv
import datetime
import json
import math
import os
import statistics
import subprocess
import sys
import unicodedata
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "docs" / "data"
WORK = ROOT / "mesures"                      # dossier de travail, ignoré par Git
EXPORT_FILE = WORK / "export.jsonl"
EXPORT_URL = "https://pile-poil-collecteur.pile-poil-collecteur.workers.dev/export"

DEFAULT_LAG = 25.0           # s : retard supposé des positions de l'API (même valeur que POSITION_LAG de l'appli)
LON_M = 111320 * math.cos(math.radians(47.64))
LAT_M = 111320
MATCH_MAX_DISTANCE = 400     # m : au-delà, le bus n'est pas sur ce parcours (comme l'appli)
MAX_EARLY, MAX_LATE = -5 * 60, 30 * 60
MAX_FIX_GAP = 120            # s : deux positions plus espacées ne permettent pas de dater un passage
RUN_BREAK = 10 * 60          # s : un trou plus long coupe le trajet d'un bus
MIN_RUN_FIXES = 6
HORIZON_BINS = [(0, 2), (2, 5), (5, 10), (10, 20), (20, 30)]   # minutes avant l'arrivée
HISTORY_MIN_SAMPLES = 5      # mesures minimales pour qu'un « retard habituel » compte


# ---------------------------------------------------------------- heure de Paris (sans dépendance)

def _last_sunday(year, month):
    day = datetime.date(year, month, 31)
    while day.weekday() != 6:
        day -= datetime.timedelta(days=1)
    return day


def paris_offset(utc_ms):
    """Décalage de Paris par rapport à UTC, en heures (heure d'été : dernier dimanche de mars à octobre, 1 h UTC)."""
    utc = datetime.datetime.fromtimestamp(utc_ms / 1000, datetime.timezone.utc)
    start = datetime.datetime.combine(_last_sunday(utc.year, 3), datetime.time(1), datetime.timezone.utc)
    end = datetime.datetime.combine(_last_sunday(utc.year, 10), datetime.time(1), datetime.timezone.utc)
    return 2 if start <= utc < end else 1


def to_paris(utc_ms):
    """Datetime « naïf » à l'heure de Paris."""
    return datetime.datetime.fromtimestamp(utc_ms / 1000 + paris_offset(utc_ms) * 3600, datetime.timezone.utc).replace(tzinfo=None)


def paris_to_ms(local):
    """Datetime naïf (heure de Paris) -> ms UTC."""
    guess = local.replace(tzinfo=datetime.timezone.utc).timestamp() * 1000
    for offset in (2, 1):
        ms = guess - offset * 3600000
        if paris_offset(ms) == offset:
            return ms
    return guess - 3600000


def parse_horodate(text):
    """« 13/12/2026 08:41 » (heure de Paris, à la minute) -> ms UTC, ou None."""
    try:
        date, clock = text.split(" ")
        d, m, y = map(int, date.split("/"))
        h, mi = map(int, clock.split(":")[:2])
        return paris_to_ms(datetime.datetime(y, m, d, h, mi))
    except (ValueError, AttributeError):
        return None


def service_base(day):
    """Secondes GTFS = depuis « midi moins 12 h » du jour de service (sûr les jours de changement d'heure)."""
    return paris_to_ms(datetime.datetime(day.year, day.month, day.day, 12)) - 12 * 3600 * 1000


def gtfs_date(day):
    return f"{day.year:04d}{day.month:02d}{day.day:02d}"


# ---------------------------------------------------------------- données GTFS de l'appli

def normalize(text):
    text = unicodedata.normalize("NFD", text or "")
    return "".join(c for c in text if unicodedata.category(c) != "Mn").lower().strip()


class Gtfs:
    def __init__(self):
        self.calendar = json.loads((DATA / "calendar.json").read_text(encoding="utf-8"))
        self.routes = {}

    def service_runs(self, service_id, day):
        service = self.calendar.get(service_id)
        if not service:
            return False
        key = gtfs_date(day)
        if key in service["remove"]:
            return False
        if key in service["add"]:
            return True
        return service["days"][day.weekday()] == 1 and service["start"] <= key <= service["end"]

    def route(self, route_id):
        if route_id not in self.routes:
            path = DATA / "trips" / f"{route_id}.json"
            if not path.exists():
                self.routes[route_id] = None
            else:
                raw = json.loads(path.read_text(encoding="utf-8"))
                stops = [{"id": s[0], "x": s[2] * LON_M, "y": s[1] * LAT_M} for s in raw["stops"]]
                trips = [{"id": t[0], "service": t[1], "headsign": t[2], "times": t[3]} for t in raw["trips"]]
                self.routes[route_id] = {"stops": stops, "trips": trips}
        return self.routes[route_id]


# ---------------------------------------------------------------- récupération des relevés

def read_token():
    token = os.environ.get("EXPORT_TOKEN", "").strip()
    if not token and (WORK / ".token").exists():
        token = (WORK / ".token").read_text(encoding="utf-8").strip()
    if not token:
        sys.exit("Jeton d'export introuvable : définis la variable EXPORT_TOKEN (ou le fichier mesures/.token).")
    return token


def http_get_json(url, token):
    """GET avec le jeton. Si Python ne sait pas vérifier le certificat HTTPS (cas de certains PC Windows), on passe par curl."""
    # User-Agent explicite : Cloudflare refuse (403) celui de Python par défaut
    headers = {"Authorization": f"Bearer {token}", "User-Agent": "PilePoil-mesure/1.0"}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.URLError as err:
        if "CERTIFICATE" not in str(err).upper():
            raise
    # Les en-têtes passent par un fichier : le jeton ne doit pas apparaître dans la liste des processus
    header_file = WORK / ".curl-headers"
    header_file.write_text("".join(f"{k}: {v}\n" for k, v in headers.items()), encoding="utf-8")
    try:
        result = subprocess.run(["curl", "-sS", "--fail", "-H", f"@{header_file}", url], capture_output=True, timeout=90)
    finally:
        header_file.unlink(missing_ok=True)
    if result.returncode != 0:
        sys.exit("Téléchargement impossible : " + result.stderr.decode("utf-8", "replace").strip())
    return json.loads(result.stdout.decode("utf-8"))


def fetch_all(since_ms, until_ms):
    """Télécharge les relevés par pages de 2 000 et les ajoute à mesures/export.jsonl (reprise là où on s'était arrêté)."""
    WORK.mkdir(exist_ok=True)
    token = read_token()
    start = since_ms
    if EXPORT_FILE.exists():
        last = 0
        with EXPORT_FILE.open(encoding="utf-8") as f:
            for line in f:
                last = json.loads(line)["t"]
        start = max(start, last + 1)
    total = 0
    with EXPORT_FILE.open("a", encoding="utf-8") as out:
        while True:
            url = f"{EXPORT_URL}?from={int(start)}&to={int(until_ms)}"
            # User-Agent explicite : Cloudflare refuse (403) celui de Python par défaut
            page = http_get_json(url, token)
            if not page:
                break
            for record in page:
                out.write(json.dumps(record, separators=(",", ":")) + "\n")
            total += len(page)
            start = page[-1]["t"] + 1
            print(f"  … {total} relevés téléchargés", end="\r", flush=True)
    print(f"Téléchargement terminé : {total} nouveaux relevés dans {EXPORT_FILE}")


def load_records(path, since_ms, until_ms):
    records = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            record = json.loads(line)
            if since_ms <= record["t"] < until_ms:
                records.append(record)
    return records


# ---------------------------------------------------------------- statistiques simples

def quantile(values, q):
    if not values:
        return None
    ordered = sorted(values)
    pos = (len(ordered) - 1) * q
    low, high = math.floor(pos), math.ceil(pos)
    return ordered[low] + (ordered[high] - ordered[low]) * (pos - low)


def summarize(errors):
    """Erreurs en secondes (réel - prédit). Retourne un dict de mesures, ou None s'il n'y en a pas."""
    if not errors:
        return None
    absolute = [abs(e) for e in errors]
    return {
        "n": len(errors),
        "median": statistics.median(errors),
        "mae": sum(absolute) / len(absolute),
        "p90abs": quantile(absolute, 0.9),
        "w60": sum(a <= 60 for a in absolute) / len(absolute),
        "w120": sum(a <= 120 for a in absolute) / len(absolute),
    }


def fmt_s(value):
    return "  -  " if value is None else f"{value:+5.0f}s"


def fmt_row(label, s):
    if not s:
        return f"  {label:<22} (aucune mesure)"
    return (f"  {label:<22} n={s['n']:<6} biais {fmt_s(s['median'])}  erreur moy. {s['mae']:4.0f}s  "
            f"90% sous {s['p90abs']:4.0f}s  ±1 min {s['w60'] * 100:3.0f}%  ±2 min {s['w120'] * 100:3.0f}%")


# ---------------------------------------------------------------- latence et rythme des positions

def analyze_feed(fixes_by_bus, lag):
    print("\n=== 1. Les relevés eux-mêmes ===")
    intervals, flips = [], []
    for fixes in fixes_by_bus.values():
        for prev, cur in zip(fixes, fixes[1:]):
            gap = (cur["t"] - prev["t"]) / 1000
            if gap < 180:
                intervals.append(gap)
            # Changement de minute de l'horodate : la position date alors d'un instant proche du début de cette minute
            if prev["hms"] and cur["hms"] and cur["hms"] > prev["hms"] and gap < 120:
                flips.append((cur["t"] - cur["hms"]) / 1000)
    if intervals:
        print(f"  Un bus change de position tous les {quantile(intervals, 0.1):.0f} à {quantile(intervals, 0.9):.0f} s "
              f"(médiane {statistics.median(intervals):.0f} s), sur {len(intervals)} intervalles.")
    if flips:
        med_gap = statistics.median(intervals) if intervals else 30
        estimate = statistics.median(flips) - med_gap / 2 - 7.5
        print(f"  Retard des positions : à chaque changement de minute de l'horodate, le relevé arrive {statistics.median(flips):.0f} s "
              f"après le début de cette minute (médiane de {len(flips)} cas).")
        print(f"  => retard estimé de l'API ≈ {estimate:.0f} s (valeur très approximative : l'horodate n'a pas les secondes ; "
              f"l'appli suppose {lag:.0f} s).")
    else:
        print("  (pas assez de relevés pour estimer le retard des positions)")


# ---------------------------------------------------------------- rattachement des bus aux voyages

def split_runs(fixes):
    """Un trajet = positions successives d'un même bus, même ligne et même destination, sans trou de plus de 10 min."""
    runs, current = [], []
    for fix in fixes:
        if fix["waiting"]:
            if len(current) >= MIN_RUN_FIXES:
                runs.append(current)
            current = []
            continue
        if current and (fix["t"] - current[-1]["t"] > RUN_BREAK * 1000 or fix["line"] != current[-1]["line"]
                        or fix["dest"] != current[-1]["dest"]):
            if len(current) >= MIN_RUN_FIXES:
                runs.append(current)
            current = []
        current.append(fix)
    if len(current) >= MIN_RUN_FIXES:
        runs.append(current)
    return runs


def candidates(route, trip, px, py, seen_sec):
    """Tous les placements possibles du bus sur le voyage (un par segment proche) : liste de (progress, delay, dist).
    Même calcul que matchVehicle de l'appli, mais on garde les segments ambigus (parcours qui repasse au même endroit)."""
    times, stops = trip["times"], route["stops"]
    found = []
    for i in range(len(times) - 1):
        a, b = stops[times[i][0]], stops[times[i + 1][0]]
        dx, dy = b["x"] - a["x"], b["y"] - a["y"]
        len2 = dx * dx + dy * dy
        t = 0 if len2 == 0 else max(0, min(1, ((px - a["x"]) * dx + (py - a["y"]) * dy) / len2))
        dist = math.hypot(px - (a["x"] + t * dx), py - (a["y"] + t * dy))
        if dist > MATCH_MAX_DISTANCE:
            continue
        scheduled = times[i][1] + t * (times[i + 1][1] - times[i][1])
        raw_delay = seen_sec - scheduled
        if raw_delay < MAX_EARLY or raw_delay > MAX_LATE:
            continue
        # Bus qui attend au départ avant l'heure : il partira à l'heure (règle de l'appli)
        delay = 0 if (i == 0 and t < 0.15 and raw_delay < 0) else raw_delay
        found.append((i + t, delay, dist))
    return found


def best_path(per_fix):
    """Choisit un placement par position en gardant un trajet cohérent : le bus ne recule pas et son retard varie peu
    (programmation dynamique). per_fix : liste de listes de candidats. Retourne une liste (None si aucun candidat)."""
    indexes = [k for k, c in enumerate(per_fix) if c]
    if not indexes:
        return [None] * len(per_fix)
    cost = [[c[2] / 5 for c in per_fix[indexes[0]]]]
    back = [[None] * len(per_fix[indexes[0]])]
    for prev_k, k in zip(indexes, indexes[1:]):
        row, links = [], []
        for cand in per_fix[k]:
            best, best_from = float("inf"), None
            for n, prev in enumerate(per_fix[prev_k]):
                if cand[0] < prev[0] - 0.3:      # pas de marche arrière notable
                    continue
                c = cost[-1][n] + abs(cand[1] - prev[1])
                if c < best:
                    best, best_from = c, n
            row.append(best + cand[2] / 5)
            links.append(best_from)
        # Si aucun enchaînement n'est possible, on repart de zéro plutôt que de perdre le trajet
        if all(c == float("inf") for c in row):
            row = [min(cost[-1]) + c[2] / 5 for c in per_fix[k]]
            links = [None] * len(row)
        cost.append(row)
        back.append(links)
    chosen = [None] * len(per_fix)
    n = min(range(len(cost[-1])), key=lambda i: cost[-1][i])
    for pos in range(len(indexes) - 1, -1, -1):
        chosen[indexes[pos]] = per_fix[indexes[pos]][n]
        if pos > 0:
            n = back[pos][n] if back[pos][n] is not None else min(range(len(cost[pos - 1])), key=lambda i: cost[pos - 1][i])
    return chosen


def match_run(gtfs, run, lag):
    """Retourne la liste des (score, voyage, jour, placements par position) possibles pour un trajet, du meilleur au pire."""
    route = gtfs.route(run[0]["line"])
    if route is None:
        return []
    first_obs = run[0]["t"] - lag * 1000
    dest = normalize(run[0]["dest"])
    local_day = to_paris(first_obs).date()
    trips = route["trips"]
    if dest:
        filtered = [t for t in trips if dest in normalize(t["headsign"]) or normalize(t["headsign"]) in dest
                    or dest == normalize(route["stops"][t["times"][-1][0]].get("name", ""))]
        trips = filtered or trips
    found = []
    for offset in (-1, 0):
        day = local_day + datetime.timedelta(days=offset)
        base = service_base(day)
        seen_first = (first_obs - base) / 1000
        seen_last = (run[-1]["t"] - lag * 1000 - base) / 1000
        for trip in trips:
            times = trip["times"]
            if seen_last < times[0][1] - 30 * 60 or seen_first > times[-1][1] + 30 * 60:
                continue
            if not gtfs.service_runs(trip["service"], day):
                continue
            placed = best_path([candidates(route, trip, fix["x"], fix["y"], (fix["t"] - lag * 1000 - base) / 1000)
                                for fix in run])
            valid = [p for p in placed if p is not None]
            if len(valid) < MIN_RUN_FIXES or len(valid) < 0.7 * len(run):
                continue
            progress = [p[0] for p in valid]
            increasing = sum(b >= a - 0.05 for a, b in zip(progress, progress[1:])) / max(1, len(progress) - 1)
            if increasing < 0.85:
                continue
            delays = [p[1] for p in valid]
            jumpiness = sum(abs(b - a) for a, b in zip(delays, delays[1:])) / max(1, len(delays) - 1)
            # Même critère que l'appli (retard le plus faible, bus proche du parcours) + régularité du retard
            mean_delay = sum(abs(d) for d in delays) / len(delays)
            score = mean_delay + jumpiness + sum(p[2] for p in valid) / len(valid) / 5 + (1 - len(valid) / len(run)) * 600
            found.append((score, trip, day, base, placed))
    return sorted(found, key=lambda f: f[0])


def assign(gtfs, runs, lag):
    """Un voyage par trajet et un trajet par voyage, du plus cohérent au moins cohérent (comme l'appli)."""
    pairs = []
    for index, run in enumerate(runs):
        for score, trip, day, base, placed in match_run(gtfs, run, lag):
            pairs.append((score, index, trip, day, base, placed))
    pairs.sort(key=lambda p: p[0])
    taken_runs, taken_trips, matches = set(), set(), []
    for score, index, trip, day, base, placed in pairs:
        key = (trip["id"], day)
        if index in taken_runs or key in taken_trips:
            continue
        taken_runs.add(index)
        taken_trips.add(key)
        matches.append({"run": runs[index], "trip": trip, "day": day, "base": base, "placed": placed, "score": score})
    return matches


# ---------------------------------------------------------------- passages réels et prédictions

def passages_of(gtfs, match, lag):
    """Heure réelle de passage à chaque arrêt du voyage (ms UTC) : {indice dans trip.times: ms}."""
    run, placed = match["run"], match["placed"]
    points = [(fix["t"] - lag * 1000, p[0]) for fix, p in zip(run, placed) if p is not None]
    result = {}
    running = -1.0
    monotone = []
    for obs, progress in points:           # on ne laisse jamais la progression reculer
        running = max(running, progress)
        monotone.append((obs, running))
    for (o1, p1), (o2, p2) in zip(monotone, monotone[1:]):
        if (o2 - o1) / 1000 > MAX_FIX_GAP or p2 <= p1:
            continue
        for j in range(math.ceil(p1 + 1e-9), math.floor(p2) + 1):
            if p1 < j <= p2 and j not in result:
                result[j] = o1 + (o2 - o1) * (j - p1) / (p2 - p1)
    return result


def day_kind(day):
    return "semaine" if day.weekday() < 5 else ("samedi" if day.weekday() == 5 else "dimanche")


def hour_band(sec):
    return int(sec // 3600)


def build_measures(gtfs, matches, lag):
    """Une mesure par (position du bus, arrêt à venir) avec les 3 prédictions et la vérité."""
    stop_rows, shots = [], []
    for match in matches:
        trip, day, base = match["trip"], match["day"], match["base"]
        times, line = trip["times"], match["run"][0]["line"]
        actual = passages_of(gtfs, match, lag)
        for j, actual_ms in actual.items():
            sched_ms = base + times[j][1] * 1000
            stop_rows.append({"line": line, "headsign": trip["headsign"], "trip": trip["id"], "day": day, "stop_index": j,
                              "quay": gtfs.route(line)["stops"][times[j][0]]["id"], "sched_ms": sched_ms,
                              "actual_ms": actual_ms, "delay": (actual_ms - sched_ms) / 1000})
        for fix, placed in zip(match["run"], match["placed"]):
            if placed is None:
                continue
            progress, delay, _ = placed
            for j, actual_ms in actual.items():
                if j < progress - 0.1:
                    continue
                horizon = (actual_ms - fix["t"]) / 60000
                if not 0 < horizon <= HORIZON_BINS[-1][1]:
                    continue
                sched_s = times[j][1]
                shots.append({"line": line, "headsign": trip["headsign"], "day": day, "band": hour_band(sched_s),
                              "horizon": horizon, "sched_ms": base + sched_s * 1000, "actual_ms": actual_ms, "delay_now": delay})
    return stop_rows, shots


def history_table(stop_rows):
    """Retards réels groupés par (ligne, sens, heure, type de jour, date) pour le « retard habituel »."""
    table = defaultdict(lambda: defaultdict(list))
    for row in stop_rows:
        sched_s = (row["sched_ms"] - service_base(row["day"])) / 1000
        key = (row["line"], row["headsign"], hour_band(sched_s), day_kind(row["day"]))
        table[key][row["day"]].append(row["delay"])
    return table


def habitual_delay(table, shot):
    key = (shot["line"], shot["headsign"], shot["band"], day_kind(shot["day"]))
    others = [d for day, values in table.get(key, {}).items() if day != shot["day"] for d in values]
    if len(others) < HISTORY_MIN_SAMPLES:
        return None
    return statistics.median(others)


# ---------------------------------------------------------------- rapport

def report(stop_rows, shots, matches, runs_total, lag):
    print("\n=== 2. Rattachement des bus aux horaires ===")
    print(f"  {runs_total} trajets de bus repérés, {len(matches)} rattachés à un voyage du GTFS "
          f"({100 * len(matches) / max(1, runs_total):.0f} %), {len(stop_rows)} passages à un arrêt datés.")
    if not stop_rows:
        print("  Pas assez de données pour la suite.")
        return

    print("\n=== 3. L'horaire théorique seul : de combien le bus s'écarte-t-il de l'horaire ? (retard réel à l'arrêt) ===")
    print(fmt_row("tous les passages", summarize([r["delay"] for r in stop_rows])))
    by_line = defaultdict(list)
    by_band = defaultdict(list)
    by_kind = defaultdict(list)
    for r in stop_rows:
        by_line[r["line"]].append(r["delay"])
        by_band[hour_band((r["sched_ms"] - service_base(r["day"])) / 1000)].append(r["delay"])
        by_kind[day_kind(r["day"])].append(r["delay"])
    print("  (biais = retard moyen du bus ; « erreur moy. » = écart moyen à l'horaire)")
    for line in sorted(by_line, key=lambda x: (len(x), x)):
        print(fmt_row(f"ligne {line}", summarize(by_line[line])))
    for band in sorted(by_band):
        print(fmt_row(f"à {band} h", summarize(by_band[band])))
    for kind in ("semaine", "samedi", "dimanche"):
        if kind in by_kind:
            print(fmt_row(kind, summarize(by_kind[kind])))

    print("\n=== 4. Précision des prédictions selon le temps restant avant l'arrivée ===")
    print("  A = horaire théorique | B = ce que fait l'appli (horaire + retard actuel) | C = horaire + retard habituel (autres jours)")
    table = history_table(stop_rows)
    days_with_data = {r["day"] for r in stop_rows}
    for lo, hi in HORIZON_BINS:
        subset = [s for s in shots if lo < s["horizon"] <= hi]
        if not subset:
            continue
        err_a = [(s["actual_ms"] - s["sched_ms"]) / 1000 for s in subset]
        err_b = [(s["actual_ms"] - s["sched_ms"]) / 1000 - s["delay_now"] for s in subset]
        err_c = []
        for s in subset:
            hist = habitual_delay(table, s)
            if hist is not None:
                err_c.append((s["actual_ms"] - s["sched_ms"]) / 1000 - hist)
        print(f"\n  Arrivée dans {lo} à {hi} min :")
        print(fmt_row("A  théorique", summarize(err_a)))
        print(fmt_row("B  appli (retard actuel)", summarize(err_b)))
        print(fmt_row("C  retard habituel", summarize(err_c)) if err_c else
              f"  {'C  retard habituel':<22} (pas assez de jours : {len(days_with_data)} jour(s) de mesures)")
    print("\n  Lecture : « erreur moy. » = écart moyen entre l'heure annoncée et le passage réel ; « ±1 min » = part des"
          "\n  annonces justes à 1 minute près. B devrait battre A, surtout quand l'arrivée est proche.")
    print(f"\n  Limites : la date du passage réel est elle-même estimée (positions toutes les 20-40 s, retard supposé {lag:.0f} s) :"
          "\n  compte ±15 à 20 s d'incertitude sur la « vérité ». Un bus qui ne bouge pas (arrêt, feu) n'envoie pas de position.")


def write_csv(path, stop_rows):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["ligne", "sens", "voyage", "jour", "arret_quai", "horaire_theorique", "passage_reel", "retard_s"])
        for r in stop_rows:
            writer.writerow([r["line"], r["headsign"], r["trip"], r["day"], r["quay"],
                             to_paris(r["sched_ms"]).strftime("%Y-%m-%d %H:%M:%S"),
                             to_paris(r["actual_ms"]).strftime("%Y-%m-%d %H:%M:%S"), round(r["delay"])])
    print(f"\nPassages exportés dans {path}")


# ---------------------------------------------------------------- mise en forme des relevés

def build_fixes(records):
    """records du collecteur -> {id du bus: positions triées}. Format d'un relevé :
    [id, ligne, destination, lat, lon, horodate, icone]."""
    by_bus = defaultdict(list)
    for record in records:
        for item in record["data"]:
            bus_id, line, dest, lat, lon, horodate, icon = item
            by_bus[bus_id].append({
                "t": record["t"], "line": str(line), "dest": dest or "", "x": lon * LON_M, "y": lat * LAT_M,
                "hms": parse_horodate(horodate), "waiting": icon == "T",
            })
    for fixes in by_bus.values():
        fixes.sort(key=lambda f: f["t"])
    return by_bus


def analyze(records, lag, csv_path=None):
    if not records:
        sys.exit("Aucun relevé à analyser (période vide ? lance d'abord avec --fetch).")
    first, last = to_paris(records[0]["t"]), to_paris(records[-1]["t"])
    print(f"{len(records)} relevés, du {first:%d/%m/%Y %H:%M} au {last:%d/%m/%Y %H:%M} (heure de Paris).")
    by_bus = build_fixes(records)
    analyze_feed(by_bus, lag)
    gtfs = Gtfs()
    runs = [run for fixes in by_bus.values() for run in split_runs(fixes)]
    matches = assign(gtfs, runs, lag)
    stop_rows, shots = build_measures(gtfs, matches, lag)
    report(stop_rows, shots, matches, len(runs), lag)
    if csv_path:
        write_csv(csv_path, stop_rows)
    return stop_rows, shots


# ---------------------------------------------------------------- auto-test sur des bus simulés

def simulate_day(trip, route, day, bus_id, extra, rng):
    """Relevés d'un bus qui suit le voyage `trip` ce jour-là avec le retard extra(indice d'arrêt) ; positions toutes les 20-40 s,
    reçues 25 à 40 s plus tard (retard de l'API + gigue)."""
    base = service_base(day)
    times, stops = trip["times"], route["stops"]
    records, fix_ms = [], base + times[0][1] * 1000 + 120_000
    end_ms = base + times[-1][1] * 1000 + 200_000
    while fix_ms < end_ms:
        sched_s = (fix_ms - base) / 1000
        progress = None
        for i in range(len(times) - 1):   # segment où (heure théorique + retard) encadre l'instant
            d = extra(i)
            if times[i][1] + d <= sched_s <= times[i + 1][1] + extra(i + 1):
                progress = i + (sched_s - times[i][1] - d) / max(1, (times[i + 1][1] + extra(i + 1)) - (times[i][1] + d))
                break
        if progress is not None:
            i = int(progress)
            f = progress - i
            a, b = stops[times[i][0]], stops[times[min(i + 1, len(times) - 1)][0]]
            x, y = a["x"] + f * (b["x"] - a["x"]), a["y"] + f * (b["y"] - a["y"])
            horodate = to_paris(fix_ms).strftime("%d/%m/%Y %H:%M")
            received = fix_ms + (25 + rng.uniform(0, 15)) * 1000
            records.append({"t": received, "data": [[bus_id, "3", trip["headsign"], y / LAT_M, x / LON_M, horodate, "3"]]})
        fix_ms += rng.uniform(20, 40) * 1000
    return records


def selftest():
    """Simule le même voyage sur 6 jours avec un retard connu (120 s puis 180 s) et vérifie que le script le retrouve,
    que la prédiction B (appli) bat l'horaire théorique et que C (historique) fonctionne dès qu'il y a plusieurs jours."""
    import random
    gtfs = Gtfs()
    route = gtfs.route("3")
    start = datetime.date(2026, 12, 14)
    trip, days = None, []
    for candidate in route["trips"]:
        if len(candidate["times"]) > 15 and 8 * 3600 < candidate["times"][0][1] < 18 * 3600:
            runs_on = [start + datetime.timedelta(days=n) for n in range(120)
                       if gtfs.service_runs(candidate["service"], start + datetime.timedelta(days=n))]
            if len(runs_on) >= 6:
                trip, days = candidate, runs_on[:6]
                break
    assert trip, "voyage de test introuvable"
    times = trip["times"]
    extra = lambda index: 120 + 60 * index / (len(times) - 1)
    rng = random.Random(7)
    records = []
    for n, d in enumerate(days):
        records += simulate_day(trip, route, d, f"urb-{n}", extra, rng)
    records.sort(key=lambda r: r["t"])
    print(f"Test : {len(records)} relevés simulés du voyage {trip['id']} sur {len(days)} jours, retard simulé 120 à 180 s.")
    stop_rows, shots = analyze(records, DEFAULT_LAG)
    assert len(stop_rows) >= 6 * len(times) * 0.7, f"trop peu de passages datés : {len(stop_rows)}/{6 * len(times)}"
    signed = [r["delay"] - extra(r["stop_index"]) for r in stop_rows]
    mean_error = sum(abs(e) for e in signed) / len(signed)
    print(f"\nÉcart signé moyen : {sum(signed) / len(signed):+.0f} s (attendu : +8 s environ = gigue simulée du retard des positions)")
    print(f"Écart moyen entre le retard retrouvé et le retard simulé : {mean_error:.0f} s")
    assert mean_error < 20, "le retard retrouvé est trop loin du retard simulé"
    close = [s for s in shots if s["horizon"] <= 5]
    err_a = [abs((s["actual_ms"] - s["sched_ms"]) / 1000) for s in close]
    err_b = [abs((s["actual_ms"] - s["sched_ms"]) / 1000 - s["delay_now"]) for s in close]
    assert err_b and sum(err_b) / len(err_b) < sum(err_a) / len(err_a) / 2, "B devrait nettement battre l'horaire théorique"
    table = history_table(stop_rows)
    err_c = [abs((s["actual_ms"] - s["sched_ms"]) / 1000 - h) for s in close if (h := habitual_delay(table, s)) is not None]
    assert err_c and sum(err_c) / len(err_c) < sum(err_a) / len(err_a) / 2, "C devrait nettement battre l'horaire théorique"
    print("AUTO-TEST RÉUSSI")


# ---------------------------------------------------------------- programme principal

def parse_day(text, end=False):
    day = datetime.datetime.strptime(text, "%Y-%m-%d")
    return paris_to_ms(day + datetime.timedelta(days=1 if end else 0))


def main():
    parser = argparse.ArgumentParser(description="Mesure de précision du temps réel Pile Poil")
    parser.add_argument("--fetch", action="store_true", help="télécharge d'abord les relevés du collecteur")
    parser.add_argument("--input", default=str(EXPORT_FILE), help="fichier de relevés (jsonl)")
    parser.add_argument("--since", help="premier jour analysé (AAAA-MM-JJ)")
    parser.add_argument("--until", help="dernier jour analysé, inclus (AAAA-MM-JJ)")
    parser.add_argument("--lag", type=float, default=DEFAULT_LAG, help="retard supposé des positions de l'API, en secondes")
    parser.add_argument("--csv", help="exporte chaque passage mesuré dans ce fichier CSV")
    parser.add_argument("--selftest", action="store_true", help="teste le script sur des bus simulés")
    args = parser.parse_args()
    if args.selftest:
        selftest()
        return
    since = parse_day(args.since) if args.since else 0
    until = parse_day(args.until, end=True) if args.until else datetime.datetime.now().timestamp() * 1000 + 86400000
    if args.fetch:
        fetch_all(since, until)
    if not Path(args.input).exists():
        sys.exit(f"{args.input} n'existe pas : lance d'abord avec --fetch.")
    analyze(load_records(args.input, since, until), args.lag, args.csv)


if __name__ == "__main__":
    # Console Windows : forcer l'UTF-8 pour les accents
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
