# ♿ Roule & Sors

Guide PWA des sorties, soirées, concerts, restaurants et balades accessibles en fauteuil roulant, partout en France (données de démonstration et instantanés pour Angers). Chaque fiche géolocalisée peut ouvrir l'itinéraire dans **GPS PMR**.

**Application en ligne :** https://mathhansmet-collab.github.io/roule-et-sors/

## Fonctionnalités

L'application a quatre onglets : **Sorties**, **Restos**, **Balades** et **Proposer**.

### Sorties (agenda + Bars & salles)
- Agenda culturel OpenAgenda filtré sur l'accessibilité (`accessibility[]=mi`), la ville et les dates à venir.
- **Bars & salles** : annuaire OpenStreetMap des bars, salles de concert et lieux culturels, avec la soirée musicale du jour choisi, le prix, le lien officiel de billetterie et un bouton « Réserver (gratuit) » pour les soirées gratuites sur réservation.
- Badges de tarif (gratuit, gratuit pour l'accompagnant…) et bouton **Billetterie officielle** sécurisé.
- Filtres unifiés pour l'agenda et Bars & salles : 3 pilules rapides et un tiroir « Plus de filtres » utilisable d'une main.
- Croisement agenda × lieux accessibles.
- L'ancienne app **Sono** (concerts) est intégrée ici : `sono/index.html` redirige vers `#sorties`.

### Restos
- Accessibilité tirée d'**acceslibre**, complétée par **OpenStreetMap** (cuisine, horaires, téléphone, terrasse, végétarien/végétalien). Chaque source est datée sur la fiche.
- Critères PMR détaillés en filtres et sur la fiche : type d'entrée, sonnette, portes, hauteur sous table, terrasse, WC adapté.
- Détails pratiques : menu (QR, papier, grands caractères, braille), ambiance sonore, table PMR réservable, réservation (OSM), appel direct.
- Mode **« Autour de moi »** en un clic : accessible + WC adapté, tri par proximité, rayon élargi automatiquement, temps de trajet selon le type de fauteuil.
- Avis terrain **« J'ai testé sur place »** : 3 questions, mesures et commentaire (table `rs_avis`), avec un compteur « Confirmé N fois · dernier avis ».
- « Prolonger la sortie à proximité » : sorties et balades accessibles à moins de 1 km.
- **Listes thématiques** (Spots sympas, Déjeuner rapide, À tester…), partageables par lien (`#liste/<données encodées>`, 30 lieux max).

### Balades
- Balades de démonstration, plus tous les sentiers balisés OpenStreetMap autour de la ville, avec une évaluation fauteuil par tronçon (revêtement) et la pente calculée par l'IGN.
- Randonnées accessibles officielles des parcs nationaux via **Geotrek** (Écrins, Pyrénées-Méditerranée, Cévennes, Guadeloupe), y compris les sentiers praticables en joëlette.
- Profil altimétrique IGN interactif, mini-profil sur les cartes (pentes raides en rouge), export GPX, favoris disponibles hors ligne, obstacles signalés depuis moins de 7 jours.

### Proposer et communauté
- Proposition de fiches, avec une alerte en temps réel si la fiche existe déjà.
- Score de fraîcheur des fiches (`last_verified_at`, `confirmations_count`, vue `rs_item_stats`) et badge « Testé en fauteuil ».

### Confort d'usage
- Cibles tactiles de 48 px, tiroir de filtres utilisable d'une main, thème **Plein soleil**, gestion des zones sûres iOS et du bouton Retour Android.
- Fonctionne hors ligne grâce au service worker.

## Structure des fichiers

| Fichier / dossier | Rôle |
|---|---|
| `index.html` | Structure de l'application (onglets, fenêtres, filtres) |
| `app.js` | Toute la logique : sources de données, filtres, cartes, passerelle GPS PMR |
| `style.css` | Styles, thèmes clair, sombre et Plein soleil |
| `sw.js` | Service worker (cache hors ligne) ; constante `VERSION` |
| `manifest.json`, `icons/` | Installation PWA |
| `supabase.sql` | Schéma Supabase (tables `rs_*`, vues, déclencheurs, sécurité RLS) |
| `data/lieux-angers.json` | Instantané OSM des bars et salles d'Angers (affichage immédiat) |
| `data/restos-angers.json` | Instantané OSM des restaurants d'Angers |
| `data/oa-index.json` | Index des agendas OpenAgenda |
| `sono/index.html` | Redirection de l'ancienne app Sono vers `#sorties` |
| `vendor/leaflet/` | Bibliothèque de carte Leaflet embarquée |

## Sources de données et API

| Source | Usage | Clé |
|---|---|---|
| **OpenAgenda** (`api.openagenda.com`, v2) | Agenda des sorties (5 agendas Pays de la Loire / Angers dans `OPENAGENDA_AGENDA_UIDS`) | Clé publique `OPENAGENDA_API_KEY` |
| **OpenStreetMap / Overpass** | Bars & salles, restaurants, sentiers balisés | Aucune |
| **acceslibre** (data.gouv.fr, API tabulaire) | Accessibilité des restaurants (`ACCESLIBRE_RID`, retrouvé seul si le fichier change) | Aucune |
| **IGN Géoplateforme** (`data.geopf.fr`) | Altimétrie (pentes, profils) et géocodage / autocomplétion d'adresses | Aucune |
| **geo.api.gouv.fr**, Nominatim | Communes et géocodage de secours | Aucune |
| **Geotrek** (instances des parcs nationaux) | Randonnées accessibles officielles | Aucune |
| **Supabase** (projet partagé avec GPS PMR) | Fiches, confirmations, avis, obstacles | Clé *publishable*, protégée par RLS |

Overpass est interrogé sur plusieurs serveurs (`OVERPASS_URLS` : overpass-api.de, private.coffee, dresel.systems, VK Maps). Le dernier serveur qui a répondu passe en tête de liste pendant 6 h. Les résultats sont gardés en cache 24 h pour les lieux, 12 h pour les restaurants et 7 jours pour les sentiers.

## Configuration (en haut de `app.js`)

| Constante | Rôle |
|---|---|
| `OPENAGENDA_API_KEY`, `OPENAGENDA_AGENDA_UIDS` | Clé publique et agendas OpenAgenda lus |
| `DEFAULT_CITY` | Ville par défaut (`Angers`) |
| `GPS_PMR_URL` | Adresse absolue de GPS PMR (fonctionne aussi depuis l'app installée) |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Partage communautaire (clé publishable uniquement, jamais `service_role`) |
| `CONFIRMATIONS_FOR_COMMUNITY_BADGE` | Nombre de confirmations pour le badge « Testé en fauteuil » |

## Lancer en local

Aucune étape de construction. Servez le dossier avec un petit serveur HTTP (le service worker ne fonctionne pas en `file://`) :

```bash
python3 -m http.server 8080
# puis ouvrez http://localhost:8080/
```

## Supabase (facultatif)

Exécutez `supabase.sql` dans le SQL Editor de Supabase (le script peut être relancé). Il crée les tables `rs_items`, `rs_confirmations`, `rs_avis` et `rs_obstacles`, la vue `rs_item_stats`, ainsi que des fonctions de garde et de limitation de débit. Sans Supabase, les données restent dans le `localStorage` de l'appareil.

## Déploiement GitHub Pages

1. **Settings → Pages → Branch : `main` / `(root)`**, puis **Save**.
2. Le site est publié à `https://mathhansmet-collab.github.io/roule-et-sors/`.
3. À chaque nouvelle version, incrémentez `VERSION` dans `sw.js` (actuellement `rs-v36`) pour que les téléphones récupèrent les nouveaux fichiers.

## Passerelle vers GPS PMR

Le bouton « Y aller » d'une fiche ouvre GPS PMR dans un nouvel onglet, avec une adresse de la forme :

```
https://mathhansmet-collab.github.io/GPS_PMR/?lat=…&lon=…&name=…&addr=…&profile=manual|assist|electric&parking=LAT,LON|libellé&from=gps|LAT,LON|libellé
```

- `profile` : type de fauteuil choisi dans la fenêtre « Y aller » (mémorisé).
- `parking` : place PMR la plus proche, quand elle est connue.
- `from` : point de départ, soit `gps` (position en direct), soit une adresse saisie et géocodée par l'IGN.

GPS PMR accepte toujours l'ancien format `dest_lat` / `dest_lon` / `dest_name` / `dest_addr`. Le bouton ⌂ de l'en-tête ramène au portail https://mathhansmet-collab.github.io/.

## Changements récents

**12/12/2026 (SW rs-v23 → rs-v36)**
- Onglet **Restos** : acceslibre + OSM partout en France, sources datées, critères PMR détaillés, filtre Végétalien, mode « Autour de moi », avis terrain « J'ai testé sur place », détails pratiques (menu, ambiance, table PMR, appel direct), « Prolonger la sortie à proximité ».
- Listes thématiques partageables par lien.
- Score de fraîcheur des fiches et alerte anti-doublon dans « Proposer ».
- Mini-profil altimétrique SVG sur les cartes de balades.
- Filtres unifiés Agenda + Bars & salles.
- Passerelle GPS PMR enrichie : profil fauteuil, parking PMR, choix du point de départ.

**04 → 06/12/2026 (SW rs-v15 → rs-v22)**
- Balades : tous les sentiers balisés OSM avec évaluation fauteuil et pente IGN, randos Geotrek des parcs, profil altimétrique interactif, export GPX, favoris hors ligne, obstacles sur 7 jours.
- Événements : colonnes Supabase `tarif`, `billetterie_url`, `gratuit_accompagnant`, badges de tarif, bouton Billetterie officielle.
- Bars & salles : soirée musicale du jour, prix, billetterie, « Réserver (gratuit) ».
- Maintenance : miroirs Overpass, bouton Retour Android, hors ligne, zones sûres iOS, thème Plein soleil, cibles de 48 px.
