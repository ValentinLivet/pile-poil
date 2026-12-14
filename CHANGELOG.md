# Journal des changements — Pile Poil

Numérotation `MAJEUR.MINEUR.CORRECTIF` :
- **CORRECTIF** (0.9.**1**) : un bug réparé, rien de nouveau ;
- **MINEUR** (0.**10**.0) : une nouveauté, rien de cassé (les numéros peuvent dépasser 9 : 0.10, 0.11… 0.100) ;
- **MAJEUR** (**1**.0.0) : l'appli est considérée comme prête (puis, plus tard, un changement qui oblige à refaire ses réglages).

Le numéro de **build** (`?v=` dans `docs/index.html`) monte à chaque mise en ligne ; il est affiché à côté de la version
dans Réglages. Tant que la version est en 0.x, l'appli est en test.

## 0.9.0 — 2026-12-14 (build 91) : première version numérotée

Tout ce qui existe depuis le début du développement (10 au 14 décembre 2026).

**Carte et bus**
- Carte des lignes et arrêts Optymo (fond OpenFreeMap vectoriel, thème clair/sombre), bus en temps réel (urbain et
  suburbain) qui glissent le long de leur ligne, vélos et autopartage Optymo, info trafic.
- Onglets Lignes, Arrêts (favoris, à proximité, A à Z), recherche d'arrêts et de lignes, fiche arrêt glissable.

**Horaires et prédictions**
- Horaires théoriques (GTFS) et prédiction « annoncé vs prédit » : heure corrigée du retard réel du bus.
- Mode dégradé sur les horaires théoriques si le temps réel est indisponible ; utilisable hors ligne.

**Trajets et itinéraires**
- Trajets personnalisés (rien de préconfiguré), heure limite pour partir de chez soi, bus du trajet, correspondances.
- Recherche d'itinéraire : bus avec jusqu'à 2 correspondances, vélo, autopartage, marche ; lieux enregistrés.

**Emploi du temps et alertes**
- Emploi du temps (alternances, vacances, date de fin) et import d'un agenda .ics (fichier ou lien d'abonnement
  synchronisé chaque jour), avec guide pas à pas pour Outlook, Gmail/Google, Apple et autres.
- Alertes « pars maintenant » appli fermée (notifications Web Push, serveur Cloudflare), avec retard vérifié en direct,
  alerte avant chaque changement, alerte « aucun bus à l'heure », rappel d'ouvrir l'appli chaque semaine.
- Corrigé juste avant cette version : plus de notification « pour rentrer » recréée le soir pour un cours déjà fini.

**Prise en main et vie privée**
- Tuto de bienvenue et guide .ics en carrousel (glissement du doigt), liste « Bien démarrer », aide, « Signaler un
  problème », sauvegarde et restauration des réglages, installation sur l'écran d'accueil (PWA).
- Rien n'est envoyé hors du téléphone sauf ce qu'exigent les alertes ; aucune donnée personnelle dans le dépôt public.

**Sous le capot**
- Collecteur Cloudflare (positions des bus toutes les 15 s) et script de mesure de précision
  (`scripts/measure_precision.py`) pour améliorer les prédictions.
- Révision complète du 13 décembre : sécurité des serveurs et de la page (CSP, limites anti-abus), accessibilité,
  bibliothèques de carte hébergées avec l'appli.
