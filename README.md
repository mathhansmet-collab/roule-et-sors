# ♿ Roule & Sors

Guide PWA des sorties, soirées, concerts et balades accessibles en fauteuil roulant, avec une passerelle vers **GPS PMR**.

## Mise en ligne sur GitHub Pages
1. Créez un dépôt (ex. `roule-et-sors`) et déposez **tout le contenu** de ce dossier à la racine (y compris `vendor/` et `icons/`).
2. Dans le dépôt, allez dans **Settings → Pages → Branch : `main` / `(root)`**, puis cliquez sur **Save**.
3. Votre site sera disponible à l'adresse `https://<votre-compte>.github.io/roule-et-sors/`.

L'application fonctionne immédiatement en **mode démo** (6 sorties + 3 balades à Angers, avec des données fictives).

## Configuration (en haut de `app.js`)
| Constante | Rôle |
|---|---|
| `OPENAGENDA_API_KEY` | Clé publique OpenAgenda (profil → Paramètres → Clé API) |
| `OPENAGENDA_AGENDA_UID` | UID de l'agenda à lire (l'API v2 lit agenda par agenda) |
| `GPS_PMR_URL` | Chemin de votre app GPS PMR (`../GPS_PMR/`, même site GitHub Pages) |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | Partage global des fiches (optionnel) |
| `CONFIRMATIONS_FOR_COMMUNITY_BADGE` | Nombre de confirmations nécessaires pour obtenir le badge « Testé en fauteuil » |

Les événements OpenAgenda sont filtrés avec `accessibility[]=mi`, `city[]=<ville>` et `relative[]=current|upcoming`.

## Restaurants (onglet Restos)
- Accessibilité : **acceslibre** (base nationale des ERP, ministère de la Transition écologique), lue sans clé via l'API tabulaire de data.gouv.fr (`ACCESLIBRE_RID` dans `app.js` ; si data.gouv remplace le fichier, l'app retrouve seule le nouveau).
- Cuisine, horaires, téléphone, terrasse, végé : **OpenStreetMap** (Overpass). Les deux sources sont fusionnées par nom et position.
- `data/restos-angers.json` : copie OSM (5 km autour du centre d'Angers) pour un affichage immédiat, régénérée le 12/12/2026.

## Supabase (optionnel)
Exécutez `supabase.sql` dans le SQL Editor de Supabase, puis renseignez les deux constantes. Sans ces réglages, toutes les données restent dans le `localStorage` de l'appareil.

## Mise à jour
À chaque nouvelle version, incrémentez `VERSION` dans `sw.js` pour que les téléphones récupèrent les nouveaux fichiers.

## Passerelle vers GPS PMR
À l'ouverture d'une fiche géolocalisée (liste ou carte), une modale propose : « Voulez-vous lancer l'itinéraire vers … dans GPS PMR ? ».
« Oui » ouvre `../GPS_PMR/?dest_lat=…&dest_lon=…&dest_name=…&dest_addr=…` dans un nouvel onglet (la fiche reste ouverte) ; GPS PMR calcule alors l'itinéraire.
Le bouton ⌂ de l'en-tête ramène au portail https://mathhansmet-collab.github.io/.
