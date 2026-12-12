"""Vérifie que le collecteur Cloudflare tourne et dit s'il y a assez de mesures pour l'analyse.

Utilisé chaque jour par .github/workflows/check-collector.yml (sur les serveurs de GitHub).
Écrit dans GITHUB_OUTPUT :
  healthy = true/false     (la collecte tourne)
  problem = texte           (ce qui ne va pas, si healthy=false)
  ready   = true/false      (assez de jours de mesures pour l'analyse)
  summary = texte           (résumé lisible)
Utilisation locale : py -3.12 scripts/check_collector.py [status.json]
  (fichier optionnel : réponse de /status déjà téléchargée, ex. avec curl, si Python n'arrive pas
  à vérifier le certificat HTTPS sur ce PC)
"""

import datetime
import json
import os
import sys
import time
import urllib.request

STATUS_URL = "https://pile-poil-collecteur.pile-poil-collecteur.workers.dev/status"
MAX_SILENCE_MIN = 30      # au-delà sans relevé réussi : la collecte est considérée en panne
READY_DAYS = 28           # 4 semaines de mesures = assez pour l'analyse par tranche horaire et type de jour


def iso_to_ms(text):
    return datetime.datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000


def main():
    now = time.time() * 1000
    problem = ""
    status = None
    try:
        if len(sys.argv) > 1:
            status = json.loads(open(sys.argv[1], encoding="utf-8").read())
        else:
            # User-Agent explicite : Cloudflare refuse (403) celui de Python par défaut
            request = urllib.request.Request(STATUS_URL, headers={"User-Agent": "PilePoil-verification/1.0"})
            with urllib.request.urlopen(request, timeout=30) as response:
                status = json.load(response)
    except Exception as err:  # site injoignable, réponse illisible…
        problem = f"La page d'état du collecteur ne répond pas : {err}"

    days = 0.0
    if status:
        last = status.get("dernier") or {}
        silence = (now - last.get("t", 0)) / 60000
        if silence > MAX_SILENCE_MIN:
            error = status.get("derniereErreur") or {}
            problem = (f"Aucun relevé réussi depuis {silence:.0f} min."
                       + (f" Dernière erreur : {error.get('message')}" if error else ""))
        if status.get("premier"):
            days = (now - iso_to_ms(status["premier"])) / 86400000
        summary = (f"{status.get('relevesEnregistres', 0)} relevés sur {days:.1f} jours, "
                   f"base de {status.get('tailleBaseMo', 0)} Mo, "
                   f"dernier relevé : {last.get('buses', '?')} bus vus.")
    else:
        summary = "État inconnu."

    healthy = not problem
    ready = healthy and days >= READY_DAYS
    print(("OK" if healthy else "PANNE : " + problem), "|", summary, "| prêt pour l'analyse :", ready)
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as f:
            f.write(f"healthy={str(healthy).lower()}\nready={str(ready).lower()}\n")
            f.write(f"problem={problem}\nsummary={summary}\n")


if __name__ == "__main__":
    main()
