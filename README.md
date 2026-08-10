# ⚡ Dynamic Form Formatter

Générateur de formulaire dynamique qui produit du **JSON**, **YAML** ou **HCL/tfvars** en temps réel à partir de schémas YAML, JSON ou Terraform (`.tf`).

![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)
![Kubernetes](https://img.shields.io/badge/Kubernetes-ready-326CE5?logo=kubernetes&logoColor=white)
![Helm](https://img.shields.io/badge/Helm-chart-0F1689?logo=helm&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-11-F69220?logo=pnpm&logoColor=white)

---

## 📋 Fonctionnalités

- 🔄 **Live Preview** — Le résultat s'actualise en temps réel pendant la saisie
- 🧩 **Éditeur graphique** — Composer les objets et collections sur un canvas drag & drop
- 📑 **Multi-documents YAML** — Séparateurs `---` convertis en onglets avec nommage via `# formatter_name:`
- 🧩 **Objets dynamiques** — Les objets YAML peuvent avoir des clés libres comme `vm1`, `vm2` ou `node-a`
- 🔀 **Formats de sortie** — JSON, YAML, HCL/tfvars en un clic
- 📥 **Import** — Coller une configuration existante pour la modifier via le formulaire
- 🔐 **Source Git privée** — Charger le schéma depuis un dépôt Git privé (GitHub/GitLab) via token
- 🗃️ **Gestion de projets Git** — Parcourir les groupes/projets GitLab, ouvrir un projet et publier sur une branche de travail dédiée ([détails](#️-gestion-de-projets-git))
- 🏠 **Écran d'accueil** — Point de départ de l'application : reprise des projets récents, arborescence de la forge, ou départ sans projet déclaré ([détails](#écran-daccueil--choisir-un-point-de-départ))
- 🔗 **Liens partageables** — Une vraie adresse par écran (`/edit/graph/git/<forge>/<projet>/-/<branche>`), qui suit votre position et la rejoue chez le destinataire ([détails](#-adresses-et-liens-directs))
- 👥 **Collaboration temps réel** — Bulles de présence, verrouillage des champs et brouillon partagé (les ajouts, suppressions et renommages arrivent chez les autres participants) quand plusieurs personnes éditent le même projet
- 🏗️ **Terraform natif** — Parse directement les fichiers `variables.tf` avec validation, types complexes, etc.
- ✅ **Healthcheck** — Endpoint `/healthz` pour Kubernetes liveness/readiness probes
- 📋 **Copier en 1 clic** — Bouton de copie dans le presse-papier
- 📦 **Chaîne de dépendances durcie** — pnpm avec lockfile figé, quarantaine des versions fraîchement publiées et blocage des scripts d'installation ([détails](#-gestion-des-dépendances-pnpm))

---

## 🚀 Démarrage rapide

### Docker

```bash
# Image depuis GitHub Container Registry (schéma exemple intégré)
docker run -d -p 3000:3000 ghcr.io/ookami-git/formatter:latest
```

Avec un schéma local monté :

```bash
docker run -d -p 3000:3000 \
  -v $(pwd)/mon-schema.yaml:/app/config/schema.yaml \
  ghcr.io/ookami-git/formatter:latest
```

Avec une source Git (repo privé) :

```bash
docker run -d -p 3000:3000 \
  -e CONFIG_SOURCE=git \
  -e GIT_REPO_URL=https://github.com/mon-org/mon-repo.git \
  -e GIT_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxx \
  -e GIT_BRANCH=main \
  -e GIT_CONFIG_PATH=infra/variables.tf \
  ghcr.io/ookami-git/formatter:latest
```

Avec une source URL :

```bash
docker run -d -p 3000:3000 \
  -e CONFIG_SOURCE=url \
  -e URL_ADDRESS=https://raw.githubusercontent.com/mon-org/mon-repo/main/schema.yaml \
  ghcr.io/ookami-git/formatter:latest
```

### Node.js (développement)

Prérequis : **Node.js ≥ 22.13**. Le projet utilise **pnpm** comme gestionnaire de paquets
(voir [Gestion des dépendances](#-gestion-des-dépendances-pnpm)) ; il s'installe sans rien
télécharger à la main, via Corepack qui est livré avec Node :

```bash
corepack enable pnpm      # une seule fois par machine
pnpm install
cp .env.example .env      # facultatif : configuration locale hors Docker
ppnpm start
# → http://localhost:3000
```

`npm install` et `yarn install` sont volontairement bloqués par un script `preinstall` : ils
régénéreraient un lockfile qui contourne les protections décrites plus bas.

Sans `.env`, l'application démarre avec ses valeurs par défaut (schéma d'exemple, port 3000).
Le fichier évite d'avoir à exporter les variables à la main à chaque lancement — voir
[Fichier `.env`](#-fichier-env-développement-local).

---

## 📦 Gestion des dépendances (pnpm)

Le projet est verrouillé sur **pnpm 11**, épinglé avec son empreinte SHA-512 dans le champ
`packageManager` de `package.json` et activé par Corepack. Ce choix est motivé par la sécurité de
la chaîne d'approvisionnement npm : les attaques par compromission de compte mainteneur (worm
Shai-Hulud parti de `keyv` le 4 août 2026, ~868 paquets touchés) publient des versions piégées qui
exécutent un script `preinstall` pour exfiltrer jetons GitHub/npm, clés cloud et secrets de CI.

### Fichiers concernés

| Fichier | Rôle |
| --- | --- |
| `pnpm-lock.yaml` | Verrouille les versions exactes de tout l'arbre de dépendances. **Doit être commité.** |
| `pnpm-workspace.yaml` | Porte les réglages de durcissement. Depuis pnpm 11, seuls `registry` et l'authentification sont encore lus depuis `.npmrc` : tout le reste vit ici. |
| `package.json` → `packageManager` | Version exacte de pnpm + hash vérifié par Corepack. |

### Protections en place

Déclarées dans `pnpm-workspace.yaml` :

| Réglage | Valeur | Effet |
| --- | --- | --- |
| `minimumReleaseAge` | `4320` (minutes, soit 3 jours) | Quarantaine : une version publiée depuis moins de 3 jours n'est jamais installée. Ces compromissions sont détectées et dépubliées en quelques heures — la fenêtre d'exposition est fermée avant qu'elle ne s'ouvre. |
| `minimumReleaseAgeStrict` | `true` | Échec franc si aucune version ne satisfait le délai, plutôt qu'un repli silencieux sur une version plus ancienne. |
| `minimumReleaseAgeIgnoreMissingTime` | `false` | Refuse les paquets sans horodatage de publication (âge invérifiable). |
| `allowBuilds` | `{}` (vide) | **Aucune** dépendance n'est autorisée à exécuter un script `preinstall` / `install` / `postinstall`. C'est le vecteur d'exécution utilisé par ces attaques. Le projet n'a aucun module natif : rien n'a besoin d'être compilé. |
| `strictDepBuilds` | `true` | L'installation **échoue** si une dépendance introduit un script de build non approuvé, au lieu d'un simple avertissement. |

⚠️ Si une installation échoue sur `strictDepBuilds`, c'est un **signal d'alarme**. Lire le script
incriminé avant toute chose ; ne jamais ajouter le paquet à `allowBuilds` par réflexe pour
« débloquer » la CI.

### Mettre à jour une dépendance

```bash
pnpm update --latest          # met à jour package.json + pnpm-lock.yaml
pnpm audit --prod             # ou : pnpm run audit
pnpm test
```

La quarantaine de 3 jours retarde aussi les **correctifs** de sécurité. Pour appliquer une CVE
critique sans attendre, cibler le paquet concerné plutôt que baisser le seuil global — ajouter
temporairement dans `pnpm-workspace.yaml` :

```yaml
minimumReleaseAgeExclude:
  - js-yaml
```

### Build Docker

L'image ne résout plus les dépendances à la volée : une étape `deps` exécute
`pnpm install --frozen-lockfile --prod`, qui échoue si `package.json` et `pnpm-lock.yaml`
divergent. L'image finale ne contient **ni pnpm ni npm** — aucune installation de paquet n'y est
possible à l'exécution.

---

## 🖥️ Interface d’édition

### Écran d’accueil : choisir un point de départ

L’application s’ouvre sur **l’accueil**, à l’adresse `/`. Aucun schéma n’est chargé avant qu’un
point de départ ne soit choisi. Trois départs sont proposés, du plus courant au plus manuel :

1. **Reprendre** — les projets Git déjà ouverts depuis ce navigateur, avec leur branche source. Un
   clic rouvre le projet sans repasser par le choix de la branche. Chaque carte porte le **nom nu
   du projet** en tête — pas le nom qualifié `Groupe / Sous-groupe / Projet` renvoyé par la forge,
   qui saturait la ligne — et, en dessous en plus petit, son **chemin complet** suivi de la branche
   en pastille. Le chemin n'est jamais abrégé : c'est lui qui distingue deux projets homonymes, il
   passe donc à la ligne sur les séparateurs `/` plutôt que d'être tronqué.
2. **Ouvrir un projet** — l’arborescence des groupes et projets de la forge déclarée, et une
   recherche récursive. C’est le parcours principal, décrit dans
   [Gestion de projets Git](#-gestion-de-projets-git).
3. **Sans projet déclaré** — deux départs de secours :
   - **Page blanche** : choisir un schéma et remplir le formulaire, sans rien lire ni écrire dans
     Git ; le résultat est récupéré par copie.
   - **Dépôt Git non déclaré** : choisir un schéma, puis saisir les coordonnées du dépôt (URL,
     jeton, branche source, fichier cible) **avant** d’entrer dans l’éditeur. C’est la lecture
     réussie du fichier qui ouvre l’éditeur, déjà rempli ; une URL ou un jeton refusés laissent sur
     l’accueil, avec la cause affichée, là où la saisie peut être corrigée. Voir
     [synchronisation Git](#import-et-synchronisation-git) pour la suite (écriture et push).

La liste des schémas proposés vient de `GET /api/configs`, qui n’en charge aucun : l’accueil ne
déclenche ni clonage de dépôt de schémas, ni appel distant.

La **flèche de retour**, tout à gauche de l’en-tête, y ramène à tout moment — et referme le projet
ouvert du même geste. Se déconnecter de la forge y ramène également. Une confirmation est demandée
avant de quitter dès qu’un projet est ouvert ou que des modifications n’ont pas été publiées.

The list of proposed schemas comes from `GET /api/configs`, which does not load any: the home screen does not trigger schema repository cloning or remote calls.

The **back arrow**, at the far left of the header, returns there at any time — and closes the open project with the same gesture. Signing out of the forge also returns there. A confirmation is requested before leaving as soon as a project is open or changes have not been published.

> The resume list is stored in the browser (`localStorage`, key
> `formatter.recentProjects`) and contains only what a shared link already carries: forge identifier, project path, branch, and label. No token, password, or repository URL.

### Les deux modes d’édition

L’application propose deux vues qui manipulent exactement les mêmes données. Vous pouvez passer de l’une à l’autre à tout moment avec les boutons **Formulaire** et **Graphique** dans l’en-tête, sans conversion ni perte des valeurs déjà saisies.

### Mode graphique

Le mode **Graphique** est la vue par défaut. Il est particulièrement adapté aux schémas ayant des objets imbriqués, des listes d’objets ou des objets à clés libres.

1. Faites glisser un bloc de la palette vers le canvas — ou double-cliquez dessus — pour ajouter une instance.
2. Cliquez sur un nœud pour l’éditer dans le panneau latéral ; les champs simples y sont renseignés comme dans le formulaire classique (les champs booléens du mode graphique disposent d'un contrôle segmenté ergonomique [ ✕ Désactivé | ✓ Activé ] clair et réactif).
3. Pour les tableaux et objets dynamiques, dupliquez, renommez ou supprimez les instances. Un champ `array` proposant des choix est rendu en **cases à cocher directement sur la carte**. La valeur du champ est relue dans son intégralité à chaque clic, à partir des cases affichées : elle n'est jamais reconstituée en ajoutant ou retirant une option à la valeur mémorisée par le nœud.

Les éléments des tableaux simples (`array`) édités directement sur les cartes du mode graphique conservent leurs écouteurs d'événements par délégation sur l'élément racine du nœud (`node.el`). Lors du rafraîchissement d'un nœud après l'ajout ou la suppression d'un élément, les écouteurs délégués ne sont pas réenregistrés en double, ce qui évite toute duplication exponentielle des items lors des clics sur le bouton de création d'élément.

Les liens entre nœuds représentent leur hiérarchie. Les breadcrumbs permettent d’entrer dans un objet puis de remonter à la racine. Les contraintes du schéma (`required`, bornes de collections, validations) sont signalées directement sur les nœuds et dans le résumé de validation.

Le panneau **Aperçu du fichier** à droite est mis à jour en direct. Il peut être réduit, basculé entre
YAML, JSON et HCL/tfvars, copié dans le presse-papier, et porte la case **Valeurs vides**.

> **Le graphe fait autorité tant qu'il est à l'écran.** Le formulaire n'est reconstruit qu'au retour en
> mode **Formulaire** : pendant que vous travaillez dans le graphe, son DOM porte encore l'état
> d'avant. Tout ce qui a besoin des valeurs saisies — aperçu, diff de publication, contenu poussé,
> brouillon partagé — passe donc par `activeFormData()` / `generateOutputText()`, qui lisent le moteur
> graphique dans ce mode. Lire `extractFormData()` directement y renverrait un état périmé : c'est ce
> qui faisait qu'une publication depuis le mode graphique montrait un diff sans les dernières
> modifications — et aurait écrit ce même contenu périmé dans le dépôt.

Le bouton **Agrandir l'aperçu en plein écran**, à gauche de **Réduire le panneau**, bascule l'aperçu
en **mode grand** : le panneau recouvre alors toute la vue graphique, dans une police plus grande et
sur une colonne de texte centrée (1100 px au plus), pour relire un fichier généré long sans la
largeur contrainte de 320 px. Le même bouton — dont l'icône devient une flèche de réduction — ou la
touche <kbd>Échap</kbd> ramènent le panneau à sa colonne. Le mode grand désactive le mode réduit
(les deux décrivent la même largeur), et le panneau agrandi est positionné en absolu au-dessus du
canvas : la colonne de la grille reste réservée, donc revenir en mode normal ne recalcule aucune
mise en page. Le tiroir de configuration et les fenêtres modales passent toujours au-dessus de
l'aperçu agrandi, et <kbd>Échap</kbd> les ferme en priorité.

Le sélecteur de format de ce panneau est compacté par sa police et ses marges, pas par un `scale`
CSS : une mise à l'échelle ne réduit pas la boîte de mise en page, l'en-tête débordait donc de la
colonne de 320 px et le bouton **Réduire le panneau** se retrouvait plaqué contre le bord de la
fenêtre. Le titre du panneau est tronqué par une ellipse si la place manque, de façon à ce que le
bouton conserve toujours sa marge droite.

Quand un projet Git est ouvert à plusieurs, les champs des cartes et du tiroir participent au
[verrouillage temps réel](#collaboration-temps-réel) au même titre que ceux du mode formulaire. Les
**bascules booléennes** des cartes échappent au verrou, comme les cases à cocher, et diffusent leur
valeur au clic (cf. [Bascules booléennes](#bascules-booléennes-du-mode-graphique)).

### Mode formulaire

Le mode **Formulaire** affiche les mêmes champs dans une vue plus linéaire. Il reste préférable pour
une saisie dense ou pour relire rapidement les valeurs. Son panneau **Aperçu du fichier** offre les
mêmes commandes que celui du mode graphique — format, **Valeurs vides**, **Copier** — et le même
état.

### Import et synchronisation Git

Ces outils s’adressent aux dépôts qu’aucun administrateur n’a déclarés. Il n’y a plus de panneau
« Sync » fourre-tout : chaque moment a son propre bouton, et la fenêtre n’affiche que ce sur quoi il
porte.

1. **Lire — carte « Dépôt Git non déclaré » de l’accueil.** Elle précède l’éditeur : seules les
   coordonnées du dépôt sont demandées (URL, jeton, branche source, fichier cible), et le bouton
   **Lire le fichier et ouvrir l’éditeur** enchaîne sur le formulaire rempli. Ni import ni écriture
   ici — il n’y a encore aucun formulaire sur quoi agir. Si le fichier cible n’existe pas encore dans
   le dépôt, l’éditeur s’ouvre tout de même sur un formulaire vierge et le signale dans la bannière
   d’avertissements : le fichier sera créé à la première écriture.
2. **Écrire — bouton « Écrire dans le dépôt… » de l’en-tête.** Il n’apparaît **qu’après avoir lu un
   dépôt non déclaré**, avec le schéma de cette lecture, et jamais quand un projet Git déclaré est
   ouvert — c’est alors « Publier… » qui occupe la même place. Les coordonnées saisies en amont sont
   toujours là : le résultat part soit vers la branche lue, soit vers `feature/form-update` — dans ce
   dernier cas l’application fournit le lien vers la Pull/Merge Request à créer ou consulter. La
   fenêtre permet aussi de **relire** le fichier du dépôt.
3. **Importer — entrée « Importer une configuration… » du menu « … ».** Collez un document JSON, YAML
   ou HCL/tfvars : les valeurs reconnues sont appliquées au schéma courant et apparaissent
   immédiatement dans les deux modes d’édition. Disponible quel que soit le point de départ, projet
   Git déclaré compris.

Le jeton d’accès saisi pour la synchronisation est utilisé pour l’opération demandée ; utilisez un PAT
ayant uniquement les droits nécessaires sur le dépôt cible. Il vit dans son champ le temps de la
session d’onglet : recharger la page le perd, et le passage par l’accueil est alors à refaire.

### Repères de l’interface

L’en-tête tient trois zones, de gauche à droite :

1. **Ce qui est édité** — la flèche de retour, puis le nom de l’objet du travail : le projet Git
   ouvert (avec son lien vers la forge), ou à défaut le titre du schéma, et sa ligne de contexte.
   Hors projet, les sélecteurs **Schéma** et **Branche** complètent la zone ; un projet ouvert les
   masque, puisque c’est `.formatter.yml` qui impose le schéma.
2. **La vue** — **Formulaire** ou **Graphique**.
3. **Les actions** — l’action du moment, puis le menu **« … »**.

| Élément | Rôle |
|---|---|
| Flèche de retour | Revient à l’accueil et referme le projet ouvert. |
| Ligne de contexte | Projet ouvert : `branche source → branche de travail` (suivie de « (à créer) » tant qu'elle n'existe pas sur la forge, « (à remplacer) » après un changement de branche source, « (paramètres à publier) » après un changement de paramètres), fichier généré et schéma. Hors projet : le fichier de schéma et sa provenance (Git ou local). |
| Bulles de présence | Utilisateurs actuellement sur le même projet. |
| **Publier…** | Projet Git ouvert : ouvre l’aperçu des modifications, où le diff exact est relu avant de commiter et pousser. |
| **Écrire dans le dépôt…** | Prend la même place quand un dépôt non déclaré a été lu : écrit le fichier généré dans ce dépôt. Jamais visible en même temps que **Publier…**. |
| Menu **« … »** | **Importer une configuration…**, **Recharger le schéma**, puis, projet ouvert, **Paramètres du projet…**, **Changer la branche source…** et **Supprimer la copie locale…**. |
| **Paramètres du projet…** | Modifie le `.formatter.yml` du projet ouvert : schéma de référence et branche du schéma. Le fichier généré et son format ne s’y règlent que si le schéma ne déclare pas ses sorties (`outputs`) ; sinon ils y sont affichés en lecture seule. |
| **Changer la branche source…** | Reconstruit la copie de travail sur une autre branche de la forge. |
| **Supprimer la copie locale…** | Efface la copie de travail que le serveur conserve pour ce projet. Rien n'est touché sur la forge ; la prochaine ouverture reclone. |
| **Recharger le schéma** | Recharge la structure du schéma depuis le serveur et réinitialise les valeurs en cours. Avec un projet Git ouvert, le formulaire des autres participants est reconstruit lui aussi (cf. [Recharger le schéma](#recharger-le-schéma)). |
| Zone de messages | Sous l’en-tête : état du projet et avertissements de syntaxe. |
| Footer | Une ligne : état de la dernière opération, source du schéma, version de l’image exécutée. |

---

## ⚙️ Variables d'environnement

| Variable | Description | Valeur par défaut | Requis |
|---|---|---|---|
| `PORT` | Port d'écoute du serveur HTTP | `3000` | Non |
| `CONFIG_SOURCE` | Source de la configuration : `local`, `git` ou `url` | `local` | Non |
| `CONFIG_PATH` | Chemin du fichier de configuration (mode `local`) | `/app/examples/schema.yaml` | Non |
| `GIT_REPO_URL` | URL du dépôt Git à cloner (sans token) | — | Oui si `git` |
| `GIT_TOKEN` | Token d'authentification Git (PAT GitHub/GitLab). Injecté automatiquement dans l'URL | — | Non (repos privés) |
| `GIT_BRANCH` | Branche Git à utiliser | `main` | Non |
| `GIT_CONFIG_PATH` | Chemin du fichier de config dans le dépôt Git | `variables.tf` | Non |
| `URL_ADDRESS` | URL HTTP/HTTPS du fichier de schéma (mode `url`) | — | Oui si `url` |
| `URL_IGNORE_SSL` | Ignorer la vérification SSL (`true`/`false`) | `false` | Non |
| `HTTP_PROXY` | URL du proxy HTTP à utiliser pour le clonage Git et les requêtes sortantes | — | Non |
| `HTTPS_PROXY` | URL du proxy HTTPS à utiliser pour le clonage Git et les requêtes sortantes | — | Non |
| `CONFIGS_JSON` | Liste des configurations au format JSON (mode multi-config) | — | Non |
| `CONFIGS_FILE` | Chemin vers un fichier JSON/YAML listant les configurations | — | Non |
| `CONFIGS_DIR` | Chemin vers un dossier à scanner pour enregistrer automatiquement tous les schémas présents | — | Non |
| `JSON_BODY_LIMIT` | Taille maximale du corps JSON accepté par l'API | `5mb` | Non |
| `ENV_FILE` | Chemin d'un fichier de configuration à charger au démarrage (développement local) | `.env.local` puis `.env` | Non |

### 📄 Fichier `.env` (développement local)

En Docker et en Kubernetes, la configuration arrive par de vraies variables d'environnement. Pour
une exécution locale (`pnpm start`), toutes les variables de cette page peuvent être placées dans un
fichier `.env` à la racine du projet, chargé automatiquement au démarrage.

```bash
cp .env.example .env
# éditer .env puis :
pnpm start
```

Règles de chargement :

- **L'environnement réel gagne toujours.** Une variable déjà définie n'est jamais écrasée par le
  fichier : `PORT=4000 pnpm start` garde la main, et un `-e` Docker aussi. Le serveur journalise les
  clés chargées et celles qui ont été ignorées (jamais les valeurs).
- **Ordre de recherche :** `ENV_FILE` s'il est défini, sinon `.env.local`, sinon `.env`. Le premier
  fichier trouvé est le seul lu. Aucun fichier trouvé = démarrage normal, sans message.
- **Format :** `CLE=valeur`, un couple par ligne. Le préfixe `export` est accepté. Une ligne
  commençant par `#`, ou un `#` précédé d'un espace, ouvre un commentaire.
- **Guillemets :** doubles (`"…"`) pour interpréter `\n`, `\t` et les caractères échappés, simples
  (`'…'`) pour une valeur strictement littérale. Une valeur entre guillemets peut s'étendre sur
  plusieurs lignes, ce qui permet d'écrire un `GIT_PROVIDERS_JSON` indenté et lisible :

  ```bash
  SESSION_SECRET='0123456789abcdef0123456789abcdef'
  GIT_PROVIDERS_JSON='[
    {
      "id": "gitlab-interne",
      "type": "gitlab",
      "baseUrl": "https://gitlab.example.com",
      "roots": [{ "type": "group", "id": "1234" }]
    }
  ]'
  ```

> ⚠️ Ce fichier contient des jetons et `SESSION_SECRET` : il est git-ignoré (`.gitignore`) et exclu
> de l'image (`.dockerignore`). Seul le modèle `.env.example`, sans secret, est versionné. Le
> fichier reste réservé au poste de développement : en déploiement, utilisez un Secret Kubernetes.
> Aucune dépendance n'est ajoutée pour cela — le chargeur est `lib/env-file.js`.

#### Rejouer un `values.yaml` Helm en local

Pour reproduire un déploiement existant, plutôt que d'écrire un `CONFIGS_JSON` d'une seule ligne, il
est plus lisible de déporter les listes dans deux fichiers YAML, eux aussi git-ignorés
(`configs.local.*`, `providers.local.*`) :

```bash
# .env
PORT=3000
CONFIGS_FILE=./configs.local.yaml          # ← app.configs
GIT_PROVIDERS_FILE=./providers.local.yaml  # ← app.gitProviders.providers
SESSION_SECRET=<32 caractères aléatoires>
COOKIE_SECURE=false                        # en local on est en http://
GIT_TOKEN_MON_DEPOT=<PAT read_repository>  # ← remplace existingTokenSecret
```

Attention au changement de format : `configs.local.yaml` attend la forme **à plat** de
l'application, pas celle du chart. `source: git` + `git.repoUrl` devient `sourceType: git` +
`gitRepoUrl` :

```yaml
configs:
  - id: mon-schema
    name: "Mon schéma"
    sourceType: git
    gitRepoUrl: "https://gitlab.example.com/groupe/projet.git"
    gitBranch: "main"
    gitConfigPath: "variables.tf"
    gitToken: "$GIT_TOKEN_MON_DEPOT"   # nom d'une variable, jamais le jeton
```

`providers.local.yaml`, lui, reprend **telle quelle** la liste `app.gitProviders.providers` du
`values.yaml`.

| Côté Helm | Côté local |
|---|---|
| `app.port` | `PORT` |
| `app.configs` | `CONFIGS_FILE` → `configs.local.yaml` |
| `app.gitProviders.providers` | `GIT_PROVIDERS_FILE` → `providers.local.yaml` |
| `git.existingTokenSecret: mon-secret` | `gitToken: "$GIT_TOKEN_X"` + `GIT_TOKEN_X=…` dans `.env` |
| Secret `SESSION_SECRET` généré par le chart | `SESSION_SECRET` dans `.env` |

> Le préfixe `$` dans `gitToken` est une **indirection** : l'application lit la variable
> d'environnement de ce nom au chargement du schéma. C'est le même mécanisme que celui produit par
> le chart, ce qui évite d'écrire un jeton dans un fichier de configuration.

### 🗃️ Gestion de projets Git (couche projets)

| Variable | Description | Valeur par défaut | Requis |
|---|---|---|---|
| `GIT_PROVIDERS_JSON` | Déclaration JSON des forges Git et de leurs racines (groupes / projets) | — | Oui pour activer la couche projets |
| `GIT_PROVIDERS_FILE` | Chemin d'un fichier JSON/YAML équivalent (typiquement une ConfigMap) | — | Non |
| `SESSION_SECRET` | Clé de chiffrement des sessions Git (AES‑256‑GCM). Sans elle, une clé éphémère est générée au démarrage | — | Fortement recommandé |
| `SESSION_TTL_HOURS` | Durée de vie d'une session Git | `8` | Non |
| `COOKIE_SECURE` | Attribut `Secure` du cookie : `auto`, `true` ou `false` | `auto` | Non |
| `FORMATTER_WORK_BRANCH` | Branche de travail sur laquelle atterrissent toutes les éditions | `formatter` | Non |
| `FORMATTER_MANIFEST_PATH` | Nom du fichier de configuration projet | `.formatter.yml` | Non |
| `FORMATTER_LOCK_TTL_MS` | Expiration d'un verrou de champ abandonné | `120000` | Non |
| `FORMATTER_DRAFT_TTL_MS` | Conservation d'un brouillon partagé après le départ du dernier participant | `1800000` | Non |
| `GIT_TIMEOUT_MS` | Délai maximal d'une commande Git | `120000` | Non |
| `HTTP_CLIENT_TIMEOUT_MS` | Délai maximal des appels à l'API de la forge | `30000` | Non |

> La couche projets reste **masquée dans l'interface** tant que `GIT_PROVIDERS_JSON` ou `GIT_PROVIDERS_FILE` n'est pas défini : le comportement historique de l'application est inchangé.

> En Kubernetes, ces variables n'ont pas à être écrites à la main : le chart Helm les dérive
> de `app.gitProviders` et génère lui-même `SESSION_SECRET` ([détails](#activer-la-couche-projets-git-appgitproviders)).

### 🔐 Authentification Git (repos privés)

Le token est **séparé de l'URL** pour permettre un stockage sécurisé :

**Docker** — via variable d'environnement :
```bash
docker run -e GIT_TOKEN=ghp_xxxx -e GIT_REPO_URL=https://github.com/org/repo.git ...
```

**Kubernetes** — via Secret :
```bash
# Créer le secret
kubectl create secret generic my-git-token --from-literal=GIT_TOKEN=ghp_xxxxxxxxxxxx

# Référencer dans le Deployment (env var depuis secretKeyRef)
```

**Helm** — via `values.yaml` :
```yaml
app:
  configs:
    - id: main
      name: "Main Schema"
      source: git
      git:
        repoUrl: "https://github.com/org/repo.git"
        token: "ghp_xxxxxxxxxxxx"          # → crée un Secret automatiquement
        # OU
        existingTokenSecret: "my-git-secret"  # → utilise un Secret existant (clé: GIT_TOKEN)
```

> **Note :** L'injection est automatique — GitHub reçoit `https://TOKEN@github.com/...`, GitLab reçoit `https://oauth2:TOKEN@gitlab.com/...`. Le token est masqué dans les logs serveur **et dans les messages d'erreur renvoyés à l'interface** (voir [Expurgation des identifiants](#expurgation-des-identifiants)).

---

## 🗂️ Mode Multi-Configurations

Il est possible de faire tourner l'application avec plusieurs fichiers de configuration indépendants. L'utilisateur peut basculer de l'un à l'autre via un menu déroulant dans l'interface ou y accéder directement via un paramètre dans l'URL.

Trois approches sont possibles pour configurer le mode Multi-Configurations :

### Option 1 : Définir la liste via une variable d'environnement JSON (`CONFIGS_JSON`)
Cette méthode est idéale pour Docker ou Helm car elle ne nécessite aucun fichier supplémentaire.

```bash
docker run -d -p 3000:3000 \
  -e CONFIGS_JSON='[{"id":"frontend","name":"Frontend","sourceType":"local","localPath":"/app/examples/schema.yaml"},{"id":"backend","name":"Backend (Git)","sourceType":"git","gitRepoUrl":"https://github.com/my-org/backend-repo.git","gitBranch":"main","gitConfigPath":"variables.tf"}]' \
  ghcr.io/ookami-git/formatter:latest
```

### Option 2 : Scanner un répertoire contenant plusieurs schémas (`CONFIGS_DIR` ou `CONFIG_PATH`)
Si vous montez un dossier contenant plusieurs fichiers de schéma (`.yaml`, `.yml`, `.json`, `.tf`), le serveur va automatiquement les détecter et les enregistrer comme configurations séparées.

Dans cette configuration, l'ID et le nom de chaque configuration sont automatiquement dérivés du nom de fichier.

**Avec Docker :**
```bash
docker run -d -p 3000:3000 \
  -v $(pwd)/mes-schemas:/app/mes-schemas \
  -e CONFIGS_DIR=/app/mes-schemas \
  ghcr.io/ookami-git/formatter:latest
```

**Avec Kubernetes (Helm) :**
Vous pouvez monter un ConfigMap contenant plusieurs fichiers dans `/app/config` et configurer le paramètre `app.configsDir` à `/app/config` (qui est un dossier). Le serveur traitera automatiquement ce dossier comme source multi-configs.

### Option 3 : Utiliser un fichier d'index de configurations (`CONFIGS_FILE`)
Vous pouvez spécifier un fichier YAML ou JSON listant toutes vos configurations disponibles.

Fichier `/app/mes-configs.yaml` :
```yaml
configs:
  - id: app-infra
    name: "Infrastructure Cloud"
    sourceType: local
    localPath: "/app/examples/schema.yaml"
  - id: app-k8s
    name: "Déploiement Kubernetes"
    sourceType: url
    url: "https://raw.githubusercontent.com/org/repo/main/k8s-schema.yaml"
```

Lancement :
```bash
docker run -d -p 3000:3000 \
  -v $(pwd)/mes-configs.yaml:/app/mes-configs.yaml \
  -e CONFIGS_FILE=/app/mes-configs.yaml \
  ghcr.io/ookami-git/formatter:latest
```

---

### 🔗 Adresses et liens directs

Chaque écran a **une vraie adresse**. L'application reste une Single Page Application — aucune
navigation ne recharge la page — mais la barre d'adresse décrit en permanence l'endroit exact où
vous vous trouvez : copier l'URL suffit à partager ce que vous avez sous les yeux, aucun bouton
dédié n'est nécessaire.

| Adresse | Écran |
|---|---|
| `/` | Accueil : choix du point de départ. |
| `/edit/<mode>/local/<schéma>` | Édition hors Git sur un schéma déclaré. |
| `/edit/<mode>/git/<forge>/<chemin/projet>/-/<branche>` | Projet Git ouvert depuis cette branche source. |

`<mode>` vaut `graph` (visuel) ou `form` (formulaire). Exemples :

```
http://localhost:3000/edit/graph/local/app-infra
http://localhost:3000/edit/form/local/app-k8s
http://localhost:3000/edit/graph/git/gitlab-interne/infra/socle-k8s/-/main
http://localhost:3000/edit/form/git/gitlab-interne/infra/socle/apps/api/-/feature/refonte-ui
```

Le chemin d'un projet **et** un nom de branche peuvent tous deux contenir des `/` : le segment `-`
les sépare, comme dans les URLs de GitLab. Tout ce qui précède `/-/` est le projet, tout ce qui suit
est la branche.

Les paramètres de requête ne portent que l'état de vue transitoire, et seulement quand il y a
quelque chose à restaurer :

| Paramètre | Rôle | Exemple |
|---|---|---|
| `tab` | Index du document actif en multi-documents YAML (omis pour le premier). | `?tab=1` |
| `node` | Chemin de données du conteneur ouvert en mode visuel. | `?node=servers%5B0%5D.disks` |

> Une adresse ne contient **aucun secret** : ni jeton, ni mot de passe, ni URL de dépôt privé.
> Le destinataire s'authentifie avec ses propres accès à la forge.

**Ouvrir un lien affiche une attente, pas l'accueil.** Une adresse `/edit/…` dit déjà quoi ouvrir :
un écran d'attente nommé (« Ouverture du projet… » suivi du chemin, ou « Chargement du schéma… »)
est posé pendant l'analyse de la page, avant tout script d'application, et reste jusqu'à ce que le
formulaire soit prêt. L'accueil ne s'affiche plus derrière pendant le clonage — on n'y cherche plus
où cliquer alors que le chargement est déjà en route. Le voile est levé par ce qui prend le relais :

| Ce qui arrive | Ce qui s'affiche |
|---|---|
| Le projet ou le schéma est chargé | L'éditeur, formulaire peuplé. |
| Une fenêtre demande une action (connexion à la forge, assistant d'initialisation) | La fenêtre, par-dessus l'accueil. |
| L'ouverture échoue (forge inconnue, projet supprimé, schéma illisible) | L'accueil ou la vue d'erreur, avec la raison. |
| Rien ne répond | Au bout de 8 s, un lien **« revenir à l'accueil »** apparaît sous l'attente ; un garde-fou y ramène de toute façon à 20 s. |

Quelques comportements utiles :
- Une adresse inconnue ramène à l'accueil : il n'y a pas d'écran d'erreur 404 dans une application
  dont l'accueil est le point de départ.
- Un `node` qui n'existe plus (élément supprimé depuis l'envoi du lien) ouvre simplement la racine
  du graphe, sans erreur.
- Tant qu'un projet Git est ouvert, les boutons **Précédent / Suivant** du navigateur ne rejouent
  que la vue (mode, onglet, objet) : ils ne rechargent jamais le schéma. Revenir avant l'ouverture
  du projet demande confirmation si des modifications ne sont pas publiées.

> **Rupture de compatibilité (depuis la 1.7.0).** Les anciens liens à paramètres de requête
> (`/?config=…`, `/?provider=…&project=…&branch=…&mode=…`) ne désignent plus d'écran : ils ouvrent
> l'accueil. Les liens partagés avant cette version doivent être régénérés en recopiant l'adresse de
> l'écran visé. Le paramètre `?repo=` (pré-remplissage de l'URL de dépôt dans la synchronisation
> manuelle) reste accepté : sur l'accueil, il ouvre directement le paramétrage du dépôt non déclaré.

---

## 🗃️ Gestion de projets Git

Cette couche transforme l'application en poste de travail : au lieu de ressaisir une URL de dépôt,
un jeton, une branche et un chemin de fichier à chaque édition, l'utilisateur **choisit un projet**
et tout le reste est déduit du dépôt lui-même.

Elle est **entièrement optionnelle** : sans `GIT_PROVIDERS_JSON`, l'accueil l'indique et ne propose
que les départs sans projet déclaré (page blanche, dépôt Git non déclaré).

### Principe

| Élément | Rôle |
|---|---|
| **Forge** | Un serveur GitLab déclaré par l'administrateur, avec ses racines (groupes / projets). |
| **Session** | Les identifiants Git de l'utilisateur, chiffrés dans un cookie `httpOnly`. Saisis une fois, valables 8 h. |
| **Branche source** | Choisie à l'ouverture du projet. Elle sert au clonage et de cible de merge request — elle n'est jamais modifiée. |
| **Branche de travail** | Toujours la même (`formatter`). Toutes les éditions y atterrissent. Elle n'est créée sur la forge qu'à la première publication. |
| **`.formatter.yml`** | Commité dans le projet, sur la branche de travail. Indique sur quel schéma le projet se base, sur quelle branche source il est basé, et quels fichiers il a produits — un seul, saisi à l'initialisation, ou le relevé de ceux que le schéma déclare. |

### Parcours administrateur

1. Déclarer les forges et les points d'entrée via `GIT_PROVIDERS_JSON` (ou une ConfigMap montée par `GIT_PROVIDERS_FILE`) :

```json
[
  {
    "id": "gitlab-interne",
    "name": "GitLab Interne",
    "type": "gitlab",
    "baseUrl": "https://gitlab.example.com",
    "ignoreSsl": false,
    "allowPasswordLogin": true,
    "roots": [
      { "type": "group",   "id": "1234" },
      { "type": "project", "id": "infra/socle-k8s" },
      "group:plateforme/applications"
    ]
  }
]
```

2. Définir `SESSION_SECRET` (32 caractères aléatoires ou plus) pour que les sessions survivent aux redémarrages.
   En Helm, ce point est automatique : la clé est générée à l'installation et réutilisée aux upgrades.
3. C'est tout. **Aucun jeton de service n'est nécessaire** : l'arborescence est lue avec les droits de chaque utilisateur, qui ne voit donc que ce à quoi il a accès.

> ⚠️ La déclaration des forges est lue **une seule fois au démarrage**. Après modification,
> redémarrez le processus (ou les pods) pour qu'elle soit prise en compte. Le chart Helm
> s'en charge automatiquement lorsque la déclaration est portée par `app.gitProviders.providers`.

Format des racines : un objet `{ "type": "group" | "project", "id": "<id numérique ou chemin>" }`,
ou le raccourci `"group:<id>"` / `"project:<id>"`. Une racine `group` affiche l'arborescence
récursive (sous-groupes puis projets), une racine `project` ajoute directement le projet à la liste.

> Une racine inaccessible n'empêche pas l'affichage : elle apparaît en jaune avec la cause,
> ce qui permet de repérer un identifiant erroné sans consulter les logs.

### Parcours utilisateur

1. **Accueil** → connexion à la forge : jeton d'accès personnel (portée `api`) ou identifiant / mot de passe.
2. Parcourir l'arborescence ou rechercher un projet (recherche récursive dans les groupes déclarés).
   Un projet déjà ouvert depuis ce navigateur apparaît dans **Reprendre** : un clic suffit, la
   branche source est déjà connue.
3. Cliquer sur un projet :
   - **projet déjà en cours de travail** → il s'ouvre directement, **sans aucune question** : sa
     branche source est inscrite dans son `.formatter.yml` (`git.sourceBranch`) et fait autorité,
     pour que tout le monde travaille sur la même base ;
   - **projet jamais engagé** → choisir la **branche source**, puis le dépôt est cloné côté serveur.
4. Si `.formatter.yml` est absent, un assistant le prépare ; sinon le formulaire est
   chargé avec le bon schéma et les valeurs déjà saisies lors des sessions précédentes.
5. Éditer normalement. L'en-tête affiche `source → formatter` et le fichier généré.
   **Paramètres du projet…**, dans le menu **« … »**, rouvre à tout moment les réglages du projet,
   même déjà configuré (voir plus bas).
6. **Publier…** affiche le diff exact qui sera poussé — avant / après côte à côte, voir plus bas —
   puis commite, pousse sur la branche de travail et propose le lien de création de merge request.
   **Changer la branche source…** reconstruit la copie sur une autre branche de la forge,
   **Supprimer la copie locale…** l'efface purement et simplement (voir plus bas).

> **Rien n'est écrit sur la forge avant votre publication.** Ouvrir un projet ne fait que lire, et
> l'assistant d'initialisation — comme la fenêtre **Paramètres du projet** — commite `.formatter.yml`
> dans la copie de travail du serveur uniquement. La branche de travail (`formatter`) est donc
> **créée sur la forge à la première publication**, jamais à l'ouverture. Tant que celle-ci n'a pas eu
> lieu, l'en-tête affiche la branche de travail suivie de « (à créer) », et l'aperçu des modifications
> signale que la publication emportera aussi `.formatter.yml`.
>
> Conséquence : un `.formatter.yml` préparé ou modifié mais non publié vit dans la copie de travail
> serveur (`git-repos/ws/`). Si celle-ci disparaît — redémarrage d'un conteneur sans volume
> persistant, **Supprimer la copie locale** — l'assistant se relancera à la prochaine ouverture. Si un autre
> utilisateur publie la branche de travail entre-temps, la forge fait autorité et le commit local
> préparé est abandonné.
7. L'adresse de la page décrit **l'endroit exact où vous êtes** : la recopier suffit à envoyer à
   quelqu'un le projet, le mode de saisie, l'onglet et l'objet ouvert.

### Aperçu des modifications avant publication

**Publier…** ouvre l'aperçu de ce qui partira sur la forge, rendu comme un diff de forge plutôt qu'en
texte brut (`public/diff-view.js` et `public/diff-view.css`) :

- **Côte à côte** : l'ancienne version à gauche, la nouvelle à droite, chacune avec ses **numéros de
  ligne d'origine**. Les suppressions sont en rouge, les ajouts en vert, et une ligne sans vis-à-vis
  fait face à une case hachurée.
- **Surlignage dans la ligne** : sur une ligne réécrite, seule la portion réellement changée est
  surlignée (`replicas: 2` → `replicas: 5` ne met en avant que la valeur).
- **Passages inchangés résumés** : entre deux zones modifiées, un repère annonce le nombre de lignes
  identiques sautées au lieu de laisser un trou muet.
- **En-tête par fichier** : chemin, mention *nouveau fichier* / *supprimé* / *renommé*, et le compte
  `+ajouts / −suppressions`.
- **Bascule Côte à côte / Unifié / Brut** en haut à droite. *Unifié* convient aux fenêtres étroites,
  *Brut* montre le patch exactement tel que `git diff` l'a rendu, précédé de son `--stat` — c'est la
  vue à ouvrir quand l'aperçu semble ne pas dire la même chose que le fichier généré. Le choix est
  mémorisé dans le navigateur (`localStorage`, clé `formatter.diffMode`) ; par défaut, la vue unifiée
  est proposée en dessous de 820 px de large.
- **Avertissement d'aperçu incomplet** : le nombre de lignes affichées est comparé à ce que git annonce
  lui-même dans son `--stat`. Au moindre écart — ou si git n'a pas pu rendre la totalité du patch — un
  bandeau le signale et renvoie vers la vue *Brut*, plutôt que de laisser un aperçu amputé passer pour
  l'inventaire complet. La publication, elle, écrit toujours le fichier entier : c'est l'aperçu qui est
  en défaut, jamais le contenu poussé.

Une **première publication** n'a que des fichiers neufs, que `git diff` ignore : le serveur les
déclare dans l'index sans les ajouter (`git add --intent-to-add`) le temps de calculer l'aperçu, de
sorte que leur contenu complet apparaisse en lignes ajoutées. L'index est remis en état aussitôt
après, et rien n'est commité.

Le `.formatter.yml` préparé par l'assistant d'initialisation ou par la fenêtre des paramètres est
déjà commité dans la copie de travail : il n'apparaît donc pas dans le diff, mais le résumé au-dessus
rappelle qu'il partira avec cette publication.

**Contre quoi la comparaison est faite :** la copie de travail du serveur est resynchronisée sur la
branche de travail publiée à chaque requête, puis les fichiers candidats y sont écrits et `git diff`
est calculé. L'aperçu compare donc bien votre saisie à **ce qui est publié sur la forge**, jamais à un
état intermédiaire. Ce que le diff montre est exactement ce que la publication écrira — les deux
partent du même contenu, produit par la vue active (formulaire **ou** graphe).

### Modifier les paramètres d'un projet

L'entrée **Paramètres du projet…** du menu **« … »** ouvre les réglages inscrits dans
`.formatter.yml`, **y compris pour un projet déjà configuré** — c'est la seule façon de changer de
schéma en cours de route, puisque le sélecteur **Schéma** de l'en-tête disparaît tant qu'un projet est
ouvert : c'est le manifeste qui décide.

Modifiable : la **configuration de référence** (`config.id`) et la **branche ou le tag du schéma**
(`config.ref`).

Le **fichier généré** (`outputs[].path`) et son **format** ne sont proposés que si le schéma ne
déclare pas ses sorties. Dès qu'il en déclare (`outputs` dans le schéma), la fenêtre les affiche
en lecture seule : c'est le schéma qui décide où vont les fichiers, et la liste peut même dépendre
des valeurs saisies. La conservation des **valeurs vides** suit la même règle : réglée sortie par
sortie dans le schéma (`keepEmpty`), ou par la case **Valeurs vides** de l'aperçu pour un schéma
muet — la fenêtre enregistre alors ce qui y est coché.

- **Rien n'est envoyé sur la forge à l'enregistrement** : le nouveau manifeste est commité dans la
  copie de travail du serveur et part avec la prochaine publication. L'en-tête affiche
  « (paramètres à publier) » entre-temps, et l'aperçu des modifications le rappelle.
  La copie de travail étant partagée, c'est la publication de n'importe quel participant qui les
  emporte, et le serveur écrit alors dans le fichier désigné par le manifeste le plus récent.
- **Changer le fichier généré le déplace** : le fichier existant et les valeurs saisies
  (`state.path`) sont réécrits à leur nouvelle place et retirés de l'ancienne, pour que le dépôt ne
  garde pas un fichier orphelin que plus rien ne met à jour. Un `state.path` réglé à la main dans le
  dépôt, lui, n'est jamais déplacé. Le même déplacement a lieu tout seul, à la publication, quand
  un chemin déclaré par le schéma suit une valeur qui vient de changer.
- Ce que la fenêtre n'expose pas — `git.workBranch`, `git.sourceBranch`, `git.commitMessage` — est
  conservé tel quel. La base du projet se change par **Changer la branche source…**, le message de
  commit dans la fenêtre de publication.
- Après enregistrement, le projet est rouvert : le schéma est rechargé et le formulaire repeuplé.
  **Votre saisie en cours est conservée** — sauf si vous changez la configuration de référence ou la
  branche du schéma, ce qui reconstruit le formulaire sur un autre schéma : une confirmation est alors
  demandée, car les modifications non publiées seront perdues.

> Si un autre participant publie la branche de travail alors que vos paramètres attendent encore, la
> forge fait autorité et votre commit local est abandonné à la réouverture : enregistrez de nouveau.

### Changer la branche source

L'entrée **Changer la branche source…** du menu **« … »** change la base du projet : la branche de travail
est reconstruite à l'identique de la branche choisie, le formulaire est rechargé avec le contenu de
celle-ci, et `.formatter.yml` est reporté avec sa nouvelle `git.sourceBranch` — les merge requests
cibleront désormais cette branche.

- **Seules les branches de la forge sont proposées** (mêmes données que la fenêtre d'ouverture, la
  branche de travail exclue). Aucune branche locale au serveur n'est offerte : deux utilisateurs
  travailleraient sinon sur des bases différentes.
- **Rien n'est envoyé pendant la resynchronisation.** Elle ne touche que la copie de travail serveur.
- **Les autres participants sont prévenus et rechargés sur place** : la copie de travail est commune,
  et leur formulaire serait sinon resté assis sur une base qui n'existe plus — il fallait recharger la
  page pour voir le résultat. L'annonce passe par le flux SSE, chaque formulaire rouvre le projet
  depuis le serveur, et le message nomme l'auteur et la nouvelle branche source. Le brouillon partagé
  du salon est abandonné avec l'ancienne base : les modifications non publiées sont perdues, ce que le
  message dit explicitement. La fenêtre de résultat de l'auteur indique combien de participants ont
  été prévenus.
- **Une resynchronisation non publiée fait autorité sur la copie de travail** jusqu'à la publication :
  le `.formatter.yml` de la forge décrit encore l'ancienne base, mais c'est la branche reconstruite ici
  que suivent l'ouverture, l'aperçu des modifications et la publication. Sans cela, la requête suivante
  replaçait la copie sur la version publiée et annulait silencieusement la resynchronisation.
- Si la branche de travail est **déjà publiée**, elle n'est plus un ancêtre de la copie reconstruite :
  la publication suivante la **remplace** (force-push). La fenêtre l'annonce, la
  l'en-tête affiche « (à remplacer) », l'aperçu des modifications le répète et le bouton devient
  **Publier et remplacer la branche**. Sans cette confirmation, le serveur refuse la publication
  (`409 FORCE_REQUIRED`) : l'historique de la branche de travail n'est jamais écrasé par accident.
- Les copies de travail restées sur l'ancienne branche source sont supprimées, pour qu'aucune base
  périmée ne réponde plus « projet en cours ».

### Supprimer la copie locale

L'entrée **Supprimer la copie locale…** du menu **« … »** efface le clone que le serveur garde entre les
requêtes (`git-repos/ws/`). C'est la sortie de secours d'une copie dont plus personne ne veut : un
`.formatter.yml` préparé sur la mauvaise base, une resynchronisation regrettée, une saisie à ramener
à ce que dit la branche.

- **Rien n'est touché sur la forge** : ni la branche source, ni la branche de travail déjà publiée,
  ni les merge requests. Seul le répertoire du serveur disparaît, et la prochaine ouverture du projet
  le reclone.
- **Toutes les copies du projet sont emportées**, y compris celles restées sur une autre branche
  source : aucune base périmée ne doit répondre « projet en cours » après coup.
- **Ce qui n'a jamais été publié est perdu** : les valeurs saisies, le brouillon partagé du salon, un
  `.formatter.yml` préparé par l'assistant ou par la fenêtre **Paramètres du projet** et pas encore poussé, et
  une resynchronisation en attente de remplacement. La fenêtre de confirmation énumère exactement ce
  qui s'applique au projet ouvert.
- **La copie est partagée, la suppression l'est donc aussi** : le brouillon en mémoire est jeté et les
  autres participants voient le projet se fermer avec la raison, plutôt que de continuer à saisir dans
  une copie qui n'existe plus. Il faut être connecté à la forge et avoir accès au projet pour la
  déclencher.
- Le projet reste dans la liste **Reprendre** de l'accueil : ce n'est qu'un signet, et le rouvrir
  repart d'un clone neuf.

> À défaut de ce bouton, la copie vivait aussi longtemps que le conteneur : rien ne la balaie
> périodiquement, et le chart Helm monte `git-repos` dans un `emptyDir` — elle ne survit donc pas au
> redémarrage d'un pod.

### Partager un lien vers un projet

L'adresse de la page suit ce que vous faites : elle est partageable telle quelle, par exemple :

```
https://formatter.example.com/edit/graph/git/gitlab-interne/infra/socle-k8s/-/main?node=servers%5B0%5D
```

À l'ouverture de ce lien :

1. La forge du lien est sélectionnée automatiquement.
2. Si la session Git est encore valide, le projet est cloné et chargé sans intervention ; sinon la
   fenêtre de connexion s'affiche et l'ouverture reprend juste après l'authentification.
3. Le formulaire est peuplé avec les valeurs du projet, puis la vue partagée est rejouée
   (mode visuel ou formulaire, onglet, objet ouvert).

Si le lien ne peut pas être honoré — forge inconnue du serveur, couche projets désactivée, projet
inaccessible, connexion abandonnée — l'application reste sur l'accueil et affiche la raison dans la
bannière d'avertissements : l'utilisateur peut immédiatement choisir un autre point de départ.

### Le fichier `.formatter.yml`

Placé à la racine du dépôt projet, il rend le projet autonome :

```yaml
version: 2
config:
  id: socle-k8s          # identifiant d'une configuration déclarée dans l'application
  ref: v2.3.0            # branche ou tag du dépôt de schéma (vide = branche par défaut)
outputs:                 # fichiers du projet, dans l'ordre de génération
  - id: main
    path: envs/prod/values.yaml   # relatif à la racine du dépôt
    format: yaml                  # optionnel : déduit de l'extension
    keepEmpty: false              # conserver les valeurs vides dans ce fichier
state:
  path: .formatter-values.yml     # valeurs du formulaire, rechargées à la réouverture
git:
  workBranch: formatter
  sourceBranch: main       # base du projet et cible des merge requests
  commitMessage: "chore(formatter): mise à jour de la configuration"
```

Seul `config.id` est obligatoire ; tout le reste a une valeur par défaut. Les chemins sont
validés : un chemin absolu ou contenant `..` est refusé.

**`outputs` selon l'origine des chemins.** Si le schéma déclare ses sorties, cette liste est
le **relevé des fichiers du dernier commit** : elle est tenue à jour par la publication, qui
seule connaît les valeurs saisies, et sert à retirer du dépôt un fichier qu'une condition a
refermée ou qu'un chemin interpolé a déplacé. Elle peut donc être vide avant la première
publication. Si le schéma ne déclare rien, elle porte l'unique fichier saisi à
l'initialisation du projet.

Le fichier reste modifiable à la main dans le dépôt, ou depuis le bouton **Paramètres** de la barre
de projet — qui n'expose le chemin que pour un schéma sans `outputs`, puisqu'ailleurs c'est le
schéma qui décide.

> **Rétrocompatibilité :** un manifeste de version 1 (`output:` au singulier, un seul fichier)
> est relu et migré automatiquement en mémoire ; il est réécrit en version 2 à la première
> publication. Les valeurs rangées par les versions précédentes à côté du fichier généré
> (`.formatter-values.yml`, ou `.formatter-abstract-values.yml`) continuent d'être trouvées.

`git.sourceBranch` est écrit à l'initialisation et mis à jour par **Changer la branche source**. C'est lui qui
permet d'ouvrir un projet en cours **sans poser de question** : la branche demandée par le client est
ignorée au profit de celle inscrite ici, de sorte que deux utilisateurs ne travaillent jamais la même
branche de travail depuis deux bases différentes.

> **Rétrocompatibilité :** un manifeste écrit avant l'apparition de `git.sourceBranch` reste valide.
> La base est alors devinée — copie de travail encore présente sur le serveur, sinon branche par
> défaut du dépôt. Une **resynchronisation** l'inscrit définitivement.

> **Rétrocompatibilité :** si aucun fichier d'état n'existe, l'ancien
> `.formatter-abstract-values.yml` est relu, puis à défaut le fichier généré lui-même est
> réimporté dans le formulaire.

### Collaboration temps réel

Quand plusieurs personnes ouvrent le même projet :

- des **bulles de présence** apparaissent dans l'en-tête (avatar ou initiales, couleur stable par utilisateur) ;
- le champ qu'une personne est en train d'éditer devient **verrouillé et en lecture seule** pour les
  autres, avec un badge indiquant qui l'occupe ;
- à la sortie du champ, la nouvelle valeur est **diffusée immédiatement** aux autres formulaires ;
- les **cases à cocher font exception** : elles ne sont jamais verrouillées et diffusent leur valeur
  **au clic** (cf. [Cases à cocher](#cases-à-cocher-et-listes-à-cocher)). Il en va de même des
  **bascules booléennes** des cartes du mode graphique (cf.
  [Bascules booléennes](#bascules-booléennes-du-mode-graphique)) ;
- une publication est signalée à tous les participants ;
- un **changement de branche source recharge le formulaire de tout le monde** depuis la nouvelle base,
  avec son auteur et cette branche en clair (cf.
  [Changer la branche source](#changer-la-branche-source)) ;
- **Recharger le schéma reconstruit le formulaire de tout le monde** sur la nouvelle structure, avec
  son auteur en clair (cf. [Recharger le schéma](#recharger-le-schéma)) ;
- la **suppression de la copie locale** ferme le projet chez tout le monde, avec son auteur en clair.

Le transport est du Server-Sent Events natif — aucune bibliothèque tierce n'est ajoutée.
Un verrou abandonné (onglet fermé brutalement, machine en veille) est libéré automatiquement
au bout de `FORMATTER_LOCK_TTL_MS`.

**État de la connexion.** Le flux SSE se reconnecte tout seul ; une micro-coupure réparée en
quelques secondes (recyclage d'un proxy, onglet remis au premier plan) passe donc sous silence.
Un message d'alerte n'apparaît que si la reconnexion tarde plus de 6 secondes, et il est **levé
dès le retour du flux** par un « Connexion temps réel rétablie » qui s'efface seul. Si le
navigateur renonce (session expirée, réponse non-SSE), le message invite explicitement à
recharger la page : personne ne reconnectera.

**Les deux modes de saisie partagent les mêmes verrous.** La clé d'un verrou est le chemin de
données complet du champ (`volumes.disk1.size`), produit par la même fonction en mode formulaire,
sur les cartes du mode graphique et dans le tiroir d'édition d'un nœud. Un champ pris en mode
graphique apparaît donc verrouillé pour quelqu'un qui édite le même projet en mode formulaire, et
inversement. Les valeurs diffusées sont appliquées dans les deux vues.

#### Recharger le schéma

L'entrée **Recharger le schéma** du menu **« … »** remet le schéma à jour depuis son dépôt et **réinitialise le
formulaire** aux valeurs par défaut. Avec un projet Git ouvert, cette action n'est **pas
personnelle** :

- le clone du dépôt de schémas est **commun au serveur**, et `.formatter.yml` impose le même schéma à
  tous les participants : le rafraîchir sert donc tout le salon ;
- les autres participants **reconstruisent leur formulaire sur l'annonce**, avec l'auteur du
  rechargement en clair. Auparavant, seul un rafraîchissement de leur page (F5) leur donnait la
  nouvelle structure ;
- la réinitialisation vaut donc **pour tout le monde** — la confirmation demandée avant de recharger
  l'annonce, en nommant le nombre d'autres participants concernés. Seul dans le salon, le message
  reste celui d'avant : il n'y a pas d'autre formulaire à réinitialiser ;
- un schéma devenu **illisible** n'est annoncé à personne : l'erreur reste sur l'écran de celui qui a
  cliqué, et les formulaires des autres restent debout.

Hors projet Git (page blanche, dépôt non déclaré), le bouton ne concerne que l'onglet où il est
cliqué : il n'y a pas de salon.

#### Cases à cocher et listes à cocher

Une case à cocher ne suit pas le protocole de verrou, et c'est délibéré : le clic est **atomique**, il
n'ouvre aucune saisie à protéger, et sa valeur est complète à l'instant où il se produit.

- **aucun verrou n'est posé** sur une case. Le navigateur n'annonce pas toujours la sortie du champ —
  les cartes du mode graphique reconstruisent leurs contrôles, et le contrôle qui avait le focus
  disparaît sans blur : le verrou restait alors posé jusqu'à `FORMATTER_LOCK_TTL_MS`, et les autres
  voyaient la case grisée au nom de quelqu'un qui n'y était plus ;
- la valeur part **sur le clic** (`POST /api/rt/value`), sans attendre une sortie de champ qui
  n'arrivera peut-être jamais ;
- une **liste à cocher est un seul champ** : la clé diffusée est le chemin du tableau
  (`node.tags`) et la valeur est le **tableau des options cochées**, converti selon `itemType`. Les
  options ne sont pas des champs : c'est le conteneur qui porte le chemin, dans les deux modes de
  saisie ;
- cocher une case **ne reconstruit rien chez les autres**. Toutes les options d'une liste à cocher
  sont déjà à l'écran : la sélection est une valeur, pas une structure, et seul l'état des cases
  change. Un tableau rendu au contraire comme une **liste d'éléments saisis** (une ligne par valeur)
  reste une structure — y ajouter une entrée crée un contrôle, qu'il faut bien construire chez les
  autres ;
- la **barre de recherche** d'une liste à cocher est un filtre d'affichage : elle ne verrouille rien
  et ne diffuse rien ;
- une liste à cocher dont les **options ne sont pas encore chargées** (`optionsUrl`) se lit comme une
  sélection vide : la publication du brouillon attend qu'elles soient là plutôt que d'effacer le
  choix des autres ;
- les options d'une liste alimentée par **`optionsFrom`** sont recalculées à chaque génération live,
  donc à chaque clic sur une case. Elles ne sont **reconstruites que si elles ont réellement
  changé** : les remplacer systématiquement détachait du document la case qu'on venait de cocher,
  au beau milieu de la propagation de son propre événement. Le temps réel, notifié en dernier, ne
  retrouvait alors ni son chemin de champ ni son conteneur de sélection — le clic ne partait pas au
  salon, et comme une sélection n'est pas une structure, le brouillon partagé ne le rattrapait pas
  non plus ;
- pour la même raison, la diffusion d'une valeur est écoutée **en phase de capture**, avant les
  écouteurs de la case elle-même, et une sélection reçue est **posée d'un bloc** puis notifiée une
  seule fois : la notifier case par case relançait la génération live entre deux cases, et la suite
  de la sélection était cochée sur des contrôles déjà remplacés (une seule case appliquée sur deux,
  sélection vidée par un simple décochage) ;
- retirer ou réorganiser un **élément de tableau** réindexe le chemin de données partout où il est
  porté — l'attribut `name` des contrôles comme celui du conteneur d'une liste à cocher, et le
  `data-field-path` du groupe de champ dont sortent les clés de verrou ;
- la valeur diffusée est **toujours le tableau complet** de la sélection. Si le contrôle cliqué a été
  remplacé entre-temps, le conteneur est retrouvé par la clé du champ plutôt que de se rabattre sur
  l'état d'une case isolée — un booléen aurait pris la place du tableau dans le brouillon de tout le
  monde, jusqu'au fichier généré ;
- côté salon, la valeur d'un champ **crée sa clé** si le brouillon ne la portait pas encore (la
  feuille terminale seulement, et sous un objet déjà présent). Elle était auparavant refusée en
  silence : la sélection restait à l'écran de celui qui avait cliqué sans jamais atteindre le
  brouillon partagé ;
- enfin, un document reçu **réaligne les sélections** même lorsque sa structure est identique. C'est
  le filet de rattrapage : une sélection qui a divergé (valeur perdue en route, onglet rouvert,
  fusion refusée) ne se corrigeait jamais autrement, puisque cocher une case ne change pas la
  structure. Le tableau reçu remplace la sélection locale **en entier**, jamais case par case. Un
  champ en cours de saisie, ou dont on vient de diffuser la valeur (moins de 4 s), est laissé de
  côté : l'auteur du document ne l'avait pas encore reçue.

#### Bascules booléennes du mode graphique

Sur les cartes du mode graphique, un champ booléen est rendu en **deux boutons** (`Désactivé` /
`Activé`) et non plus en interrupteur à case. Le contrôle n'étant plus un `input`, il ne produit ni
`input` ni `change` : ni la diffusion de valeur ni l'application d'une valeur reçue ne le voyaient,
et deux personnes sur le même projet voyaient deux valeurs différentes du même booléen — l'écart ne
se corrigeait pas non plus par le brouillon partagé, un booléen ne changeant pas la structure du
document.

La bascule suit donc le même contrat qu'une case à cocher :

- **aucun verrou** n'est posé : le clic est atomique, il n'y a pas de saisie en cours à protéger ;
- la valeur part **sur le clic** (`POST /api/rt/value`), écoutée **en phase de capture** — le moteur
  du graphe arrête la propagation du clic et reconstruit ses champs juste après ;
- une valeur reçue est appliquée en **cliquant le bouton correspondant**, jamais en écrivant dans le
  HTML : les valeurs des cartes vivent dans le moteur du graphe, si bien qu'un simple changement de
  classe aurait rendu l'affichage juste et le fichier généré faux ;
- le conteneur porte le chemin de données du champ (`data-rt-field`) et se déclare au temps réel par
  `data-field-bind="toggle"`, chaque bouton portant la valeur qu'il pose. La clé étant la même
  qu'ailleurs, un booléen basculé sur une carte arrive dans le formulaire de qui édite en mode
  formulaire — et inversement, la case cochée par ce dernier repositionne les boutons de la carte.

#### Brouillon partagé (structure)

Un verrou porte sur un champ : il ne sait pas dire « un élément a été ajouté ». Le **document de
valeurs complet** est donc lui aussi partagé, versionné par le salon :

- toute modification de structure — nœud ou entrée ajouté, supprimé, renommé, dupliqué, élément de
  tableau ajouté ou retiré — est publiée et **reconstruit la vue des autres participants**, dans les
  deux modes indifféremment (une entrée ajoutée en mode formulaire apparaît comme un nœud chez qui
  travaille en mode graphique) ;
- un document qui ne change que des **valeurs** ne reconstruit rien chez les autres : les valeurs
  passent déjà champ par champ, à la sortie du champ (ou au clic pour une case à cocher) ;
- ce que vous êtes en train de saisir n'est jamais écrasé : les champs que vous détenez sont
  réappliqués après reconstruction, curseur compris, et le nœud ouvert comme le fil d'Ariane du mode
  graphique sont rétablis par leur chemin ;
- le **cadrage du mode graphique n'appartient qu'à son utilisateur** : une reconstruction reçue pose
  bien la carte ajoutée par quelqu'un d'autre, mais laisse la translation et le zoom en place. Seul
  un geste local déplace la vue (entrer dans un objet, poser une carte, `Ajuster la vue`) — sans
  quoi le simple ajout d'un bloc recadrait l'écran de tous ceux qui lisaient ailleurs ;
- un **arrivant reprend le brouillon en cours** au lieu de repartir du contenu de la branche ;
- le brouillon survit `FORMATTER_DRAFT_TTL_MS` (30 min par défaut) au départ du dernier participant :
  recharger sa page ne perd pas un travail non publié ;
- **Supprimer la copie locale** le jette aussi, verrous compris : le laisser en place rendrait le travail
  supprimé au prochain arrivant. Les participants reçoivent alors l'annonce qui ferme le projet
  chez eux ;
- une **resynchronisation** le jette de la même façon, mémoire et disque : il décrivait la base que la
  reconstruction vient de remplacer. Le salon, lui, survit — la copie de travail est toujours là, et
  les participants rechargent leur formulaire au lieu de voir le projet se fermer ;
- un **rechargement du schéma** le jette pour la même raison : il décrivait des champs que la nouvelle
  structure a pu renommer ou supprimer. Le formulaire reconstruit par l'auteur du rechargement devient
  le brouillon du salon, et tout le monde repart de lui.

#### Le brouillon est un accumulateur, pas un instantané

Un document publié fixe la **structure** ; chaque champ libéré ensuite y est refusionné **à son propre
chemin** (`servers[1].host`). Deux personnes qui éditent des chemins différents ne s'écrasent donc
jamais.

Sans cette fusion, le salon ne garderait que le dernier instantané reçu — or un instantané ne porte
les champs qu'au dernier état que son auteur en connaissait, puisqu'une valeur n'est diffusée qu'à la
sortie du champ. Un document publié pendant que quelqu'un tape figerait la version périmée de son
champ, et c'est elle qui serait servie au prochain arrivant.

Deux garde-fous complètent le mécanisme :

- les valeurs libérées depuis le dernier document complet sont **réappliquées par-dessus le suivant**,
  ce qui referme la fenêtre d'une temporisation entre une sortie de champ et une publication partie
  juste avant ;
- la fusion **n'invente aucune structure** : un chemin absent du document publié décrit un champ que
  celui-ci ne connaît pas (élément supprimé ou renommé entre-temps), et la valeur est simplement
  oubliée. Une fusion n'a lieu que dans un document déjà publié — sinon un document réduit à un seul
  champ viderait le formulaire de l'arrivant à qui il serait servi.

#### Persistance du brouillon

Le brouillon vit en mémoire, et il est **recopié sur le disque à chaque changement**, dans
`<copie de travail>/.git/formatter-draft.json` :

- il est **hors de l'arbre de travail**, et c'est indispensable : l'arbre est une zone jetable que
  `reset --hard` et `clean -fd` remettent à plat à chaque requête (`syncWorkBranch`). Un brouillon
  écrit dedans n'aurait pas survécu au clic suivant. Être dans `.git` le garde aussi hors de
  `git status`, de tous les diffs et de tous les commits — comme le fait déjà
  `formatter-workspace.json` ;
- un **salon éteint le reprend du disque** : redémarrage du processus, ou brouillon plus vieux que
  `FORMATTER_DRAFT_TTL_MS`. La mémoire reste prioritaire dès qu'elle porte quelque chose ;
- il est **effacé à la publication** : son contenu est sur la forge, le conserver ferait annoncer
  « modifications non publiées » sur du travail publié ;
- il disparaît avec la copie de travail (**Supprimer la copie locale**, changement de branche source, redémarrage d'un
  pod dont `git-repos` est un `emptyDir`). Le disque n'apporte donc pas la reprise depuis une autre
  machine : seule une publication est durable.

> **Limites assumées :** la position des nœuds sur le canvas est propre à chaque poste et n'est pas
> partagée (une reconstruction réorganise le canvas). En cas de changements de **structure**
> simultanés, le dernier publié gagne : deux personnes qui ajoutent un élément au même instant entrent
> en conflit sur le même chemin, ce que la fusion par chemin ne peut pas arbitrer — il faudrait un
> CRDT. Les **valeurs**, elles, ne sont plus concernées : elles fusionnent chacune à leur chemin.
> Enfin, les valeurs saisies dans le tiroir d'un nœud sont diffusées à la sortie de chaque champ,
> avant même le clic sur « Appliquer ».

> **Contrainte de déploiement :** la présence et les verrous sont conservés **en mémoire**.
> Avec `replicaCount > 1`, il faut des sessions persistantes (sticky sessions) pour que les
> utilisateurs d'un même projet atterrissent sur la même instance. `replicaCount: 1` (défaut) convient.

### Modèle de sécurité

- Les identifiants sont chiffrés en **AES‑256‑GCM** et déposés dans un cookie
  `HttpOnly; SameSite=Strict` (+ `Secure` derrière HTTPS) : ils ne sont **jamais** écrits sur le
  disque du serveur, ni lisibles par un script de la page.
- Le cookie est autoportant : il n'y a pas de table de sessions côté serveur, et le mécanisme
  fonctionne avec plusieurs réplicas dès lors qu'elles partagent `SESSION_SECRET`.
- Les commandes Git reçoivent les identifiants via `http.extraHeader` passé en argument : rien
  n'est écrit dans `.git/config` et aucune URL authentifiée ne subsiste sur disque.
- Les commandes Git sont exécutées via `execFile` (pas de shell), ce qui neutralise toute
  injection par un nom de branche ou de fichier.
- Les messages d'erreur Git sont expurgés de tout élément ressemblant à un identifiant avant
  d'atteindre les logs ou l'interface (voir [Expurgation des identifiants](#expurgation-des-identifiants)).
- Une réponse `401` de la forge invalide la session et rouvre la fenêtre de connexion.

### Expurgation des identifiants

Node recopie **la ligne de commande complète** dans le message d'erreur d'une commande échouée
(`execSync` / `execFileSync`). Une commande construite avec une URL authentifiée
(`https://oauth2:TOKEN@host`) ou un en-tête `Authorization` exposerait donc le secret dans les logs
serveur **et dans la réponse JSON affichée par l'interface** (« Erreur de Pull : … »).

Le module `lib/git-secrets.js` centralise le nettoyage et est appliqué à tous les chemins Git
(couche projets, `/api/config`, `/api/form`, `/api/branches`, `/api/sync/pull`, `/api/sync/commit`) :

- `redactSecrets(message, secrets)` retire les secrets exacts fournis à la commande, les
  identifiants présents dans une URL (`https://…@host` → `https://***@host`), les en-têtes
  `Authorization: Basic|Bearer …` et les formats de jetons connus (`glpat-*`, `ghp_*`,
  `github_pat_*`) ;
- `redactGitError(error, secrets)` assainit `message`, `stack`, `cmd`, `stdout` et `stderr` d'une
  erreur de commande Git avant toute propagation ;
- `maskGitUrl(url)` masque les identifiants d'une URL destinée aux logs ou à un libellé affiché
  (le champ `source` renvoyé par `/api/config` est masqué à ce titre).

> **Règle à respecter pour toute évolution :** un message issu d'une commande Git ne doit jamais
> être journalisé ni renvoyé au client sans passer par ces fonctions. Côté serveur, les commandes
> Git de `server.js` passent par le wrapper `gitExec()` qui applique `redactGitError()`.

### Points d'entrée API ajoutés

| Méthode | Route | Rôle |
|---|---|---|
| `POST` | `/api/auth/login` | Ouvre une session (jeton ou identifiant/mot de passe) |
| `GET` | `/api/auth/session` | État de la session courante |
| `POST` | `/api/auth/logout` | Ferme la session |
| `GET` | `/api/git/providers` | Forges déclarées par l'administrateur |
| `GET` | `/api/git/tree` | Racines, ou enfants d'un groupe (`?group=`) |
| `GET` | `/api/git/search` | Recherche récursive de projets (`?q=`) |
| `GET` | `/api/git/branches` | Branches d'un projet |
| `GET` | `/api/git/project-state` | Projet déjà en cours ? sur quelle base ? (sans clonage) |
| `POST` | `/api/git/open` | Ouvre le workspace (lecture seule) et renvoie manifeste + valeurs |
| `POST` | `/api/git/resync` | Reconstruit la branche de travail sur une autre branche source, et le fait savoir aux participants |
| `POST` | `/api/git/workspace/delete` | Supprime les copies de travail serveur du projet ; la forge n'est pas touchée |
| `POST` | `/api/git/setup` | Prépare `.formatter.yml` : commit **local**, aucun push |
| `POST` | `/api/git/settings` | Modifie `.formatter.yml` d'un projet initialisé : commit **local**, aucun push |
| `POST` | `/api/git/diff` | Aperçu des modifications, sans commit |
| `POST` | `/api/git/push` | Commit + push sur la branche de travail (la crée si besoin) |
| `GET` | `/api/rt/events` | Flux SSE : présence, verrous, brouillon partagé, publications, resynchronisation, rechargement du schéma, suppression de la copie |
| `POST` | `/api/rt/lock` · `/api/rt/unlock` | Verrouillage et libération d'un champ |
| `POST` | `/api/rt/value` | Diffusion de la valeur d'un champ hors protocole de verrou (cases à cocher) |
| `POST` | `/api/rt/document` | Publication du brouillon partagé (document complet, structure incluse) |
| `POST` | `/api/rt/schema-reload` | Annonce le rechargement du schéma : les autres participants reconstruisent leur formulaire (cf. [Recharger le schéma](#recharger-le-schéma)) |

> **Limite connue :** pour un schéma multi-documents (onglets YAML), la publication porte sur
> l'onglet actif, comme la synchronisation Git historique.

---

## 📦 Formats de schéma supportés

### YAML (`.yaml` / `.yml`)

```yaml
title: "Mon Application"
description: "Configurez votre déploiement"
fields:
  - name: app_name
    label: "Nom"
    type: string
    default: "my-app"
    required: true

  - name: replicas
    label: "Réplicas"
    type: integer
    default: 3

  - name: enable_ssl
    label: "Activer SSL"
    type: boolean
    default: false

  - name: environment
    label: "Environnement"
    type: select
    options: [dev, staging, prod]
    default: dev

  - name: hosts
    label: "Hôtes"
    type: object
    dynamicKeys: true
    keyLabel: "Nom de l'hôte"
    description: "Chaque entrée crée une clé dynamique dans l'objet final."
    fields:
      - name: ip
        label: "Adresse IP"
        type: string
      - name: role
        label: "Rôle"
        type: string
        default: worker
```

Avec `dynamicKeys: true`, le champ `object` n'est plus limité à des sous-propriétés connues à l'avance. L'utilisateur ajoute autant d'entrées qu'il veut, saisit la clé de chaque objet, puis remplit un sous-formulaire pour la valeur associée.

Exemple de sortie générée:

```yaml
hosts:
  vm1:
    ip: 10.0.0.10
    role: control-plane
  vm2:
    ip: 10.0.0.11
    role: worker
```

### Référencement de variables dans un schéma YAML/JSON

```yaml
fields:
  - name: subnets
    label: "Subnets"
    type: array
    itemType: string
    default: [a, b, c]

  - name: subnet_name
    label: "Subnet sélectionné"
    type: select
    optionsFrom: /subnets
```

### Récupération dynamique d'options depuis une URL (`optionsUrl`)

Permet de charger dynamiquement la liste d'options depuis une URL HTTP(S) externe (effectué via une requête GET).
L'application intègre un bouton de rafraîchissement forcé (icône tournante) à côté du champ pour court-circuiter le cache client (qui a une durée de vie par défaut de 5 minutes).

```yaml
fields:
  - name: subnets_from_url
    label: "Sélection de sous-réseau"
    type: select
    optionsUrl:
      url: "https://api.mon-infra.com/subnets"
      ignoreSsl: true              # Optionnel, contourne la vérification SSL
      path: "project.all.subnets"  # Optionnel, notation pointée pour cibler un tableau sous un objet complexe
      auth:                        # Optionnel, Basic ou Bearer auth
        # Exemple avec Bearer Auth :
        type: "bearer"
        token: "mon-token-statique"
        # Pour une sécurité accrue orientée Kubernetes (Secret/EnvVar) :
        # tokenEnv: "MON_TOKEN_ENV_VAR"
        # tokenFile: "/secrets/mon-token/token"

        # OU Exemple avec Basic Auth :
        # type: "basic"
        # username: "mon-utilisateur"
        # password: "mon-mot-de-passe-statique"
        # Pour une sécurité accrue orientée Kubernetes (Secret/EnvVar) :
        # passwordEnv: "MON_PASSWORD_ENV_VAR"
        # passwordFile: "/secrets/mon-password/password"
```

### Sélection multiple avec cases à cocher (Checklists)

Si la variable de destination du formulaire (le champ qui porte `optionsFrom` ou `optionsUrl`) est déclarée avec le type `array` (au lieu de `select` ou `string`), l'application génère automatiquement une **checklist** sous forme de cases à cocher multiples.
- **Support des longues listes** : Les éléments sont présentés dans un bloc de hauteur maximale (`200px`) avec défilement vertical pour préserver la lisibilité de la page.
- **Barre de recherche intégrée** : Un champ de texte permet de filtrer en temps réel les choix par mot-clé (insensible à la casse).

```yaml
fields:
  - name: subnets
    label: "Sous-réseaux"
    type: array
    itemType: string
    optionsUrl: "https://api.mon-infra.com/subnets" # Rendu en checklist avec recherche
```

### Multi-documents YAML (onglets)

```yaml
# formatter_name: Frontend
title: "Frontend Config"
fields:
  - name: port
    type: integer
    default: 3000
---
# formatter_name: Backend
title: "Backend Config"
fields:
  - name: db_host
    type: string
    default: "localhost"
```

### Terraform (`.tf`)

```hcl
variable "app_name" {
  description = "Nom de l'application"
  type        = string
  default     = "my-app"
}

variable "replica_count" {
  description = "Nombre de réplicas"
  type        = number
  default     = 3
}

variable "tags" {
  description = "Labels"
  type        = map(string)
  default     = {}
}
```

#### Annotations Terraform supportées

- `@ignore` dans la description d'une variable Terraform exclut totalement la variable du formulaire généré.
- `@optionsFrom(<target> = <source>)` permet de lier un champ de type `select` à des valeurs provenant d'une autre propriété du schéma.
  - `<source>` peut être un chemin absolu commençant par `/` ou un chemin relatif avec `..`.
  - `<target>` peut cibler un sous-champ au sein d'un objet complexe.
- @optionsUrl(<target> = <source_url_or_json>)` permet de charger dynamiquement des options depuis une URL HTTP(S) externe.
  - `<source_url_or_json>` peut être une simple URL ou un objet JSON complet (avec paramètres `auth`, `ignoreSsl`, `path`).
- `@condition(<expression>)` permet de définir une condition de visibilité pour la variable. La variable ne s'affiche et son contenu n'est généré que si l'expression est vraie.
  - `@condition(<target> = <expression>)` permet de cibler un sous-champ au sein d'un objet complexe.

> Pour les schémas YAML/JSON, utilisez directement la propriété `optionsFrom`, `optionsUrl` ou `condition` au niveau du champ.

Exemples :

```hcl
variable "subnet_name" {
  description = "Nom du subnet. @optionsFrom(subnet_name = /subnets)"
  type        = string
}

# Exemple simple d'optionsUrl avec une chaîne de caractères (URL directe en simple quotes) :
variable "app_environment" {
  type        = string
  description = "Environnement cible. @optionsUrl(app_environment = 'https://api.mon-infra.com/environments')"
}

# Exemple complexe avec objet JSON (utilisation recommandée des simples quotes pour éviter d'échapper les guillemets) :
variable "target_network" {
  type        = string
  description = "Réseau cible. @optionsUrl(target_network = {'url': 'https://api.mon-infra.com/networks', 'path': 'project.all.networks', 'ignoreSsl': true, 'auth': {'type': 'basic', 'username': 'admin', 'passwordEnv': 'MY_NETWORKS_PASSWORD'}})"
}

# (Optionnel) Il reste possible d'utiliser des guillemets doubles en les échappant :
# description = "Réseau cible. @optionsUrl(target_network = {\"url\": \"https://api.mon-infra.com/networks\"})"


variable "internal_token" {
  description = "Champ interne ignoré par le générateur. @ignore"
  type        = string
  default     = "hidden"
}
```

### Types de champs supportés

| Type | Rendu | Notes |
|---|---|---|
| `string` | Champ texte | Supporte la validation par expression régulière (`validation.regex`). |
| `integer` / `number` | Champ numérique | Step=1 pour integer, step=any pour number. La notation scientifique (`1e2`, `1E+2`) est refusée à la saisie : seules les valeurs décimales sont acceptées. |
| `boolean` | Toggle switch | Rendu sous forme de bouton à bascule. |
| `select` | Liste déroulante | Requiert `options` (ou extrait des blocs de validation Terraform). |
| `object` | Carte imbriquée | Permet des sous-champs récursifs via la propriété `fields`. |
| `array` | Liste dynamique | Supporte `itemType`. Si `itemType: object`, requiert la propriété `fields`. |
| `object` avec `dynamicKeys: true` | Carte d'objets à clés libres | Chaque entrée affiche une clé éditable suivie d'un sous-formulaire `fields`. |

---

### 📋 Structure détaillée du Schéma (YAML / JSON)

Un schéma de configuration valide est constitué d'un objet racine contenant les métadonnées globales, suivi d'une liste de définitions de champs.

#### Structure racine

| Propriété | Type | Description |
| :--- | :--- | :--- |
| `title` | `string` | Le titre principal affiché en haut du formulaire. |
| `description` | `string` | Un texte explicatif affiché sous le titre (supporte le HTML basique). |
| `outputs` | `array` | Optionnel. Les fichiers que ce schéma produit : chemin, format et gabarit de chacun (voir ci-dessous). |
| `fields` | `array` | Liste des définitions de champs composant le formulaire. |

> [!IMPORTANT]
> La clé est `outputs`, **au pluriel**. `output` au singulier — le nom qu'elle portait dans un
> `.formatter.yml` de version 1 — n'est pas lu : le schéma paraît complet mais aucun gabarit
> n'est appliqué, et l'aperçu montre les valeurs brutes du formulaire au lieu du fichier
> transformé. L'application le signale dans sa bannière d'avertissements.
>
> Même chose pour `outputTemplate` et `outputFormat` à la racine, qui ne sont **plus lus** :
> déplacez le gabarit et le format dans une entrée de `outputs`.

---

#### 📤 Les fichiers produits (`outputs`)

Un schéma déclare lui-même où va ce qu'il génère — et il peut produire **plusieurs
fichiers depuis un seul formulaire**, chacun avec son format et sa propre
transformation. La question « dans quel fichier écrire ? » n'est alors plus posée à
l'utilisateur, ni à l'initialisation d'un projet Git, ni dans ses paramètres.

| Propriété | Type | Description |
| :--- | :--- | :--- |
| `path` | `string` | Chemin du fichier, relatif à la racine du dépôt. Les répertoires manquants sont créés. **Interpolable** : `apps/${app_name}/${environment}/values.yaml`. Requis dès que le schéma déclare plus d'une sortie. |
| `format` | `string` | `yaml`, `json` ou `hcl`. Par défaut, déduit de l'extension de `path` (`.json` ➜ json, `.tf`/`.tfvars`/`.hcl` ➜ hcl, sinon yaml). |
| `template` | `object` | Optionnel. Gabarit de transformation appliqué aux valeurs du formulaire (voir *Moteur d'abstraction*). Absent : le fichier reprend les valeurs telles quelles. |
| `when` | `string` \| `boolean` | Optionnel. Le fichier n'est généré que si l'expression est vraie. Sinon il n'est pas écrit — et il est **retiré du dépôt** s'il y avait été publié auparavant. |
| `keepEmpty` | `boolean` | Optionnel, `false` par défaut. Conserve les clés dont la valeur est vide dans ce fichier. |
| `id` | `string` | Optionnel. Clé stable de la sortie (`output-1`, `output-2`… par défaut). Sert au suivi des fichiers écrits, aux messages d'erreur et au paramètre `output` de `/api/format`. |
| `name` | `string` | Optionnel. Libellé de l'onglet d'aperçu. Par défaut, le nom du fichier. |

```yaml
title: "Déploiement applicatif"

outputs:
  - id: deployment
    name: "Deployment"
    path: "apps/${app_name}/${environment}/deployment.yaml"
    template:
      apiVersion: "apps/v1"
      kind: "Deployment"
      metadata:
        name: "${app_name}"
      spec:
        replicas: "${replicas}"

  - id: terraform
    name: "Variables Terraform"
    path: "apps/${app_name}/${environment}/terraform.tfvars"
    format: "hcl"
    template:
      app_name: "${app_name}"
      replicas: "${replicas}"

  # Réservé à la production : ailleurs, le fichier n'est pas écrit.
  - id: alerting
    path: "apps/${app_name}/${environment}/alerts.yaml"
    when: "environment === 'prod'"
    template:
      groups:
        - name: "${app_name}-availability"

fields:
  - name: app_name
    type: "string"
    required: true
  - name: environment
    type: "select"
    options: ["staging", "prod"]
  - name: replicas
    type: "integer"
    default: 2
```

Dans l'interface, chaque sortie a son **onglet d'aperçu**, qui affiche le chemin résolu
et le format. Les boutons `YAML / JSON / HCL` et la case **Valeurs vides** ne s'affichent
que pour un schéma qui ne déclare aucune sortie : sinon, c'est le schéma qui en décide,
fichier par fichier. Un exemple complet est fourni dans
[`examples/multi-outputs-schema.yaml`](examples/multi-outputs-schema.yaml).

**Ce qui part et ce qui ne part pas se lit dans la liste.** Les fichiers qu'aucune valeur
ne produit — condition `when` non remplie — sont regroupés derrière un séparateur nommé
(`N fichiers non générés`), après ceux qui seront écrits ; en mode visuel, la liste
déroulante les sépare en deux groupes. Ouvrir l'un d'eux n'affiche pas de contenu mais un
message : la condition telle que le schéma l'écrit, et ce que cela change à la publication
(le fichier n'est pas écrit, et il est retiré du dépôt s'il y avait été publié). Un fichier
dont le chemin interpolé n'est pas exploitable est signalé de la même façon, en rouge.

> [!TIP]
> **Chemins qui suivent les valeurs.** Un `path` interpolé se déplace quand la valeur
> dont il dépend change. La publication écrit alors le fichier à son nouvel emplacement
> et **retire l'ancien du dépôt** : le relevé des fichiers du dernier commit est tenu
> dans `.formatter.yml` (`outputs`), ce qui permet de ne jamais laisser d'orphelin.
> Tant qu'une interpolation ne donne rien (champ requis encore vide), l'aperçu de
> publication refuse de partir et dit quel fichier n'a pas de destination.

##### Schéma sans `outputs`

`outputs` est optionnel. Un schéma qui n'en déclare pas — c'est le cas d'un
`variables.tf` Terraform — produit un seul fichier, dont le format se choisit dans
l'interface et dont le chemin est demandé à l'ouverture du projet Git, comme
auparavant.

---

#### Propriétés d'un champ (`field`)

Chaque élément du tableau `fields` comporte les propriétés suivantes :

| Propriété | Type | Rendu / Usage | Description |
| :--- | :--- | :--- | :--- |
| `name` | `string` | **Requis** | Identifiant technique du champ (clé utilisée dans le document généré en sortie). |
| `type` | `string` | **Requis** | Type de donnée et de composant UI (`string`, `integer`, `number`, `boolean`, `select`, `object`, `array`). |
| `label` | `string` | Optionnel | Libellé convivial affiché à l'utilisateur. Par défaut, le `name` converti en Title Case (ex: `app_name` ➜ `Nom de l'application`). |
| `icon` | `string` | Optionnel | Classes Font Awesome Free affichées dans le formulaire et le mode graphique, par exemple `fa-solid fa-server`. Les ressources Font Awesome sont servies localement. |
| `description` | `string` | Optionnel | Description d'aide ou tooltip affiché sous le champ de saisie. |
| `required` | `boolean` | Optionnel | Rend le champ obligatoire (ajoute un astérisque rouge et bloque la validation). |
| `default` | `any` | Optionnel | Valeur par défaut préremplie dans le formulaire au chargement. |
| `options` | `array` | Requis si `select` | Liste d'options sous la forme simple `["dev", "prod"]` ou d'objets `[`{"value": "dev", "label": "Développement"}`]`. |
| `optionsFrom` | `string` | Optionnel | Chemin vers une autre valeur/collection existante dans le schéma (`/subnets`, `../add_volumes`). Utilisé pour remplir dynamiquement un `select`. |
| `itemType` | `string` | Requis si `array` | Type des éléments du tableau (`string`, `integer`, `number`, `boolean`, `object`). |
| `fields` | `array` | Requis si `object` (ou `array` d'objets) | Liste récursive des sous-champs composant la structure imbriquée. |
| `dynamicKeys` | `boolean` | Optionnel | Si `true`, l'objet est rendu comme une carte dont les clés sont ajoutées à la volée. |
| `keyLabel` | `string` | Optionnel | Libellé du champ utilisé pour saisir la clé d'un objet dynamique. |
| `validation` | `object` | Optionnel | Règles de validation. Supporté pour les champs de type `string` (voir ci-dessous). |
| `condition` | `string` | Optionnel | Expression JavaScript définissant la condition d'affichage du champ (ex: `enable_ssl == true`). Supporte les opérateurs logiques (`&&`, `||`, `!`) et les chemins relatifs (ex: `../enable_ssl`). |
| `min` | `number` | Optionnel | Limite minimale. Valide la longueur (pour `string`), la valeur numérique (pour `integer`/`number`), ou le nombre d'éléments/entrées (pour `array` et `object` dynamique). |
| `max` | `number` | Optionnel | Limite maximale. Valide la longueur (pour `string`), la valeur numérique (pour `integer`/`number`), ou le nombre d'éléments/entrées (pour `array` et `object` dynamique). |

Exemple d'icône définie directement dans le schéma :

```yaml
- name: database_host
  label: "Serveur de base de données"
  icon: "fa-solid fa-database"
  type: "string"
```

Les noms et styles (`fa-solid`, `fa-regular`, `fa-brands`) sont consultables sur [Font Awesome](https://fontawesome.com/search). L'application les charge depuis ses propres fichiers locaux.

---

#### 🔄 Gabarit de Sortie et Moteur d'abstraction (`outputs[].template`)

Par défaut, si une sortie ne porte pas de `template`, le fichier généré est calqué directement sur les valeurs brutes saisies dans le formulaire (Input = Output).

L'ajout d'un `template` à une sortie permet de **dissocier complètement** la structure des données d'entrée (le formulaire) du document final généré (l'Output). Le moteur de transformation traite le template de façon récursive pour interpoler les variables, évaluer les conditions et générer des boucles complexes. Chaque sortie a le sien : deux fichiers peuvent présenter les mêmes valeurs de deux façons différentes.

##### Directives supportées dans le gabarit

Les directives de transformation s'écrivent sous la forme de clés préfixées par `$` dans les objets du template :

| Directive | Type de valeur | Description |
| :--- | :--- | :--- |
| `$repeat` | `string` \| `number` | Spécifie le nombre de répétitions/itérations. Peut être un nombre brut (ex: `3`), un nom de champ (ex: `worker_count`), ou une expression d'évaluation (ex: `"${worker_count + 1}"`). |
| `$item` | `any` | **Requis avec `$repeat`**. Modèle d'objet (ou valeur simple) à instancier à chaque itération. |
| `$key` | `string` | **Optionnel avec `$repeat`**. Si fourni, l'itération génère un **objet/dictionnaire** au lieu d'un tableau. La clé de chaque propriété est évaluée dynamiquement selon ce template (ex: `vm-${_index + 1}`). |
| `$if` | `string` \| `boolean` | Condition d'inclusion ou de visibilité du bloc. L'expression est évaluée et le bloc n'est conservé que si le résultat est *truthy*. |
| `$then` | `any` | **Requis avec `$if`**. La valeur ou structure à injecter si la condition `$if` est vraie. |
| `$else` | `any` | **Optionnel avec `$if`**. La valeur ou structure à injecter si la condition `$if` est fausse. Si non spécifié, la clé parente est tout simplement omise de l'objet final. |
| `$value` | `string` | Évalue directement une expression JavaScript complexe et retourne sa valeur brute (pour des calculs ou affectations directes). |

##### Évaluation et Interpolation d'expressions (`${expr}`)

Toutes les chaînes de caractères contenant `${...}` sont interpolées dynamiquement en tant qu'expressions JavaScript dans le contexte des données du formulaire :
- **Accès direct aux champs** : `${env}`, `${project_name}`
- **Accès imbriqué (dot notation)** : `${disque_supplementaire.taille_go}`
- **Opérations arithmétiques** : `${worker_count * vm_cpu}`
- **Opérateurs ternaires** : `${_index === 0 ? 'primary' : 'worker'}`

> [!TIP]
> **Préservation des types** : Si la chaîne de caractères entière est constituée d'une seule expression (ex: `"${worker_count}"`), le type natif (nombre, booléen, etc.) est conservé dans le document final généré au lieu d'être converti en chaîne de caractères.

##### Variables de boucle spéciales (dans `$repeat`)

Au sein du bloc `$item` (et de la clé `$key`), deux variables de boucle sont injectées dans le contexte d'évaluation :
- `_index` : Index 0-based de l'itération courante (0, 1, 2...).
- `_count` : Nombre total d'itérations programmées dans la boucle.

##### Exemple de schéma avec un gabarit

```yaml
title: "Cluster Virtuel"

outputs:
  - id: cluster
    path: "infra/${env}/${project_name}.yaml"
    template:
      cluster_name: "${env}-${project_name}"

      # Génération d'une liste (tableau) de serveurs
      vms:
        $repeat: worker_count
        $item:
          name: "${env}-${project_name}-vm${_index + 1}"
          role: "${_index === 0 ? 'primary' : 'worker'}"
          cpu: "${vm_cpu}"

          # Bloc inclus conditionnellement si disque_supplementaire n'est pas vide
          extra_disk:
            $if: disque_supplementaire
            $then:
              size_gb: "${disque_supplementaire.taille_go}"
              type: "${disque_supplementaire.type_disque}"

      # Génération d'une map (dictionnaire) dynamique via $key
      vms_by_key:
        $repeat: worker_count
        $key: "vm-${_index + 1}"
        $item:
          role: "${_index === 0 ? 'primary' : 'replica'}"

      # Calculs globaux
      metrics:
        total_cpu: "${worker_count * vm_cpu}"
```

---

#### 🔀 Champs conditionnés (Conditions de visibilité)

Il est possible de masquer des champs du formulaire et de les exclure totalement du document de sortie (JSON, YAML ou HCL/tfvars) selon une condition logique.

##### Expressions supportées
Les conditions sont des expressions JavaScript évaluées dynamiquement. Vous pouvez utiliser :
- Des opérateurs de comparaison (`==`, `!=`, `<`, `>`, `===`, etc.).
- Des opérateurs logiques pour chaîner des conditions : `&&` (ET), `||` (OU), `!` (NON).
- Des parenthèses `( )` pour définir des priorités d'évaluation.

##### Chemins relatifs (Navigation dans la configuration)
Si un champ est imbriqué dans un objet ou un tableau, vous pouvez faire référence à d'autres champs à l'aide de chemins relatifs ou absolus :
- `enable_ssl` ou `./enable_ssl` : fait référence à un champ frère (au même niveau).
- `../enable_ssl` : monte d'un niveau (parent) pour trouver `enable_ssl`.
- `../../env` : monte de deux niveaux.
- `/env` : cible le champ `env` situé à la racine du schéma.

##### Exemple YAML :
```yaml
fields:
  - name: env
    type: select
    options: [dev, prod]
    default: dev
  - name: enable_ssl
    type: boolean
    default: false
  - name: ssl_config
    type: object
    fields:
      - name: port
        type: integer
        default: 443
        condition: "../enable_ssl == true"
      - name: cert_secret
        type: string
        condition: "../enable_ssl == true && ../../env == 'prod'"
```

##### Exemple Terraform HCL :
```hcl
variable "env" {
  type    = string
  default = "dev"
}

variable "database" {
  type = object({
    use_ssl  = bool
    ssl_port = number
  })
  description = "Config DB. @condition(ssl_port = use_ssl == true && ../env == 'prod')"
}
```

---

#### Validation de format (Expressions régulières / Regex)

La validation s'applique aux champs de type `string` grâce à l'objet `validation` :

```yaml
fields:
  - name: email
    label: "Adresse Email"
    type: string
    required: true
    validation:
      regex: "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$"
      message: "Veuillez entrer une adresse email valide."
```

| Propriété | Type | Description |
| :--- | :--- | :--- |
| `regex` | `string` | **Requis** | Le motif regex de validation (ex: `^[a-z0-9-]+$`). Attention à doubler les antislashs en YAML/JSON (`\\`). |
| `message` | `string` | Optionnel | Le message d'erreur affiché en rouge sous le champ lorsque la regex échoue. |

---

#### Validation de valeur, longueur et quantité (`min` / `max`)

Il est possible de contraindre les valeurs saisies, la longueur du texte ou le nombre d'éléments/options à l'aide des propriétés `min` et `max` :

| Type de champ | Rôle de `min` | Rôle de `max` | Comportement UI / Validation |
| :--- | :--- | :--- | :--- |
| `string` | Longueur minimale du texte | Longueur maximale du texte | Une erreur s'affiche si le texte est trop court. L'attribut HTML `maxlength` empêche physiquement de saisir un texte dépassant `max`. |
| `integer` / `number` | Valeur numérique minimale | Valeur numérique maximale | La valeur saisie est automatiquement limitée (clamped) dans l'intervalle défini lors de la saisie ou de la perte de focus. Les caractères d'exposant (`e`, `E`, `+`) sont bloqués à la frappe et au collage, et toute valeur exponentielle injectée est réécrite en décimal (`1e2` → `100`). |
| `array` (liste) | Nombre minimum d'éléments | Nombre maximum d'éléments | Une erreur s'affiche si le nombre d'éléments est inférieur à `min`. Le bouton "Ajouter un élément" est désactivé et les duplications sont bloquées une fois la limite `max` atteinte. |
| `array` (checklist) | Nombre minimum d'options cochées | Nombre maximum d'options cochées | Une erreur s'affiche si trop peu de cases sont cochées. Les cases non cochées sont désactivées pour empêcher de dépasser `max`. |
| `object` (clé dynamique) | Nombre minimum d'entrées | Nombre maximum d'entrées | Une erreur s'affiche si le nombre d'entrées est inférieur à `min`. Le bouton "Ajouter une entrée" est désactivé une fois la limite `max` atteinte. |

##### Exemple YAML :
```yaml
fields:
  - name: replica_count
    label: "Nombre d'instances"
    type: integer
    min: 1
    max: 5
    default: 3

  - name: environment_variables
    label: "Variables d'environnement"
    type: array
    itemType: object
    min: 2
    max: 4
    fields:
      - name: name
        type: string
        required: true
      - name: value
        type: string
        required: true
```

---

## ☸️ Déploiement Kubernetes

### Option 1 : Helm Chart (recommandé)

La configuration se définit sous la racine `app` dans le fichier `values.yaml` (ou via `--set app.configs[...]`).

#### Exemples de configurations (dans `values.yaml`)

**Mode Mono-Configuration (Inline par défaut) :**
```yaml
app:
  port: 3000
  configs:
    - id: default
      name: "Configuration principale"
      source: inline
      inline:
        schema: |
          title: "Mon Application"
          description: "Remplissez le formulaire pour générer votre configuration."
          fields:
            - name: app_name
              label: "Nom de l'application"
              type: string
              default: "my-app"
              required: true
```

**Mode Multi-Configurations (Inline + Git) :**
```yaml
app:
  port: 3000
  configs:
    - id: web-app
      name: "Frontend Config"
      source: inline
      inline:
        schema: |
          title: "Frontend Schema"
          fields:
            - name: front_port
              type: integer
              default: 80
    - id: db-app
      name: "Database (Git)"
      source: git
      git:
        repoUrl: "https://github.com/my-org/db-repo.git"
        branch: "main"
        configPath: "variables.tf"
        token: "ghp_xxxxxx"
```

**Mode Répertoire (scan de dossier monté) :**
```yaml
app:
  port: 3000
  configsDir: "/app/config"
# Vous pouvez alors monter votre ConfigMap/Secret contenant vos schémas dans /app/config.
```

#### Activer la couche projets Git (`app.gitProviders`)

Déclarez vos forges directement dans les values : le chart crée le ConfigMap, le monte,
et renseigne toutes les variables d'environnement de la couche projets.

```yaml
app:
  gitProviders:
    enabled: true
    providers:
      - id: gitlab-interne
        name: GitLab Interne
        type: gitlab
        baseUrl: https://gitlab.example.com
        # Passez à false si le grant OAuth password est désactivé ou la 2FA imposée :
        # la connexion se fera alors uniquement par jeton personnel.
        allowPasswordLogin: true
        roots:
          - group:1234
          - { type: group, id: plateforme/applications }
          - { type: project, id: infra/socle-k8s, name: Socle K8s }
```

**Clé de session** — `SESSION_SECRET` n'a pas à être fournie. Par défaut le chart
génère une clé aléatoire de 48 caractères à la première installation, la stocke dans
le Secret `<release>-session`, puis **la relit à chaque `helm upgrade`** pour ne pas
invalider les sessions Git en cours.

Trois modes sont disponibles :

```yaml
app:
  gitProviders:
    session:
      secret: ""                    # (défaut) généré par le chart, stable entre upgrades
      # secret: "ma-cle-explicite"  # valeur imposée, stockée dans le Secret du chart
      # existingSecret:             # Secret que vous gérez vous-même (prioritaire)
      #   name: formatter-session
      #   key: SESSION_SECRET
```

> ⚠️ **En GitOps** (ArgoCD, Flux), le chart est rendu **hors du cluster** : la relecture
> du Secret existant est impossible et une nouvelle clé serait générée à chaque
> synchronisation, déconnectant les utilisateurs. Dans ce cas, utilisez `existingSecret`
> (ou `secret`) plutôt que la génération automatique.

Pour une déclaration gérée hors du chart (ConfigMap existant, monté depuis un autre outil) :

```yaml
app:
  gitProviders:
    enabled: true
    existingConfigMap:
      name: mes-forges-gitlab
      key: providers.yml    # .yml/.yaml → YAML ; .json → JSON
```

Dans ce mode, le chart ne voit pas les changements du ConfigMap : après modification,
relancez les pods (`kubectl rollout restart deploy/<release>-formatter`).

#### Exemples de commandes d'installation

```bash
# Installer avec les valeurs par défaut (schéma exemple inline)
helm install my-form ./helm

# Mode répertoire — scanner un ConfigMap existant contenant plusieurs schémas
helm install my-form ./helm \
  --set app.configsDir="/app/config" \
  --set "extraVolumes[0].name=schemas-vol" \
  --set "extraVolumes[0].configMap.name=my-existing-schemas" \
  --set "extraVolumeMounts[0].name=schemas-vol" \
  --set "extraVolumeMounts[0].mountPath=/app/config"

# Avec Ingress
helm install my-form ./helm \
  --set ingress.enabled=true \
  --set ingress.className=nginx \
  --set "ingress.hosts[0].host=formatter.example.com" \
  --set "ingress.hosts[0].paths[0].path=/" \
  --set "ingress.hosts[0].paths[0].pathType=Prefix"

# Avec la couche projets Git (forge déclarée dans un fichier de values dédié)
helm install my-form ./helm -f my-providers.yaml

# Ou en ligne de commande, pour une forge et une racine unique
helm install my-form ./helm \
  --set app.gitProviders.enabled=true \
  --set "app.gitProviders.providers[0].id=gitlab-interne" \
  --set "app.gitProviders.providers[0].name=GitLab Interne" \
  --set "app.gitProviders.providers[0].baseUrl=https://gitlab.example.com" \
  --set "app.gitProviders.providers[0].roots[0]=group:1234"
```

#### Paramètres Helm

| Paramètre | Description | Défaut |
|---|---|---|
| `replicaCount` | Nombre de réplicas | `1` |
| `image.repository` | Image Docker | `ghcr.io/ookami-git/formatter` |
| `image.tag` | Tag de l'image | `appVersion` du chart |
| `app.port` | Port d'écoute du serveur Node.js | `3000` |
| `app.configsDir` | Répertoire à scanner pour charger plusieurs configurations | `""` |
| `app.configs` | Liste des configurations gérées par l'application | (1 configuration inline par défaut) |
| `app.configs[].id` | ID unique de la configuration (utilisé dans l'URL) | `default` |
| `app.configs[].name` | Nom de la configuration affiché dans le sélecteur de l'interface | `Configuration principale` |
| `app.configs[].source` | Type de source : `inline` \| `configmap` \| `secret` \| `url` \| `git` | `inline` |
| `app.configs[].inline.schema` | Schéma YAML défini en ligne (si `source: inline`) | Schéma exemple |
| `app.configs[].configmap.name` | Nom du ConfigMap existant (si `source: configmap`) | `""` |
| `app.configs[].configmap.key` | Clé du fichier schéma dans le ConfigMap | `schema.yaml` |
| `app.configs[].secret.name` | Nom du Secret existant (si `source: secret`) | `""` |
| `app.configs[].secret.key` | Clé du fichier schéma dans le Secret | `schema.yaml` |
| `app.configs[].url.address` | URL HTTP/HTTPS du fichier de schéma (si `source: url`) | `""` |
| `app.configs[].url.ignoreSsl` | Ignorer la vérification SSL (si `source: url`) | `false` |
| `app.configs[].git.repoUrl` | URL du dépôt Git (si `source: git`) | `""` |
| `app.configs[].git.branch` | Branche Git à cloner | `main` |
| `app.configs[].git.configPath` | Chemin du fichier dans le dépôt Git | `variables.tf` |
| `app.configs[].git.token` | Token Git (crée un Secret automatiquement) | `""` |
| `app.configs[].git.existingTokenSecret` | Secret existant contenant `GIT_TOKEN` | `""` |
| `app.gitProviders.enabled` | Activer la couche projets Git | `false` |
| `app.gitProviders.providers` | Déclaration des forges et de leurs racines (rendue dans un ConfigMap) | `[]` |
| `app.gitProviders.existingConfigMap.name` | ConfigMap existant portant la déclaration | `""` |
| `app.gitProviders.existingConfigMap.key` | Clé du fichier dans ce ConfigMap | `providers.yml` |
| `app.gitProviders.session.secret` | Clé de chiffrement des sessions. Vide → générée par le chart et réutilisée aux upgrades | `""` |
| `app.gitProviders.session.existingSecret.name` | Secret existant portant la clé (prioritaire) | `""` |
| `app.gitProviders.session.existingSecret.key` | Clé dans ce Secret | `SESSION_SECRET` |
| `app.gitProviders.session.ttlHours` | Durée de vie d'une session Git (heures) | `8` |
| `app.gitProviders.session.cookieSecure` | Attribut `Secure` du cookie : `auto` \| `true` \| `false` | `auto` |
| `app.gitProviders.workBranch` | Branche de travail recevant les éditions | `formatter` |
| `app.gitProviders.manifestPath` | Nom du fichier de configuration projet | `.formatter.yml` |
| `app.gitProviders.lockTtlMs` | Expiration d'un verrou de champ abandonné (ms) | `120000` |
| `app.gitProviders.draftTtlMs` | Conservation d'un brouillon partagé après le départ du dernier participant (ms) | `1800000` |
| `app.gitProviders.gitTimeoutMs` | Délai maximal d'une commande Git (ms) | `120000` |
| `app.gitProviders.httpTimeoutMs` | Délai maximal des appels à l'API de la forge (ms) | `30000` |
| `extraEnv` | Variables d'environnement supplémentaires (format env K8s) | `[]` |
| `extraVolumes` | Volumes supplémentaires | `[]` |
| `extraVolumeMounts` | Montages supplémentaires | `[]` |
| `service.type` | Type de service K8s | `ClusterIP` |
| `service.port` | Port du service | `80` |
| `ingress.enabled` | Activer l'Ingress | `false` |
| `ingress.className` | Classe Ingress | `""` |
| `resources.limits.cpu` | Limite CPU | `200m` |
| `resources.limits.memory` | Limite mémoire | `256Mi` |

### Option 2 : Manifestes YAML bruts

Le fichier `k8s/deployment.yaml` contient un déploiement complet (ConfigMap + Deployment + Service) prêt à l'emploi :

```bash
kubectl apply -f k8s/deployment.yaml
```

Pour accéder au service :

```bash
# Port-forward local
kubectl port-forward svc/formatter-service 3000:80

# Ou via NodePort
kubectl patch svc formatter-service -p '{"spec":{"type":"NodePort"}}'
```

---

## 🔄 CI/CD — GitHub Actions

Le workflow `.github/workflows/docker-publish.yml` valide que l'image Docker peut être construite sur chaque Pull Request. La publication est réalisée une seule fois par le workflow de release, lorsqu'une nouvelle version SemVer est créée.

| Événement | Action |
|---|---|
| Pull Request vers `main` | Build Docker de validation AMD64, sans push |
| Merge d'un `feat:` ou `fix:` | Release et unique build multi-arch ; tags `X.Y.Z`, `X.Y`, `X`, `latest` |
| Merge d'un `chore:` ou `docs:` | Tests uniquement, aucune publication |

L'image est publiée sur **GitHub Container Registry** : `ghcr.io/<owner>/formatter`

### Première utilisation

Aucune configuration de secrets n'est nécessaire — le workflow utilise `GITHUB_TOKEN` qui est automatiquement fourni par GitHub Actions avec les permissions `packages: write`.

### Releases SemVer et chart OCI

Une release est créée automatiquement uniquement après une fusion sur `main`. Les commits suivent la convention Conventional Commits : `fix:` publie un patch, `feat:` une version mineure et `feat!:` (ou un footer `BREAKING CHANGE`) une version majeure.

La release synchronise `package.json` et `helm/Chart.yaml` (`version` et `appVersion`), crée le tag `vX.Y.Z`, puis publie dans la même exécution :

- l'image Docker `ghcr.io/<owner>/formatter:X.Y.Z` ;
- la chart OCI `oci://ghcr.io/<owner>/charts/formatter:X.Y.Z`.

Les Pull Requests ne publient aucune version : elles exécutent les tests et construisent l'image pour valider le changement. La chart publiée garde ainsi toujours l'image Docker de la même version par défaut.

En cas de reprise d'une release déjà taguée, le workflow **Publish release artifacts** peut aussi être lancé manuellement depuis l'onglet *Actions* en indiquant la version sans le préfixe `v` (par exemple `1.1.0`).

```bash
helm install my-formatter oci://ghcr.io/<owner>/charts/formatter --version 1.2.3
```

---

## 🔌 API REST de formatage

L'application expose une API REST permettant de formater des données brutes en utilisant soit un schéma fourni en direct, soit une configuration préconfigurée sur le serveur.

### Formater des données (`POST /api/format`)

Permet de formater des données brutes du formulaire. Les paramètres peuvent être passés soit en Query String dans l'URL (pratique pour l'intégration programmatique), soit dans le corps de la requête.

**En-tête de requête :**
- `Content-Type: application/json`

**Paramètres Query String ou corps JSON :**

| Propriété | Type | Description |
|---|---|---|
| `config` ou `configId` | `string` | *(Optionnel)* ID de la configuration préconfigurée sur le serveur (ex: `"schema"`). |
| `schema` | `object` ou `string` | *(Optionnel, corps uniquement)* Schéma brut au format JSON ou YAML (string). Utilisé si aucun `config` n'est fourni. |
| `output` | `string` | *(Optionnel)* Sortie voulue du schéma : son `id`, ou son rang à partir de 1. Par défaut, la première. Une sortie inconnue répond `404` avec la liste des identifiants déclarés ; une sortie dont la condition `when` n'est pas remplie répond `409`. |
| `format` | `string` | *(Optionnel)* Force le format (`"yaml"`, `"json"`, `"hcl"` / `"tfvars"`), à la place de celui que la sortie déclare. |
| `keepEmpty` | `boolean` | *(Optionnel)* Si `true` (ou `"true"` en query), conserve les valeurs vides, à la place de ce que la sortie déclare. |

Le gabarit appliqué est celui de la sortie visée (`outputs[].template`). Pour un schéma
multi-documents, `output` désigne aussi le document auquel les valeurs envoyées appartiennent.

**Données du formulaire (Input) :**
- Les variables d'entrée peuvent être enveloppées dans une propriété `input`, `data` ou `formData` dans le corps JSON.
- **Alternative (Recommandée) :** Si aucune de ces propriétés enveloppes n'est présente, le corps JSON est traité **directement à sa racine** comme le dictionnaire de valeurs du formulaire (les propriétés comme `config`, `schema`, etc. sont ignorées automatiquement).
- **Fusion automatique des valeurs par défaut :** L'API extrait automatiquement toutes les valeurs par défaut définies dans le schéma (y compris les objets complexes imbriqués) et les fusionne récursivement (deep merge) avec les valeurs fournies en entrée. Les valeurs manquantes sont ainsi pré-remplies selon les valeurs par défaut du schéma.

#### Exemple 1 : Appel avec paramètres en Query String et JSON à la racine
**Requête :**
`POST http://localhost:3000/api/format?config=schema&format=yaml`

**Corps (JSON) :**
```json
{
  "appName": "mon-app",
  "replicaCount": 3,
  "enableIngress": false
}
```

**Réponse (MIME `text/yaml`) :**
```yaml
appName: mon-app
replicaCount: 3
port: 8080
environment: production
imageTag: latest
enableIngress: false
resources:
  cpuLimit: 500m
  memoryLimit: 512Mi
```

#### Exemple 2 : Appel avec enveloppe JSON complète dans le corps
**Requête :**
`POST http://localhost:3000/api/format`

**Corps (JSON) :**
```json
{
  "schema": {
    "outputs": [
      {
        "id": "cluster",
        "path": "clusters/${env}/${name}.json",
        "format": "json",
        "template": {
          "cluster": "${env}-${name}",
          "replicas": "${count}"
        }
      }
    ]
  },
  "input": {
    "env": "prod",
    "name": "api",
    "count": 2
  },
  "output": "cluster"
}
```

**Réponse (MIME `application/json`) :**
```json
{
  "cluster": "prod-api",
  "replicas": 2
}
```

#### Exemple de réponse en cas d'erreur (Code HTTP `400` ou `500`)
```json
{
  "error": "Configuration 'invalide' non trouvée."
}
```

### Récupérer la structure du formulaire (`GET /api/form`)

Permet de récupérer la structure de description pure d'un formulaire sous forme de JSON (contenant les métadonnées de titre, de description, et la liste des définitions de champs `fields`), en éliminant tout ce qui décrit les fichiers produits — chemins, formats et gabarits de transformation (`outputs`).

**Paramètres Query String :**

| Propriété | Type | Description |
|---|---|---|
| `config` | `string` | *(Optionnel)* ID de la configuration à récupérer. Si non fourni, charge la configuration par défaut. |
| `branch` | `string` | *(Optionnel)* Pour les configurations Git, spécifie la branche à interroger. |
| `refresh` | `boolean` | *(Optionnel)* Si `true`, force la mise à jour (refresh) du dépôt Git de configuration. |

**Exemple de requête :**
`GET http://localhost:3000/api/form?config=default`

**Réponse (MIME `application/json`) :**
```json
{
  "title": "Configuration Déploiement Microservice",
  "description": "Un texte explicatif...",
  "fields": [
    {
      "name": "appName",
      "label": "Nom de l'application",
      "type": "string",
      "default": "mon-microservice",
      "required": true
    }
  ]
}
```

Si le schéma interrogé est un multi-document (multi-doc), l'API renvoie un tableau listant chaque onglet et la description du formulaire associée épurée :
```json
[
  {
    "tabName": "Configuration 1",
    "schema": {
      "title": "Configuration Déploiement Microservice",
      "fields": [...]
    }
  }
]
```

### Lister les schémas déclarés (`GET /api/configs`)

Renvoie la liste des schémas servis par l'instance **sans en charger aucun** : ni clonage du dépôt
de schémas, ni appel distant. C'est ce que consomme l'écran d'accueil pour proposer ses départs sans
projet déclaré.

**Réponse (MIME `application/json`) :**
```json
{
  "success": true,
  "configs": [
    { "id": "app-infra", "name": "Infrastructure", "description": "", "sourceType": "git" },
    { "id": "app-k8s", "name": "Kubernetes", "description": "", "sourceType": "local" }
  ]
}
```

Chaque `id` s'utilise directement dans une adresse d'édition : `/edit/graph/local/app-infra`.

---

## 📁 Structure du projet

```
formatter/
├── .github/workflows/
│   └── docker-publish.yml    # CI/CD → build & push Docker
├── examples/                 # Schémas de configuration d'exemple
│   ├── schema.yaml
│   ├── multidoc-schema.yaml
│   └── variables.tf
├── helm/                     # Helm Chart Kubernetes
│   ├── Chart.yaml
│   ├── values.yaml
│   └── templates/
│       ├── _helpers.tpl
│       ├── configmap.yaml
│       ├── configmap-providers.yaml  # Déclaration des forges (couche projets)
│       ├── secret.yaml
│       ├── secret-session.yaml       # SESSION_SECRET (généré si non fourni)
│       ├── deployment.yaml
│       ├── ingress.yaml
│       ├── service.yaml
│       └── NOTES.txt
├── k8s/
│   └── deployment.yaml       # Manifestes K8s bruts (alternative à Helm)
├── lib/
│   ├── parser.js             # Parseur Terraform HCL
│   ├── env-file.js           # Chargement du .env local (hors Docker)
│   ├── configs.js            # Schémas déclarés par l'instance
│   ├── providers-config.js   # Forges Git déclarées (lecture seule)
│   ├── session.js            # Session Git chiffrée (cookie httpOnly)
│   ├── workspace.js          # Copies de travail des projets (commit local, push à la publication, brouillon persisté)
│   ├── manifest.js           # Lecture / écriture de .formatter.yml
│   ├── publication.js        # Fichiers d'une publication : écritures, retraits, relevé du manifeste
│   ├── schema_validator.js   # Validation des sorties et des gabarits d'un schéma
│   ├── realtime.js           # Présence, verrous, brouillon partagé (fusion par chemin)
│   ├── git-providers/        # Implémentations par forge (GitLab)
│   └── routes/git-routes.js  # Routes de la couche projets
├── public/                   # Frontend (Vanilla JS)
│   ├── index.html
│   ├── app.js                # Formulaire, sorties générées, écrans
│   ├── app-router.js         # Routeur d'URL (une adresse par écran)
│   ├── graph-engine.js       # Mode graphique (canvas)
│   ├── projects.js           # Couche projets Git + bloc Git de l'accueil
│   ├── realtime-client.js    # Collaboration temps réel
│   ├── style.css
│   ├── graph-styles.css
│   ├── projects.css
│   ├── home.css              # Écran d'accueil
│   └── lib/                  # Dépendances front + moteurs partagés avec le serveur
│       ├── transform-engine.js  # Évaluation des gabarits ($repeat, $if, ${…})
│       └── output-resolver.js   # Sorties d'un schéma : chemins, formats, conditions
├── server.js                 # Backend Express.js
├── test_transform.js         # Tests du moteur de gabarits
├── test_outputs.js           # Tests des sorties (normalisation, résolution, validation, manifeste)
├── test_publication.js       # Test de publication multi-fichiers sur un dépôt Git local
├── .env.example              # Modèle de configuration locale (sans secret)
├── Dockerfile
├── .dockerignore
└── package.json
```

---

## 📄 License

MIT
