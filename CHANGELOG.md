# Journal des modifications

Les changements notables d’AnimeTrace, de la plus récente à la plus ancienne version.

## 1.0.6 — en préparation

Aucun changement pour l’instant.

## 1.0.5 — 7 décembre 2026

### Nouveautés

- Roue crantée sur la fiche d’un anime : « Modifier la fiche MAL » corrige un anime mal détecté sans perdre la progression ; « Retirer de la bibliothèque » fonctionne désormais aussi pour les animes déjà vus, après confirmation. Le titre revient à la prochaine ouverture ou lecture. Un appareil resté en 1.0.4 continue d’afficher un anime déjà vu retiré ailleurs, jusqu’à sa mise à jour.

### Corrections

- Changer de fiche MAL exige de sélectionner explicitement la nouvelle fiche, et une lecture en cours d’envoi vers MAL ne repart plus vers l’ancienne fiche.

### Interface

- Dans les réglages, un clic sur le numéro de version ouvre la fiche AnimeTrace du Chrome Web Store.

## 1.0.4 — 29 novembre 2026

### Corrections

- Recherche MAL : les fiches que MAL range à part sans être réservées aux adultes (par exemple Magical★Explorer, classée PG-13) sont désormais trouvées, par la recherche comme par le rattachement automatique. Les fiches pour adultes restent exclues.
- Rétablissement du bouton d’accès à Voiranime lorsque l’adresse du prochain épisode n’est pas encore enregistrée.

### Interface

- Libellé « Ouvrir VoirAnime » sur les cartes et dans les fiches anime pour distinguer cet accès de la reprise directe d’un épisode.

## 1.0.3 — 24 novembre 2026

### Nouveautés

- Retrait manuel des animes à zéro épisode vu et confirmation des épisodes précédents depuis la bibliothèque.
- Synchronisation de ces choix entre appareils via Supabase, avec récupération des choix locaux existants.

### Corrections

- Import de sauvegarde atomique : un import interrompu ne laisse plus de données partielles.
- Les progressions inchangées ne sont plus renvoyées au cloud.
- Les réponses de l’utilisateur sont préservées pendant la synchronisation MAL.
- Reprise et rattachement des lectures plus fiables.
- Compteurs alignés entre la bibliothèque, le menu Récemment et les réglages MAL.

### Divers

- Retrait de la migration depuis la version 0.3.6.
- Documentation de publication sur le Chrome Web Store ; le script `cloud/v1-operations.sql` doit être exécuté sur Supabase avant distribution.

## 1.0.2 — 18 novembre 2026

- Retrait automatique des animes sans lecture après sept jours.

## 1.0.1 — 18 novembre 2026

- Récupération des affiches manquantes et alignement des cartes de la bibliothèque.

## 1.0.0 — 17 novembre 2026

- Refonte complète d’AnimeTrace : bibliothèque par saison de diffusion, historique indépendant des adresses des sites, synchronisation facultative via Supabase, catalogue et mise à jour de la liste MAL, export et import des sauvegardes V1.
