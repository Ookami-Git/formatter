# Règles de développement & Contexte de l'application (formatter)

Vous êtes un assistant de codage IA expert et vous travaillez sur le projet **Dynamic Form Formatter** (formatter).
Vous devez impérativement lire et suivre ces consignes pour toute modification ou ajout dans cette base de code.

## 📌 Architecture de l'Application

Ce projet est un générateur de formulaire dynamique Single Page Application (SPA) développé en Node.js (Express) pour le backend et en HTML/CSS/JS vanille pour le frontend. Il génère du JSON, YAML ou HCL/tfvars à partir de schémas.

### Structure des dossiers et fichiers clés :
- **Backend / Serveur :**
  - `./server.js` : Point d'entrée de l'application Express. Gère le serveur HTTP, les routes d'API, le clonage/mise à jour dynamique des dépôts Git contenant les schémas, le proxying/cache des URLs externes pour les options dynamiques, et le healthcheck (`/healthz`).
  - `./lib/parser.js` : Parseur principal. Lit les schémas d'entrée (YAML, JSON ou Terraform HCL `.tf`) et les convertit en une structure unifiée de champs pour le formulaire.
  - `./lib/manifest.js` : Lecture / écriture de `.formatter.yml` (version 2 : liste `outputs`), avec migration d'un manifeste de version 1 (`output` au singulier).
  - `./lib/publication.js` : Ce qu'une publication écrit et retire. Assainit les chemins annoncés par le client, calcule les fichiers orphelins à supprimer et tient le relevé des sorties dans `.formatter.yml`.
  - `./lib/audit.js` : Journal local des modifications, une ligne JSON par événement dans `git-repos/audit/AAAA-MM-JJ.jsonl`. Écriture par ajout en fin de fichier, sérialisée dans une chaîne de promesses ; lecture bornée (14 fichiers, fin des fichiers > 4 Mo) ; purge quotidienne au-delà de `AUDIT_RETENTION_DAYS`. Fournit aussi `diffDocuments()`, qui aplatit deux arbres de valeurs en chemins de feuilles pour en tirer les champs modifiés.
- **Frontend / Client :**
  - `./public/index.html` : Structure HTML de l'application (SPA).
  - `./public/style.css` : Styles CSS vanille. Interface moderne, lisible, épurée et responsive (inspirée du design de Chrome/Edge/Discord/Spotify).
  - `./public/app.js` : Logique principale du client (rendu dynamique du formulaire, validation des champs, gestion des onglets multi-documents, requêtes pour `optionsUrl`, gestion des conditions de visibilité).
  - `./public/diff-view.js` + `./public/diff-view.css` : Rendu de l'aperçu de publication. Transforme le patch unifié renvoyé par `/api/git/diff` en vue côte à côte (avant à gauche, après à droite, portions réécrites surlignées dans la ligne), avec bascule vers la vue unifiée.
  - `./public/lib/transform-engine.js` : Moteur d'évaluation récursif pour la couche d'abstraction (`outputs[].template`). Gère les interpolations de variables `${expression}`, les conditions `$if`, et les boucles `$repeat`.
  - `./public/audit-log.js` + `./public/audit-log.css` : Fenêtre du journal, ouverte par le bouton « logs » du pied de page. Tout y est rendu par les API du DOM et jamais par `innerHTML` : le journal porte des noms de champs et des valeurs saisies par d'autres utilisateurs.
  - `./public/lib/output-resolver.js` : Les fichiers qu'un schéma produit (`outputs`). Normalise les sorties déclarées (identifiant, format déduit de l'extension) et les résout sur les valeurs saisies : condition `when`, chemin interpolé, gabarit, sort des valeurs vides. Chargé aussi bien par le navigateur que par le serveur.
- **Déploiement et CI/CD :**
  - `./Dockerfile` : Configuration de l'image Docker multi-stage basée sur Node.js 22-alpine (étape `deps` qui installe les dépendances avec pnpm, puis étape `runner` sans gestionnaire de paquets).
  - `./pnpm-workspace.yaml` : Réglages de durcissement de la chaîne d'approvisionnement (quarantaine `minimumReleaseAge`, `allowBuilds` vide). Depuis pnpm 11, ces réglages ne sont **pas** lus depuis `.npmrc`.
  - `./helm/` : Chart Helm pour déploiement Kubernetes.
  - `./k8s/deployment.yaml` : Manifestes Kubernetes bruts.
  - `./.github/workflows/docker-publish.yml` : Workflow CI/CD de build et push sur GitHub Container Registry (GHCR).

## 🛠️ Consignes de Développement & Règles strictes

1. **Gestion des dépendances frontend & Autonomie (Air-gapped) :**
   - L'application est écrite en HTML/JS vanille et ne possède pas d'étape de compilation/build (Vite/Webpack/Babel). Il est interdit d'introduire des frameworks ou outils nécessitant un build sans accord.
   - Si une fonctionnalité nécessite l'ajout d'une bibliothèque tierce, **les fichiers sources (.js, .css) doivent être téléchargés localement et placés dans `./public/lib/`**.
   - Il est **strictement interdit de charger des scripts ou styles depuis des serveurs externes (CDN, unpkg, etc.)** au moment de l'exécution (contrainte d'environnement isolé/offline).
2. **Sécurité Git & Credentials :**
   - L'application ne doit JAMAIS persister ou stocker de tokens, mots de passe ou URLs de dépôts privés sur le serveur ou dans les configurations locales. Tout doit être saisi en live par l'utilisateur et transiter de manière éphémère dans les requêtes API.
3. **Documentation & Synchronisation :**
   - Le `./README.md` est une **documentation utilisateur**, pas un journal de développement. Il ne décrit que ce que l'application fait et comment s'en servir : fonctionnalités, écrans et actions de l'interface, écriture d'un schéma, variables d'environnement, déploiement (Docker / Helm / K8s), API REST. Restez sur les grandes lignes.
   - **N'y écrivez jamais** : détails d'implémentation (noms de fonctions, de fichiers source, de modules internes), justifications techniques d'un choix, récits de bugs corrigés (« auparavant, X provoquait Y »), notes de rétrocompatibilité interne, routes d'API internes, structure du projet, durcissement de la chaîne de dépendances, comportements de second ordre (« si vous cochez X alors Y se recalcule »). Tout cela vit dans ce fichier `AGENTS.md`, dans le code ou dans le message de commit.
   - **À mettre à jour** quand un changement est visible pour l'utilisateur ou celui qui déploie : nouvelle fonctionnalité ou action d'interface, nouvelle variable d'environnement ou valeur Helm, nouvelle propriété de schéma ou annotation, changement de comportement d'une API publique. Un correctif interne sans effet visible ne se documente pas dans le README.
   - Écrivez court : une phrase par idée, un tableau plutôt qu'une suite de paragraphes, un exemple minimal plutôt qu'un exemple exhaustif. Si une section dépasse ce qu'un utilisateur a besoin de savoir pour agir, elle est trop longue.
4. **Gestion des dépendances (pnpm uniquement) :**
   - Le projet est verrouillé sur **pnpm** (`corepack enable pnpm` puis `pnpm install`). `npm install` et `yarn install` sont bloqués par un script `preinstall` : ils régénéreraient un lockfile qui contourne le durcissement. Ne jamais commiter de `package-lock.json` ni de `yarn.lock`.
   - Le script `preinstall` de `package.json` est exécuté par `/bin/sh` : son message d'erreur ne doit contenir **ni backtick ni `$(...)`**. Entre guillemets doubles, `sh` les interprète comme des substitutions de commande — une mention de `pnpm install` dans le texte d'aide se relançait réellement à chaque `preinstall`, provoquant une cascade infinie qui faisait tomber le build Docker. Écrire les commandes en clair, sans quoting.
   - Si une installation échoue sur `strictDepBuilds` (dépendance réclamant un script `preinstall`/`postinstall`), c'est un **signal d'alarme de compromission** : lire le script avant tout, ne jamais l'ajouter à `allowBuilds` pour débloquer la CI.
   - Toute nouvelle dépendance doit être justifiée : `pnpm audit --prod` doit rester vert.
5. **Qualité et Rétrocompatibilité :**
   - **Source des valeurs saisies :** n'appelez jamais `extractFormData()` pour produire quelque chose qui sort de l'application (contenu généré, diff, publication Git, brouillon partagé). Cette fonction lit le DOM du formulaire, qui n'est reconstruit qu'au retour depuis le mode graphique : en mode graphique, elle renvoie l'état d'avant les modifications. Passez par `activeFormData()` (ou `buildOutputs()`, qui s'appuie dessus), qui interroge `graphEngine` quand c'est lui qui tient les valeurs.
   - **Un seul endroit pour générer :** tout ce qui sort de l'application passe par `buildOutputs()` (`app.js`). Il résout les sorties déclarées par le schéma — tous les documents, condition `when`, chemin interpolé, gabarit, format — et rend la liste des fichiers avec leur texte. N'écrivez jamais un second chemin de génération (transformation + sérialisation à la main) : l'aperçu, la copie et la publication doivent montrer et écrire exactement la même chose.
   - **Un document distant se réconcilie, il ne se reconstruit pas :** l'application d'un document venu du salon passe par `reloadFromData()` (`graph-engine.js`), qui apparie chaque élément décrit à la carte qui le porte déjà — clé libre par son nom, puis par contenu, puis par rang — et ne refait que ce qui diffère. N'appelez jamais `fromFormData()` sur ce chemin : il détruit toutes les cartes pour les réimporter sur une grille calculée, et la position des cartes n'existe que dans le DOM. Le moindre ajout par n'importe qui remettait ainsi en place le plan de travail de tout le monde. Même règle pour un champ complexe édité dans le tiroir (`syncComplexChildrenFromDrawer`). Ce qui arrive est posé comme l'aurait fait un ajout local, mais ne prend ni le focus, ni le cadrage, ni la navigation.
   - **Le flux temps réel se rouvre tout seul** (veille du poste, coupure réseau, redémarrage du serveur) : l'`EventSource` reconnecte en silence et le salon resert alors son brouillon dans le `hello`. Ne réappliquez pas un brouillon que l'écran porte déjà — sans cette comparaison, chaque reconnexion annonçait une restauration qui n'en était pas une.
   - **Toute modification se journalise, et toujours sous un projet :** une route qui écrit quelque chose — valeur, manifeste, branche, copie de travail — appelle `audit.record()`. Jamais avec `await` : une écriture de journal ne doit ni retarder une réponse ni faire échouer l'action qu'elle relate. Les valeurs de champs sont enregistrées depuis `lib/realtime.js`, seul endroit qui connaisse l'état d'avant ; le reste depuis `lib/routes/git-routes.js`. **N'y écrivez aucun événement hors projet** : ouvrir et fermer une session sur la forge n'est pas une modification, et le journal ne les enregistre pas — ce qui compte est l'arrivée sur un projet (`project.open`, dédupliquée, un rechargement de page n'étant pas une arrivée). Rien de ce qui entre dans le journal ne contourne `redactSecrets()`, `detail` compris : un message de commit est du texte libre.
   - **Recharger un schéma ne remet pas le formulaire à ses valeurs par défaut :** l'action sert à suivre une structure qui a changé, pas à effacer la saisie. Tout rechargement de schéma passe donc par `reloadSchemaKeepingValues()` (`app.js`), qui relève les valeurs affichées avant `loadConfig()` et les reverse après — n'appelez `loadConfig()` directement que là où il n'y a rien à conserver (premier chargement, ouverture d'un projet, nouvelle tentative après erreur). Ce sont les valeurs de l'écran qui sont reprises, jamais celles enregistrées dans le dépôt : rien n'y est écrit avant la première publication. Le brouillon du salon, lui, est bien jeté (`notifySchemaReload`), et l'auteur du rechargement le republie aussitôt depuis son formulaire reconstruit.
   - **Les chemins de fichiers viennent du schéma**, et peuvent dépendre des valeurs saisies. Le serveur ne les devine pas : il assainit ce que le client annonce (`lib/publication.js`) et tient dans `.formatter.yml` le relevé de ce qui a été écrit, pour retirer les orphelins à la publication suivante.
   - Préservez le support des formats existants (JSON, YAML, Terraform HCL).
   - Veillez à ce que le moteur de transformation (`transform-engine.js`) conserve les types de données natifs (nombres, booléens) lors de l'évaluation des expressions.

## 🤖 Consignes pour l'IA (Prompting optimisé)

- **Analyse préalable :** Avant d'émettre du code, lisez les fichiers impactés en entier.
- **Réponses concises :** Pas de blabla inutile, concentrez-vous sur le code robuste.
- **Langue :** Répondez toujours en français.