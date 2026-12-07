# Retouche ODF

Une page web pour corriger une coquille dans un document LibreOffice
(`.odt` Writer, `.odg` Draw, `.odp` Impress) depuis n'importe quel appareil,
sans LibreOffice et sans serveur.

L'éditeur est volontairement « chirurgical » : il affiche le texte du document,
paragraphe par paragraphe, et ne réécrit dans le fichier que les caractères
modifiés. Styles, images, schémas et mise en page ne sont jamais touchés.

## Utilisation

1. Ouvrir un document (Google Drive ou fichier de l'appareil).
2. Chercher le mot fautif, toucher le paragraphe, corriger, valider avec Entrée.
3. Enregistrer : le fichier est remplacé dans Drive (l'ancienne version reste
   dans l'historique des versions de Drive), ou téléchargé / réécrit sur place
   pour un fichier local.

Ce que l'éditeur ne fait pas : créer ou supprimer des paragraphes, changer la
mise en forme, déplacer des formes, modifier notes de bas de page automatiques
et champs (numéros de page, dates…). Les documents protégés par mot de passe
sont refusés.

## Mise en ligne

La page est entièrement statique (`index.html` + quelques fichiers). Il suffit
de la publier sur n'importe quel hébergement HTTPS : GitHub Pages, Netlify,
Cloudflare Pages… Pour un essai local : `python3 -m http.server` puis
<http://localhost:8000>.

## Connexion à Google Drive (à faire une fois)

La page parle directement à Google Drive depuis le navigateur. Google exige
pour cela un « identifiant client OAuth », gratuit :

1. Aller sur <https://console.cloud.google.com/>, créer un projet.
2. *API et services → Bibliothèque* : activer **Google Drive API**.
3. *API et services → Écran de consentement OAuth* : type **Externe**, puis
   ajouter votre adresse Gmail dans **Utilisateurs de test**.
4. *API et services → Identifiants → Créer des identifiants → ID client OAuth* :
   type **Application Web**, et dans **Origines JavaScript autorisées** mettre
   l'adresse où la page est hébergée (par ex. `https://exemple.github.io`,
   et `http://localhost:8000` pour les essais).
5. Copier l'identifiant (`….apps.googleusercontent.com`) dans
   *Réglages Google Drive* sur la page. Il est mémorisé par le navigateur.

Ce n'est pas un secret : il ne donne accès à rien sans votre connexion Google.
La page demande l'accès complet à Drive (nécessaire pour ouvrir des fichiers
qu'elle n'a pas créés) ; le jeton reste dans l'onglet et expire au bout d'une heure.

## Tests

`node test/run.mjs` (nécessite Playwright, LibreOffice et `pdftotext`) ouvre de
vrais fichiers LibreOffice, corrige des coquilles via l'interface, puis vérifie
avec LibreOffice que le fichier enregistré contient le texte corrigé et que
tout le reste du document est identique à l'octet près.

## Fichiers

- `odf.js` — lecture/écriture ODF et correction ciblée du XML
- `drive.js` — connexion Google et API Drive
- `app.js`, `index.html`, `style.css` — interface
- `vendor/jszip.min.js` — [JSZip](https://stuk.github.io/jszip/) (MIT)
