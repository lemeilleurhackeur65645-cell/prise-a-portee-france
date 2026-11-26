# Prise à Portée

Carte ouverte des lieux où trouver une prise électrique en France métropolitaine.

Le projet distingue clairement :

- les prises ou alimentations explicitement signalées dans OpenStreetMap ;
- les bibliothèques publiques, qui sont des lieux potentiellement utiles mais où
  la présence d'une prise n'est pas garantie ;
- les propositions de la communauté, affichées comme telles et non certifiées.

Les données sont consultées au fur et à mesure du déplacement de la carte. Cela
évite de télécharger un extrait OpenStreetMap de plusieurs gigaoctets ou de
solliciter les services publics pour une extraction de tout le pays.

## Utiliser le site

Le site est une application statique, sans compte utilisateur et sans
géolocalisation automatique. Ouvre la carte, déplace-la vers une zone, puis
sélectionne **Chercher dans cette zone**. La position n'est demandée qu'après
un clic sur **Autour de moi**.

Les bibliothèques sont chargées depuis le jeu de données « Bibliothèques
publiques » de data.gouv.fr (Licence Ouverte 2.0). Elles sont affichées comme
lieux potentiels, jamais comme des prises confirmées.

## Déploiement

Le workflow GitHub Pages publie le site et rafraîchit chaque semaine le fichier
des bibliothèques. Le site est prévu pour l'URL de projet GitHub Pages :

`https://lemeilleurhackeur65645-cell.github.io/prise-a-portee-france/`

Le workflow peut aussi être lancé manuellement depuis l'onglet Actions.

## Sources et limites

- **OpenStreetMap** : prises et lieux cartographiés par ses contributeurs,
  interrogés dans la zone visible via Overpass. Attribution © OpenStreetMap
  contributors, données sous ODbL.
- **data.gouv.fr / Ministère de la Culture** : adresses de bibliothèques des
  collectivités territoriales, Licence Ouverte 2.0. Une bibliothèque n'est pas
  une preuve qu'une prise est accessible.
- **Contributions** : les propositions sont soumises comme issues GitHub,
  vérifiées avant d'être ajoutées au fichier communautaire, puis toujours
  identifiées comme contributions de la communauté.
- **Bibliothèque cartographique Leaflet** : distribuée sous licence BSD 2-Clause
  (texte inclus dans `site/assets/vendor/leaflet/LICENSE`).

Les prises publiques ne sont pas toutes répertoriées dans les bases ouvertes.
Une absence de marqueur ne signifie donc pas qu'il n'y a pas de prise sur place.
Les données cartographiques peuvent aussi être anciennes ou inexactes : vérifie
les conditions d'accès auprès du lieu.

Les tuiles cartographiques sont fournies par OpenStreetMap. Merci de respecter
la [politique d'utilisation des tuiles](https://operations.osmfoundation.org/policies/tiles/)
et l'[attribution OSM](https://www.openstreetmap.org/copyright).

## Proposer une prise

Utilise **Proposer un lieu** sur le site. Le formulaire s'ouvre dans GitHub et
nécessite un compte GitHub. Indique l'adresse précise, ce que tu as observé et
la date. Ne fournis pas de données personnelles. Après vérification, une
contribution peut apparaître sur la carte avec son origine communautaire.

## Développement local

Sers le dossier `site/` avec n'importe quel serveur HTTP statique. La page ne
fonctionne pas de façon fiable depuis `file://`, notamment pour le chargement
des données JSON.

```sh
python -m http.server 8000 --directory site
```

Le script `scripts/fetch_libraries.py` télécharge et réduit le jeu de données
ouvert. Il n'enregistre aucun identifiant ni donnée personnelle.
