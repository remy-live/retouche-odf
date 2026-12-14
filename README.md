# Retouche ODF

Ouvrir et modifier ses documents LibreOffice (`.odt` Writer, `.odg` Draw,
`.odp` Impress) depuis un navigateur, sans rien installer et sans serveur.

Deux façons d'ouvrir un document :

- **Éditeur complet** (`office.html`) — le vrai LibreOffice, compilé en
  WebAssembly ([ZetaOffice](https://zetaoffice.net)), tourne dans la page. Le
  rendu est celui de LibreOffice, et tout est modifiable : texte, tableaux,
  styles, formes et dessins (cliquer sur une forme fait apparaître les outils
  de dessin). Par défaut l'affichage est épuré : le document et une seule
  barre d'outils (annuler/rétablir, gras, italique, souligné, taille et
  couleur du texte, alignements et justification, listes, tableaux — insertion,
  lignes, colonnes, fusion —, formes simples, saut de page, zoom) ;
  l'interrupteur « Interface complète » fait apparaître les menus et barres
  d'outils de LibreOffice. Export PDF intégré.
  La barre s'adapte au document : **texte** (styles de paragraphe, police,
  taille, rechercher et remplacer avec Ctrl+F, formules mathématiques, pinceau
  de mise en forme), **formes** (dupliquer avec Ctrl+D, aligner, répartir,
  grille), **classeur** (alignement des cellules, formats de nombre, lignes et
  colonnes, tri, somme), **présentation et dessin** (pages, formes).
  **Dessins** : un clic sur un dessin fait apparaître « Modifier le dessin »,
  qui l'ouvre dans Draw sur une page à sa taille ; « Terminer le dessin » le
  remet à sa place dans le document, « Abandonner » ne change rien. Le dessin
  voyage entre Writer et Draw sans passer par le presse-papiers du navigateur. Prévu pour un ordinateur ; environ 100 Mo sont
  téléchargés à la première ouverture, puis gardés en cache.
  Les menus de l'interface complète sont en français.
- **Accueil** — bouton « Nouveau » (texte, dessin, classeur, présentation, ou
  depuis un modèle rangé dans un dossier Drive **« Modèles Retouche ODF »**),
  historique des derniers documents ouverts, et un navigateur de fichiers
  commun à l'ordinateur et à Google Drive, avec précédent/suivant, recherche
  et retour au dernier dossier visité. Les dossiers de l'ordinateur
  (« Ajouter un dossier… ») ne sont proposés que par Chrome et Edge ; ailleurs,
  on ouvre un fichier à la fois. Un nouveau document s'enregistre dans le
  dossier d'où il a été créé. Bouton « Plein écran » dans l'éditeur.
- **Google Drive** — un navigateur de fichiers (Mon Drive, partagés avec moi,
  drives partagés, favoris, récents), avec recherche dans tout le Drive, tri,
  et mémoire du dernier dossier. Chaque document a un **lien direct**
  (`office.html?drive=…`) à mettre en favori. À l'enregistrement, l'outil
  vérifie que le fichier n'a pas été modifié ailleurs depuis l'ouverture et
  propose alors d'enregistrer une copie. Le menu à côté d'« Enregistrer »
  permet d'enregistrer une copie, d'exporter le PDF dans le dossier du
  document, de rouvrir une **version précédente** (historique de Drive) et de
  copier le lien direct. Si la session Google a expiré, la reconnexion se fait
  dans un nouvel onglet sans perdre le travail.
- **Export d'un dossier en PDF** — dans un dossier (Drive ou ordinateur), le
  bouton « Exporter le dossier en PDF » crée un PDF de chaque document, à côté
  de lui ; LibreOffice n'est chargé qu'une fois pour tout le dossier.
- **Polices** — les polices libres manquantes sont téléchargées
  automatiquement. Pour les autres, créez dans votre Drive un dossier
  **« Polices Retouche ODF »** (n'importe où) et déposez-y vos fichiers
  `.ttf` / `.otf` : ils sont chargés sur tous vos appareils. Une police
  importée depuis l'éditeur y est rangée automatiquement.
- **Copie de secours** — le travail en cours est sauvegardé régulièrement
  dans le navigateur ; si l'onglet est fermé ou plante, l'accueil propose de
  le reprendre.
- **Sur téléphone** — l'éditeur complet ne peut pas y tourner ; « Nouveau »
  ouvre alors l'éditeur léger avec un texte vierge (titre, titres de partie,
  paragraphes). L'éditeur léger sait aussi ajouter et supprimer des
  paragraphes dans un document existant.
- **Correction rapide** (`index.html`) — très léger, pensé pour le téléphone :
  le texte s'affiche paragraphe par paragraphe, on corrige une coquille, et
  seuls les caractères modifiés sont réécrits dans le fichier. La mise en page
  n'est jamais touchée.

Dans les deux cas le document vient de Google Drive ou de l'appareil, et y est
réenregistré (Drive conserve l'ancienne version dans son historique).

## Polices

Un rendu identique à celui de votre ordinateur exige les mêmes polices.
À l'ouverture, l'éditeur complet :

1. relève les polices demandées par le document ;
2. télécharge automatiquement celles qui sont libres (catalogue Google Fonts,
   via [Fontsource](https://fontsource.org)) ;
3. signale celles qui manquent encore. Le bouton **Polices** permet d'importer
   vos fichiers `.ttf` / `.otf` ; ils sont mémorisés dans le navigateur
   (à refaire une fois par appareil).

Arial, Times New Roman, Calibri… sont remplacées par leurs équivalents libres
de mêmes dimensions. La césure française est incluse.

## Mise en ligne

Le site est entièrement statique : publier le dossier tel quel sur un
hébergement HTTPS. L'éditeur complet a besoin d'une page « isolée »
(en-têtes `Cross-Origin-Opener-Policy: same-origin` et
`Cross-Origin-Embedder-Policy: require-corp`) :

- Netlify et Cloudflare Pages lisent le fichier `_headers` fourni ;
- ailleurs (GitHub Pages…), `coi-serviceworker.min.js` obtient le même résultat
  au prix d'un rechargement automatique à la première visite.

Essai local : `node test/serve.mjs`, puis <http://localhost:8000>.

## Connexion à Google Drive (à faire une fois)

Sur le site d'origine (`remy-live.github.io/retouche-odf`), il n'y a rien à régler : l'identifiant Google est intégré, il suffit de cliquer sur « Connecter Google Drive ». Tant que l'application Google est en mode « test », seules les adresses ajoutées comme utilisateurs test dans la console Google peuvent se connecter. La marche à suivre ci-dessous ne concerne qu'une copie du site hébergée à une autre adresse.

1. Sur <https://console.cloud.google.com/>, créer un projet.
2. *API et services → Bibliothèque* : activer **Google Drive API**.
3. *Écran de consentement OAuth* : type **Externe**, et ajouter votre adresse
   Gmail dans **Utilisateurs de test**.
4. *Identifiants → Créer des identifiants → ID client OAuth*, type
   **Application Web**. Renseigner l'adresse du site (par ex.
   `https://exemple.netlify.app`) dans **Origines JavaScript autorisées**, et
   la même adresse terminée par `/` dans **URI de redirection autorisés**.
5. Copier l'identifiant (`….apps.googleusercontent.com`) dans *Réglages Google
   Drive* sur la page d'accueil.

L'identifiant n'est pas un secret. La page demande l'accès complet à Drive
(nécessaire pour ouvrir des fichiers qu'elle n'a pas créés) ; le jeton de
connexion est gardé dans le navigateur et expire au bout d'une heure.

## Installer comme application, « Ouvrir avec »

**Sur l'ordinateur.** Dans Chrome ou Edge, le bouton « Installer l'application » (en bas de la colonne de gauche de
l'accueil, ou l'icône d'installation de la barre d'adresse) ajoute Retouche ODF aux applications : fenêtre à part,
icône dans le menu, et les fichiers `.odt`, `.odg`, `.ods`, `.odp` peuvent s'ouvrir avec elle (clic droit › Ouvrir
avec ; le navigateur demande une confirmation la première fois).

**Dans Google Drive** (clic droit sur un document › Ouvrir avec › Retouche ODF). À faire une fois :

1. Dans la [console Google Cloud](https://console.cloud.google.com/), projet de l'identifiant client :
   *API et services › API Google Drive › Intégration de l'interface utilisateur de Drive*.
2. Y indiquer le nom et les icônes de l'application, puis :
   - **URL d'ouverture** : l'adresse du site (`https://…/retouche-odf/`) ;
   - **Types MIME par défaut** : `application/vnd.oasis.opendocument.text`,
     `application/vnd.oasis.opendocument.graphics`, `application/vnd.oasis.opendocument.spreadsheet`,
     `application/vnd.oasis.opendocument.presentation` ;
   - **Extensions par défaut** : `odt`, `ott`, `odg`, `otg`, `ods`, `odp`, `otp`.
3. Dans *Écran de consentement OAuth › Champs d'application*, ajouter `…/auth/drive.install`.
4. Sur le site : *Réglages avancés › Ajouter à « Ouvrir avec » de Drive*, et accepter la demande de Google.

Drive appelle alors le site avec un paramètre `state` qui désigne le document ; l'accueil l'ouvre directement.

## Tests

Nécessitent Playwright, LibreOffice et poppler (`pdftotext`, `pdftoppm`).

- `node test/run.mjs` — correction rapide : corrige des coquilles dans de vrais
  fichiers LibreOffice, puis vérifie avec LibreOffice que le texte est corrigé
  et que le reste du fichier est identique à l'octet près.
- `node test/drive.mjs` — parcours Google Drive complet sur un faux Drive en
  mémoire (aucun compte requis) : navigateur de fichiers, lien direct, polices
  du dossier Drive, enregistrement, protection contre l'écrasement, copie, PDF,
  copie de secours, session expirée, versions précédentes, export d'un dossier
  en PDF, arrivée par « Ouvrir avec ».
- `node test/draw.mjs` — dessins : ouverture dans Draw, abandon, aller-retour sans
  modification (page identique), modification reportée dans le document.
- `node test/probe.mjs document test/cas/scenario.js` — scénarios de l'éditeur complet :
  `texte.js` (recherche, formule, pinceau) et `formes.js` (tirets, duplication, alignement,
  répartition) sur `test/fixtures/cours.odt`, `tableur.js` sur `notes.ods`, `diapo.js` sur `diapo.odp`.
- `node test/office.mjs [document] [--font police.ttf] [--ref reference.pdf]` —
  éditeur complet : ouverture, export PDF, saisie, enregistrement ; avec
  `--ref`, compare l'export à un PDF de référence page par page.

## Fichiers et composants tiers

- `office.html`, `office.js`, `office_thread.js` — éditeur complet
- `index.html`, `app.js`, `odf.js` — accueil et correction rapide
- `fonts.js`, `store.js`, `drive.js` — polices, stockage local, Google Drive
- `vendor/zetajs` — [zetajs](https://github.com/allotropia/zetajs) (MIT) ;
  LibreOffice WebAssembly est chargé depuis `cdn.zetaoffice.net`
- `vendor/hyphen/hyph_fr.dic` — césure française des dictionnaires LibreOffice
- `vendor/jszip.min.js` — [JSZip](https://stuk.github.io/jszip/) (MIT)
- `coi-serviceworker.min.js` — [coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker) (MIT)
