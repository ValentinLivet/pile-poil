# Pile Poil

**Les bus de Belfort (réseau Optymo) en temps réel, et l'heure pile pour partir.**

Appli web gratuite, sans compte et sans pub, qui s'installe sur le téléphone depuis le navigateur (PWA).

👉 **https://valentinlivet.github.io/pile-poil/**

Appli indépendante, non affiliée à Optymo.

## Ce qu'elle fait

- **Carte en direct** : les bus en temps réel, les arrêts, les lignes, ta position, les vélos et l'autopartage.
- **Horaires par arrêt** : les prochains passages, avec l'horaire prévu et l'heure prédite d'après la position du bus.
- **Trajets** (Maison ⇄ Travail…) : l'heure limite pour partir de chez toi. Elle tient compte de la marche, des correspondances et d'une marge.
- **Itinéraire** vers n'importe quelle adresse : bus, vélo, voiture ou à pied.
- **Emploi du temps** : saisi à la main ou importé depuis un agenda (.ics). L'appli calcule quand partir à l'aller et au retour.
- **Alertes** : une notification quand il faut partir, même appli fermée. Elle tient compte du retard réel du bus et peut se couper pendant les vacances.
- **Hors ligne** : les horaires théoriques marchent sans réseau.
- **Sauvegarde** : un fichier pour transférer tes réglages sur un autre téléphone.

## Vie privée

Tes lieux, trajets, favoris et ton emploi du temps restent dans ton téléphone.

Il n'y a ni compte, ni pistage, ni cookies publicitaires.

Si tu actives les alertes, le serveur reçoit seulement les heures et le texte des alertes des 7 prochains jours. Il ne reçoit jamais ta position. Le détail est dans l'appli : Aide › Mes données.

## Comment c'est fait

| Partie | Rôle | Hébergement (gratuit) |
| --- | --- | --- |
| `docs/` | L'appli : HTML, CSS et JavaScript simples, sans outil de compilation | GitHub Pages |
| `docs/data/` | Horaires théoriques (GTFS) convertis en petits fichiers JSON par `scripts/build_gtfs.py` | GitHub Pages |
| `push-worker/` | Serveur d'alertes : notifications Web Push sans contenu, base D1, vérification du retard réel | Cloudflare Workers |
| `collector/` | Relève les positions des bus pour mesurer les retards habituels | Cloudflare Workers |
| `.github/workflows/` | Mise à jour automatique du GTFS et surveillance quotidienne | GitHub Actions |

Pour lancer en local (Python 3) :

```
python -m http.server 8000 --directory docs
```

puis ouvrir http://localhost:8000.

## Sources et licences des données

- Horaires, arrêts, lignes, vélos et autopartage : Optymo, via [transport.data.gouv.fr](https://transport.data.gouv.fr) (licence ODbL).
- Position des bus : site optymo.fr. Ce flux n'est pas officiel et peut être indisponible ; l'appli passe alors aux horaires théoriques.
- Fond de carte : © [contributeurs OpenStreetMap](https://www.openstreetmap.org/copyright), [OpenFreeMap](https://openfreemap.org) et © [OpenMapTiles](https://www.openmaptiles.org/).
- Bibliothèques de carte, hébergées avec l'appli : [Leaflet](https://leafletjs.com) (BSD-2), [MapLibre GL JS](https://maplibre.org) (BSD-3) et [maplibre-gl-leaflet](https://github.com/maplibre/maplibre-gl-leaflet) (ISC). Leurs licences sont dans `docs/vendor/`.
