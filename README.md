# ⚡ Dynamic Form Formatter

Générateur de formulaire dynamique qui produit du **JSON**, **YAML** ou **HCL/tfvars** en temps réel à partir de schémas YAML, JSON ou Terraform (`.tf`).

![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)
![Kubernetes](https://img.shields.io/badge/Kubernetes-ready-326CE5?logo=kubernetes&logoColor=white)
![Helm](https://img.shields.io/badge/Helm-chart-0F1689?logo=helm&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-20-339933?logo=node.js&logoColor=white)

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

```bash
npm install
npm start
# → http://localhost:3000
```

---

## 🖥️ Interface d’édition

### Écran d’accueil : choisir un point de départ

L’application s’ouvre sur **l’accueil**, à l’adresse `/`. Aucun schéma n’est chargé avant qu’un
point de départ ne soit choisi. Trois départs sont proposés, du plus courant au plus manuel :

1. **Reprendre** — les projets Git déjà ouverts depuis ce navigateur, avec leur branche source. Un
   clic rouvre le projet sans repasser par le choix de la branche.
2. **Ouvrir un projet** — l’arborescence des groupes et projets de la forge déclarée, et une
   recherche récursive. C’est le parcours principal, décrit dans
   [Gestion de projets Git](#-gestion-de-projets-git).
3. **Sans projet déclaré** — deux départs de secours :
   - **Page blanche** : choisir un schéma et remplir le formulaire, sans rien lire ni écrire dans
     Git ; le résultat est récupéré par copie.
   - **Dépôt Git non déclaré** : choisir un schéma puis ouvrir la
     [synchronisation Git](#import-et-synchronisation-git) pour lire un fichier dans n’importe quel
     dépôt (URL + jeton saisis à chaque fois), l’éditer et le repousser.

La liste des schémas proposés vient de `GET /api/configs`, qui n’en charge aucun : l’accueil ne
déclenche ni clonage de dépôt de schémas, ni appel distant.

Le bouton **Accueil** de l’en-tête y ramène à tout moment. Quitter un projet ou se déconnecter de la
forge y ramène également. Tant que des modifications ne sont pas publiées, une confirmation est
demandée avant de quitter.

> La liste de reprise est mémorisée dans le navigateur (`localStorage`, clé
> `formatter.recentProjects`) et ne contient que ce que porte déjà un lien partagé : identifiant de
> forge, chemin du projet, branche et libellé. Ni jeton, ni mot de passe, ni URL de dépôt.

### Les deux modes d’édition

L’application propose deux vues qui manipulent exactement les mêmes données. Vous pouvez passer de l’une à l’autre à tout moment avec les boutons **Formulaire** et **Graphique** dans l’en-tête, sans conversion ni perte des valeurs déjà saisies.

### Mode graphique

Le mode **Graphique** est la vue par défaut. Il est particulièrement adapté aux schémas ayant des objets imbriqués, des listes d’objets ou des objets à clés libres.

1. Faites glisser un bloc de la palette vers le canvas — ou double-cliquez dessus — pour ajouter une instance.
2. Cliquez sur un nœud pour l’éditer dans le panneau latéral ; les champs simples y sont renseignés comme dans le formulaire classique (l'état "Activé" / "Désactivé" des commutateurs booléens s'actualise instantanément en temps réel).
3. Pour les tableaux et objets dynamiques, dupliquez, renommez ou supprimez les instances depuis le nœud. Une clé est demandée pour chaque objet dynamique.
4. Utilisez les boutons du canvas pour recentrer, réinitialiser le zoom ou réorganiser automatiquement les nœuds. Le déplacement du canvas se fait avec un clic droit maintenu et la molette permet de zoomer.

Les liens entre nœuds représentent leur hiérarchie. Les breadcrumbs permettent d’entrer dans un objet puis de remonter à la racine. Les contraintes du schéma (`required`, bornes de collections, validations) sont signalées directement sur les nœuds et dans le résumé de validation.

Le panneau **Aperçu code** à droite est mis à jour en direct. Il peut être réduit, basculé entre YAML, JSON et HCL/tfvars, puis copié dans le presse-papier.

Quand un projet Git est ouvert à plusieurs, les champs des cartes et du tiroir participent au
[verrouillage temps réel](#collaboration-temps-réel) au même titre que ceux du mode formulaire.

### Mode formulaire

Le mode **Formulaire** affiche les mêmes champs dans une vue plus linéaire. Il reste préférable pour une saisie dense ou pour relire rapidement les valeurs. Le résultat généré est également mis à jour en direct, peut ignorer les valeurs vides, changer de format et être copié.

### Import et synchronisation Git

Ces outils s’adressent aux dépôts qu’aucun administrateur n’a déclarés. Ils s’atteignent depuis la
carte **Dépôt Git non déclaré** de l’accueil, ou par le bouton **Sync** de l’en-tête une fois un
schéma chargé. Le bouton **Sync** ouvre deux outils :

- **Import manuel** : collez un document JSON, YAML ou HCL/tfvars. Les valeurs reconnues sont appliquées au schéma courant et apparaissent immédiatement dans les deux modes d’édition.
- **Synchronisation Git** : lisez un fichier depuis un dépôt, modifiez-le dans l’interface, puis poussez le résultat soit vers la branche source, soit vers la branche `feature/form-update`. Dans ce dernier cas, l’application fournit le lien vers la Pull/Merge Request à créer ou consulter.

Le jeton d’accès saisi pour la synchronisation est utilisé pour l’opération demandée ; utilisez un PAT ayant uniquement les droits nécessaires sur le dépôt cible.

### Repères de l’interface

| Élément | Rôle |
|---|---|
| **Accueil** | Revient au choix du point de départ : reprise, arborescence des projets Git, départs sans projet. |
| Bulles de présence | Utilisateurs actuellement sur le même projet. |
| Barre de projet | Projet ouvert, `branche source → branche de travail`, fichier généré, et les boutons **Partager** / **Pousser les changements**. |
| **Partager** | Copie un lien qui rouvre le projet à l’endroit exact où vous êtes (mode, onglet, objet ouvert). |
| Sélecteur **Configuration** | Change de schéma lorsque le mode multi-configurations est activé. |
| Sélecteur **Branche** | Charge une autre branche quand la configuration utilise Git. |
| **Recharger** | Recharge la structure du schéma depuis le serveur et réinitialise les valeurs en cours. |
| Footer | Affiche la source courante, l’état de chargement et la version de l’image exécutée. |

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
vous vous trouvez, et un lien copié tel quel rouvre le même écran (ou bouton **Partager** de la
barre de projet).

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
> l'accueil. Les liens partagés avant cette version doivent être régénérés avec le bouton
> **Partager**. Le paramètre `?repo=` (pré-remplissage de l'URL de dépôt dans la synchronisation
> manuelle) reste accepté.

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
| **Branche de travail** | Toujours la même (`formatter`). Toutes les éditions y atterrissent. |
| **`.formatter.yml`** | Commité dans le projet. Indique sur quel schéma il se base et où écrire le fichier généré. |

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
3. Cliquer sur un projet → choisir la **branche source** → le dépôt est cloné côté serveur.
4. Si `.formatter.yml` est absent, un assistant le crée et le commite ; sinon le formulaire est
   chargé avec le bon schéma et les valeurs déjà saisies lors des sessions précédentes.
5. Éditer normalement. La barre de projet affiche `source → formatter` et le fichier généré.
6. **Modifications** affiche le diff exact qui sera poussé ; **Pousser les changements** commite,
   pousse sur la branche de travail et propose le lien de création de merge request.
7. **Partager** copie un lien qui rouvre le projet **à l'endroit exact où vous êtes** : même mode
   de saisie, même onglet, même objet ouvert dans le mode visuel.

### Partager un lien vers un projet

Le bouton **Partager** de la barre de projet copie l'URL courante, par exemple :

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
version: 1
config:
  id: socle-k8s          # identifiant d'une configuration déclarée dans l'application
  ref: v2.3.0            # branche ou tag du dépôt de schéma (vide = branche par défaut)
output:
  path: envs/prod/values.yaml   # fichier généré, relatif à la racine du dépôt
  format: yaml                  # optionnel : déduit de l'extension
  keepEmpty: false              # conserver les valeurs vides dans la sortie
state:
  path: envs/prod/.formatter-values.yml   # valeurs du formulaire, rechargées à la réouverture
git:
  workBranch: formatter
  commitMessage: "chore(formatter): mise à jour de la configuration"
```

Seuls `config.id` et `output.path` sont obligatoires ; tout le reste a une valeur par défaut.
Les chemins sont validés : un chemin absolu ou contenant `..` est refusé.

> **Rétrocompatibilité :** si aucun fichier d'état n'existe, l'ancien
> `.formatter-abstract-values.yml` est relu, puis à défaut le fichier généré lui-même est
> réimporté dans le formulaire.

### Collaboration temps réel

Quand plusieurs personnes ouvrent le même projet :

- des **bulles de présence** apparaissent dans l'en-tête (avatar ou initiales, couleur stable par utilisateur) ;
- le champ qu'une personne est en train d'éditer devient **verrouillé et en lecture seule** pour les
  autres, avec un badge indiquant qui l'occupe ;
- à la sortie du champ, la nouvelle valeur est **diffusée immédiatement** aux autres formulaires ;
- une publication est signalée à tous les participants.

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

#### Brouillon partagé (structure)

Un verrou porte sur un champ : il ne sait pas dire « un élément a été ajouté ». Le **document de
valeurs complet** est donc lui aussi partagé, versionné par le salon :

- toute modification de structure — nœud ou entrée ajouté, supprimé, renommé, dupliqué, élément de
  tableau ajouté ou retiré — est publiée et **reconstruit la vue des autres participants**, dans les
  deux modes indifféremment (une entrée ajoutée en mode formulaire apparaît comme un nœud chez qui
  travaille en mode graphique) ;
- un document qui ne change que des **valeurs** ne reconstruit rien chez les autres : les valeurs
  passent déjà champ par champ, à la sortie du champ ;
- ce que vous êtes en train de saisir n'est jamais écrasé : les champs que vous détenez sont
  réappliqués après reconstruction, curseur compris, et le nœud ouvert comme le fil d'Ariane du mode
  graphique sont rétablis par leur chemin ;
- un **arrivant reprend le brouillon en cours** au lieu de repartir du contenu de la branche ;
- le brouillon survit `FORMATTER_DRAFT_TTL_MS` (30 min par défaut) au départ du dernier participant :
  recharger sa page ne perd pas un travail non publié. Il vit en mémoire, rien n'est écrit sur le
  disque du serveur.

> **Limites assumées :** la position des nœuds sur le canvas est propre à chaque poste et n'est pas
> partagée (une reconstruction réorganise le canvas). En cas de changements de structure simultanés,
> le dernier publié gagne — les verrous de champ ne couvrent pas la structure. Enfin, les valeurs
> saisies dans le tiroir d'un nœud sont diffusées à la sortie de chaque champ, avant même le clic sur
> « Appliquer ».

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
| `POST` | `/api/git/open` | Ouvre le workspace et renvoie manifeste + valeurs |
| `POST` | `/api/git/setup` | Crée et commite `.formatter.yml` |
| `POST` | `/api/git/diff` | Aperçu des modifications, sans commit |
| `POST` | `/api/git/push` | Commit + push sur la branche de travail |
| `GET` | `/api/rt/events` | Flux SSE : présence, verrous, brouillon partagé, publications |
| `POST` | `/api/rt/lock` · `/api/rt/unlock` | Verrouillage et libération d'un champ |
| `POST` | `/api/rt/document` | Publication du brouillon partagé (document complet, structure incluse) |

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
| `integer` / `number` | Champ numérique | Step=1 pour integer, step=any pour number. |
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
| `outputFormat` | `string` | Format de sortie présélectionné par défaut (`json`, `yaml`, `hcl`). |
| `outputTemplate` | `object` | Optionnel. Gabarit déclaratif pour restructurer et transformer les données du formulaire en sortie. |
| `fields` | `array` | Liste des définitions de champs composant le formulaire. |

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

#### 🔄 Gabarit de Sortie et Moteur d'abstraction (`outputTemplate`)

Par défaut, si la propriété `outputTemplate` est absente du schéma, l'application génère un document de sortie calqué directement sur les valeurs brutes saisies dans le formulaire (Input = Output).

L'ajout d'un `outputTemplate` à la racine de votre schéma permet de **dissocier complètement** la structure des données d'entrée (le formulaire) du document final généré (l'Output). Le moteur de transformation traite le template de façon récursive pour interpoler les variables, évaluer les conditions et générer des boucles complexes.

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

##### Exemple de schéma avec `outputTemplate`

```yaml
title: "Cluster Virtuel"
outputFormat: "yaml"

outputTemplate:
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
| `integer` / `number` | Valeur numérique minimale | Valeur numérique maximale | La valeur saisie est automatiquement limitée (clamped) dans l'intervalle défini lors de la saisie ou de la perte de focus. |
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

La release synchronise `package.json`, `package-lock.json`, `helm/Chart.yaml` (`version` et `appVersion`), crée le tag `vX.Y.Z`, puis publie dans la même exécution :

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
| `format` | `string` | *(Optionnel)* Format de sortie désiré (`"yaml"`, `"json"`, `"hcl"` / `"tfvars"`). Par défaut, utilise le format détecté ou `"yaml"`. |
| `keepEmpty` | `boolean` | *(Optionnel)* Si `true` (ou `"true"` en query), conserve les valeurs vides. Par défaut (`false`), les valeurs vides sont nettoyées récursivement. |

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
    "outputTemplate": {
      "cluster": "${env}-${name}",
      "replicas": "${count}"
    }
  },
  "input": {
    "env": "prod",
    "name": "api",
    "count": 2
  },
  "format": "json"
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

Permet de récupérer la structure de description pure d'un formulaire sous forme de JSON (contenant les métadonnées de titre, de description, et la liste des définitions de champs `fields`), en éliminant toutes les définitions liées aux templates de transformation et de format de sortie (`outputTemplate`, `outputFormat`).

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
│   ├── configs.js            # Schémas déclarés par l'instance
│   ├── providers-config.js   # Forges Git déclarées (lecture seule)
│   ├── session.js            # Session Git chiffrée (cookie httpOnly)
│   ├── workspace.js          # Copies de travail des projets
│   ├── manifest.js           # Lecture / écriture de .formatter.yml
│   ├── realtime.js           # Présence, verrous, brouillon partagé
│   ├── git-providers/        # Implémentations par forge (GitLab)
│   └── routes/git-routes.js  # Routes de la couche projets
├── public/                   # Frontend (Vanilla JS)
│   ├── index.html
│   ├── app.js                # Formulaire, sortie live, écrans
│   ├── app-router.js         # Routeur d'URL (une adresse par écran)
│   ├── graph-engine.js       # Mode graphique (canvas)
│   ├── projects.js           # Couche projets Git + bloc Git de l'accueil
│   ├── realtime-client.js    # Collaboration temps réel
│   ├── style.css
│   ├── graph-styles.css
│   ├── projects.css
│   ├── home.css              # Écran d'accueil
│   └── lib/                  # Dépendances front (Prism.js, js-yaml)
├── server.js                 # Backend Express.js
├── Dockerfile
├── .dockerignore
└── package.json
```

---

## 📄 License

MIT
