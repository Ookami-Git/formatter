# ⚡ Dynamic Form Formatter

Générateur de formulaire dynamique qui produit du **JSON**, **YAML** ou **HCL/tfvars** en temps réel à partir de schémas YAML, JSON ou Terraform (`.tf`).

![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)
![Kubernetes](https://img.shields.io/badge/Kubernetes-ready-326CE5?logo=kubernetes&logoColor=white)
![Helm](https://img.shields.io/badge/Helm-chart-0F1689?logo=helm&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-11-F69220?logo=pnpm&logoColor=white)

---

## 📋 Fonctionnalités

- 🔄 **Live preview** — le fichier généré s'actualise pendant la saisie
- 🧩 **Deux modes d'édition** — formulaire classique ou éditeur graphique sur canvas, interchangeables à tout moment
- 🔀 **Formats de sortie** — JSON, YAML, HCL/tfvars
- 📤 **Plusieurs fichiers depuis un seul formulaire** — chacun avec son chemin, son format et sa transformation
- 📑 **Multi-documents YAML** — séparateurs `---` convertis en onglets
- 🧩 **Objets à clés libres** — l'utilisateur ajoute autant d'entrées qu'il veut (`vm1`, `vm2`, `node-a`…)
- 🏗️ **Terraform natif** — lecture directe des fichiers `variables.tf`
- 📥 **Import** — coller une configuration existante pour la modifier via le formulaire
- 🗃️ **Projets Git** — parcourir les groupes/projets d'une forge GitLab, éditer, publier sur une branche de travail et ouvrir la merge request
- 👀 **Aperçu avant publication** — diff côte à côte de ce qui partira sur la forge
- 👥 **Collaboration temps réel** — présence, verrouillage des champs et brouillon partagé
- 📝 **Journal des modifications** — qui a changé quoi, valeurs saisies comme paramètres du projet
- 🔗 **Liens partageables** — une adresse par écran, qui rejoue la vue chez le destinataire
- 🌗 **Thème clair ou sombre** — celui du système par défaut, ou le vôtre, retenu sur le poste
- 📋 **Copier en 1 clic** — le fichier généré dans le presse-papier
- 🔌 **API REST** — formatage de données sans passer par l'interface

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

Prérequis : **Node.js ≥ 22.13**. Le projet utilise **pnpm**, activé par Corepack :

```bash
corepack enable pnpm      # une seule fois par machine
pnpm install
cp .env.example .env      # facultatif : configuration locale hors Docker
pnpm start
# → http://localhost:3000
```

`npm install` et `yarn install` sont volontairement bloqués. Sans `.env`, l'application démarre
avec ses valeurs par défaut (schéma d'exemple, port 3000).

---

## 🖥️ Interface

### Écran d'accueil

L'application s'ouvre sur l'accueil (`/`). Aucun schéma n'est chargé avant qu'un point de départ ne
soit choisi :

1. **Reprendre** — les projets Git déjà ouverts depuis ce navigateur, avec leur branche source. Un
   clic rouvre le projet.
2. **Ouvrir un projet** — l'arborescence des groupes et projets de la forge déclarée, avec recherche
   récursive. C'est le parcours principal (voir [Gestion de projets Git](#️-gestion-de-projets-git)).
3. **Sans projet déclaré** — deux départs de secours :
   - **Page blanche** : choisir un schéma, remplir le formulaire, récupérer le résultat par copie ;
   - **Dépôt Git non déclaré** : choisir un schéma puis saisir les coordonnées du dépôt (URL, jeton,
     branche, fichier cible) ; la lecture du fichier ouvre l'éditeur déjà rempli.

La flèche de retour, à gauche de l'en-tête, y ramène à tout moment et referme le projet ouvert.
Une confirmation est demandée si des modifications n'ont pas été publiées.

> La liste **Reprendre** est stockée dans le navigateur et ne contient aucun secret : identifiant de
> forge, chemin du projet, branche et libellé.

### Les deux modes d'édition

Les boutons **Formulaire** et **Graphique** de l'en-tête basculent entre deux vues des mêmes données,
sans conversion ni perte des valeurs saisies.

**Mode graphique** (vue par défaut) — adapté aux schémas à objets imbriqués, listes d'objets ou
objets à clés libres :

- glisser un bloc de la palette vers le canvas (ou double-clic) pour ajouter une instance ;
- cliquer sur un nœud pour l'éditer dans le panneau latéral ;
- dupliquer, renommer ou supprimer les instances des tableaux et objets dynamiques ;
- les liens entre nœuds représentent la hiérarchie ; le fil d'Ariane permet d'entrer dans un objet
  puis de remonter ;
- les contraintes du schéma (`required`, bornes, validations) sont signalées sur les nœuds et dans le
  résumé de validation.

**Mode formulaire** — les mêmes champs dans une vue linéaire, préférable pour une saisie dense ou une
relecture rapide.

### Aperçu du fichier

Le panneau **Aperçu du fichier** est mis à jour en direct dans les deux modes. Il peut être réduit,
copié dans le presse-papier, et **agrandi en plein écran** pour relire un fichier long (<kbd>Échap</kbd>
revient à la colonne). Les boutons **YAML / JSON / HCL** et la case **Valeurs vides** ne s'affichent
que si le schéma ne déclare pas ses sorties — sinon c'est lui qui décide, fichier par fichier, et
chaque sortie a son propre onglet d'aperçu avec son chemin résolu.

### Import et écriture dans un dépôt non déclaré

Pour les dépôts qu'aucun administrateur n'a déclarés :

1. **Lire** — carte « Dépôt Git non déclaré » de l'accueil : coordonnées du dépôt, puis **Lire le
   fichier et ouvrir l'éditeur**. Si le fichier n'existe pas encore, l'éditeur s'ouvre sur un
   formulaire vierge et le fichier sera créé à la première écriture.
2. **Écrire** — bouton **Écrire dans le dépôt…** de l'en-tête, disponible après une telle lecture.
   Le résultat part vers la branche lue ou vers `feature/form-update`, avec le lien vers la
   Pull/Merge Request à créer. La fenêtre permet aussi de relire le fichier du dépôt.
3. **Importer** — entrée **Importer une configuration…** du menu **« … »** : coller un document JSON,
   YAML ou HCL/tfvars pour peupler le formulaire. Disponible quel que soit le point de départ.

Le jeton saisi vit le temps de la session d'onglet ; recharger la page le perd.

### Repères de l'interface

L'en-tête tient trois zones : ce qui est édité (retour, nom du projet ou du schéma, contexte), la
vue (**Formulaire** / **Graphique**), les actions (action du moment, puis menu **« … »**).

| Élément | Rôle |
|---|---|
| Flèche de retour | Revient à l'accueil et referme le projet ouvert. |
| Ligne de contexte | Projet ouvert : `branche source → branche de travail` et schéma. Hors projet : le fichier de schéma et sa provenance. |
| Bulles de présence | Utilisateurs actuellement sur le même projet. |
| **Publier…** | Projet Git ouvert : aperçu des modifications, puis commit et push. |
| **Écrire dans le dépôt…** | Prend la même place après la lecture d'un dépôt non déclaré. |
| Menu **« … »** | **Importer une configuration…**, **Recharger le schéma**, puis, projet ouvert : **Paramètres du projet…**, **Changer la branche source…**, **Supprimer la copie locale…**. |
| Bouton de thème | Tout à droite, présent sur tous les écrans. Voir ci-dessous. |
| Zone de messages | État du projet et avertissements de syntaxe. |
| Footer | État de la dernière opération, source du schéma, version de l'image, bouton **logs**. |

### Journal des modifications

Le bouton **logs**, à droite du numéro de version, ouvre le journal de ce qui a été modifié sur ce
serveur. Il est fermé par défaut.

Tout y est rattaché à un projet. Y figurent, du plus récent au plus ancien : les arrivées sur le
projet, les valeurs de champs saisies (avec l'ancienne et la nouvelle), les rechargements de schéma,
les paramètres du projet et son initialisation, les changements de branche source, les suppressions
de copie locale et les publications. Chaque ligne porte l'heure et son auteur.

Un projet ouvert cadre le journal sur lui ; sans projet ouvert, l'activité de tous les projets est
affichée. Le champ de recherche filtre sur n'importe quoi : un nom, un champ, une valeur, une
action.

Le journal exige une session ouverte sur une forge Git. Il est écrit sur le serveur et conservé
30 jours par défaut (voir `AUDIT_RETENTION_DAYS`).

### Thème clair ou sombre

Le bouton à droite de l'en-tête fait tourner trois états : **celui du système** (par défaut),
**clair**, **sombre**. Son icône indique l'état courant — un écran pour le système, un soleil, une
lune — et il prend la couleur d'accent dès que le thème du système n'est plus suivi.

Un choix explicite est retenu par le navigateur, pour ce poste seulement : il survit au
rechargement, mais ne suit pas l'utilisateur d'une machine à l'autre. Tant qu'aucun choix n'est
fait, l'application bascule d'elle-même quand le système bascule.

---

## 🗃️ Gestion de projets Git

Cette couche transforme l'application en poste de travail : au lieu de ressaisir une URL de dépôt, un
jeton, une branche et un chemin de fichier à chaque édition, l'utilisateur **choisit un projet** et
tout le reste est déduit du dépôt lui-même.

Elle est **entièrement optionnelle** : sans `GIT_PROVIDERS_JSON`, l'accueil ne propose que les
départs sans projet déclaré.

### Principe

| Élément | Rôle |
|---|---|
| **Forge** | Un serveur GitLab déclaré par l'administrateur, avec ses racines (groupes / projets). |
| **Session** | Les accès Git de l'utilisateur, chiffrés dans un cookie `httpOnly`. Obtenus une fois, valables 8 h. |
| **Branche source** | Choisie à l'ouverture du projet. Elle sert au clonage et de cible de merge request — elle n'est jamais modifiée. |
| **Branche de travail** | Toujours la même (`formatter`). Toutes les éditions y atterrissent. Elle n'est créée sur la forge qu'à la première publication. |
| **`.formatter.yml`** | Commité dans le projet : sur quel schéma il se base, sur quelle branche source, et quels fichiers il a produits. |

### Parcours utilisateur

1. **Accueil** → connexion à la forge, de trois manières selon ce que l'administrateur a déclaré :
   - **Se connecter avec &lt;la forge&gt;** : vous vous authentifiez sur la forge, qui vous ramène ici
     connecté. Rien à créer ni à coller — et si vous étiez arrivé par un lien de projet, il s'ouvre
     tout seul au retour ;
   - **jeton d'accès personnel** (portée `api`) ;
   - **identifiant / mot de passe**.
2. Parcourir l'arborescence ou rechercher un projet.
3. Cliquer sur un projet :
   - **projet déjà en cours de travail** → il s'ouvre directement, sa branche source étant inscrite
     dans son `.formatter.yml` ;
   - **projet jamais engagé** → choisir la **branche source**, puis le dépôt est cloné côté serveur.
4. Si `.formatter.yml` est absent, un assistant le prépare : **quel schéma** le projet suit et **quelle
   version** de ce schéma, choisie dans la liste des branches et tags de son dépôt. Sinon le formulaire
   est chargé avec le bon schéma et les valeurs des sessions précédentes.
5. Éditer normalement. L'en-tête affiche `source → formatter`. Les fichiers produits se lisent dans
   les onglets d'aperçu.
6. **Publier…** affiche le diff exact qui sera poussé, puis commite, pousse sur la branche de travail
   et propose le lien de création de merge request.

> **Rien n'est écrit sur la forge avant votre publication.** Ouvrir un projet ne fait que lire, et
> l'assistant d'initialisation comme la fenêtre **Paramètres du projet** ne touchent que la copie de
> travail du serveur. La branche `formatter` est donc créée sur la forge à la première publication ;
> tant qu'elle n'a pas eu lieu, l'en-tête l'affiche suivie de « (à créer) ».

### Parcours administrateur

1. Déclarer les forges et leurs points d'entrée via `GIT_PROVIDERS_JSON` (ou une ConfigMap montée par
   `GIT_PROVIDERS_FILE`) :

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

2. Définir `SESSION_SECRET` (32 caractères aléatoires ou plus) pour que les sessions survivent aux
   redémarrages. En Helm, la clé est générée à l'installation et réutilisée aux upgrades.
3. C'est tout. **Aucun jeton de service n'est nécessaire** : l'arborescence est lue avec les droits de
   chaque utilisateur, qui ne voit donc que ce à quoi il a accès.

Format des racines : `{ "type": "group" | "project", "id": "<id numérique ou chemin>" }`, ou le
raccourci `"group:<id>"` / `"project:<id>"`. Une racine `group` affiche l'arborescence récursive, une
racine `project` ajoute directement le projet. Une racine inaccessible apparaît en jaune avec la
cause, sans empêcher l'affichage.

> ⚠️ La déclaration des forges est lue **une seule fois au démarrage** : redémarrez le processus (ou
> les pods) après modification. Le chart Helm s'en charge quand la déclaration est portée par
> `app.gitProviders.providers`.

### Bouton « Se connecter avec la forge »

Déclarez une application OAuth sur la forge, puis ajoutez un bloc `oauth` à la forge concernée : le
bouton apparaît dans la fenêtre de connexion, et les utilisateurs n'ont plus de jeton à créer.

**Sur la forge** (GitLab : *Préférences → Applications*, ou *Admin → Applications* pour toute
l'instance) :

| Champ | Valeur |
|---|---|
| Redirect URI | `<adresse publique de l'application>/api/auth/oauth/callback` |
| Scopes | `api` |
| Confidential | Oui si vous fournissez le secret client, non sinon |

**Dans la déclaration de la forge :**

```json
{
  "id": "gitlab-interne",
  "baseUrl": "https://gitlab.example.com",
  "oauth": {
    "clientId": "abcdef0123456789",
    "clientSecretEnv": "OAUTH_CLIENT_SECRET_GITLAB",
    "scopes": ["api"]
  },
  "allowTokenLogin": true,
  "allowPasswordLogin": false,
  "roots": ["group:1234"]
}
```

| Clé | Rôle |
|---|---|
| `clientId` | Identifiant de l'application, donné par la forge. |
| `clientSecretEnv` | Nom de la variable d'environnement portant le secret client — le secret ne s'écrit pas dans la déclaration, qui est souvent un ConfigMap. En Helm, `oauth.existingSecret` suffit : le chart nomme et monte la variable. |
| `clientSecret` | Secret écrit en clair, pour un usage local uniquement. |
| `scopes` | Portées demandées. `api` couvre la lecture, l'écriture et la publication. |
| `redirectUri` | Adresse de retour, si elle ne peut pas être déduite de la requête. |
| `allowTokenLogin` | `false` pour n'accepter que la connexion déléguée. |

Renseignez `PUBLIC_BASE_URL` si l'application est derrière un proxy qui ne transmet pas
`X-Forwarded-Proto` / `X-Forwarded-Host` : c'est l'adresse annoncée à la forge, et elle doit
correspondre exactement à la redirect URI enregistrée.

> La session dure 8 h comme avec un jeton personnel : le jeton de la forge, lui de courte durée, est
> renouvelé en arrière-plan. Si la forge cesse de le renouveler, l'application propose simplement de
> se reconnecter — un clic, sans rien à ressaisir. Se déconnecter révoque le jeton côté forge.

### Aperçu des modifications avant publication

**Publier…** ouvre l'aperçu de ce qui partira sur la forge, rendu comme un diff de forge :

- **Côte à côte** — ancienne version à gauche, nouvelle à droite, avec les numéros de ligne d'origine ;
  suppressions en rouge, ajouts en vert.
- **Surlignage dans la ligne** — sur une ligne réécrite, seule la portion changée est mise en avant.
- **Passages inchangés résumés** — un repère annonce le nombre de lignes identiques sautées.
- **En-tête par fichier** — chemin, mention *nouveau fichier* / *supprimé* / *renommé*, et le compte
  `+ajouts / −suppressions`.
- **Bascule Côte à côte / Unifié / Brut** — *Unifié* pour les fenêtres étroites, *Brut* pour le patch
  tel que `git diff` l'a rendu. Le choix est mémorisé dans le navigateur.

La comparaison est faite contre **ce qui est publié sur la forge**, et ce que le diff montre est
exactement ce que la publication écrira.

### Modifier les paramètres d'un projet

**Paramètres du projet…** ouvre les réglages inscrits dans `.formatter.yml`, y compris pour un projet
déjà configuré — c'est la seule façon de changer de schéma en cours de route.

Modifiable : le **schéma de référence** (`config.id`) et la **version du schéma** (`config.ref`). Le
**fichier généré** et son **format** ne sont proposés que si le schéma ne déclare pas ses sorties ;
sinon ils sont affichés en lecture seule.

- **La version du schéma se choisit dans une liste** : les branches et les tags du dépôt qui héberge le
  schéma — pas ceux du projet. « Version par défaut » suit ses évolutions, un tag y fige le projet. Une
  version absente du dépôt est marquée *introuvable* sans être remplacée ; un dépôt injoignable laisse
  la version saisissable à la main.

- **Rien n'est envoyé sur la forge à l'enregistrement** : le nouveau manifeste part avec la prochaine
  publication. L'en-tête affiche « (paramètres à publier) » entre-temps.
- **Changer le fichier généré le déplace** : le fichier existant et les valeurs saisies sont réécrits
  à leur nouvelle place et retirés de l'ancienne.
- Après enregistrement, le projet est rouvert. La saisie en cours est conservée, sauf en cas de
  changement de schéma — une confirmation est alors demandée.

### Changer la branche source

**Changer la branche source…** change la base du projet : la branche de travail est reconstruite à
l'identique de la branche choisie, le formulaire est rechargé, et les merge requests cibleront
désormais cette branche.

- **Seules les branches de la forge sont proposées.**
- **Rien n'est envoyé pendant la resynchronisation** : elle ne touche que la copie de travail serveur.
- **Les autres participants sont prévenus et rechargés sur place** ; le brouillon partagé est
  abandonné avec l'ancienne base, ce que le message dit explicitement.
- Si la branche de travail est **déjà publiée**, la publication suivante la **remplace** (force-push).
  La fenêtre l'annonce, l'en-tête affiche « (à remplacer) » et le bouton devient **Publier et
  remplacer la branche** : sans cette confirmation, le serveur refuse la publication.

### Supprimer la copie locale

**Supprimer la copie locale…** efface le clone que le serveur garde entre les requêtes. C'est la
sortie de secours d'une copie dont plus personne ne veut.

- **Rien n'est touché sur la forge** : ni les branches, ni les merge requests. La prochaine ouverture
  du projet le reclone.
- **Ce qui n'a jamais été publié est perdu** : valeurs saisies, brouillon partagé, `.formatter.yml`
  préparé et non poussé, resynchronisation en attente. La fenêtre de confirmation énumère ce qui
  s'applique au projet ouvert.
- **La copie est partagée** : les autres participants voient le projet se fermer, avec la raison.
- Le projet reste dans la liste **Reprendre** de l'accueil.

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

Seul `config.id` est obligatoire ; tout le reste a une valeur par défaut. Un chemin absolu ou
contenant `..` est refusé. Si le schéma déclare ses sorties, `outputs` est le relevé des fichiers du
dernier commit, tenu à jour par la publication ; sinon il porte l'unique fichier saisi à
l'initialisation. Le fichier reste modifiable à la main dans le dépôt.

### Collaboration temps réel

Quand plusieurs personnes ouvrent le même projet :

- des **bulles de présence** apparaissent dans l'en-tête ;
- le champ qu'une personne édite devient **verrouillé et en lecture seule** pour les autres, avec un
  badge indiquant qui l'occupe ; à la sortie du champ, la valeur est diffusée immédiatement ;
- les **cases à cocher et les bascules booléennes** ne sont jamais verrouillées et diffusent leur
  valeur au clic ;
- les **changements de structure** (ajout, suppression, renommage, duplication) sont partagés via un
  brouillon commun et apparaissent chez les autres — un ajout fait en mode formulaire apparaît
  comme un nœud chez qui travaille en mode graphique ;
- ce que vous êtes en train de saisir n'est jamais écrasé, et le canvas reste le vôtre : la carte
  ajoutée par quelqu'un d'autre se pose sans déplacer celles que vous avez disposées, ni le cadrage.
  Un élément de liste arrive dans le cadre de sa collection ; un bloc, à la première place libre à
  côté de la carte verte du niveau ;
- un **arrivant reprend le brouillon en cours** ; celui-ci survit 30 minutes au départ du dernier
  participant, et disparaît à la publication ;
- publication, changement de branche source, rechargement du schéma et suppression de la copie locale
  sont annoncés à tous, avec leur auteur.

Les deux modes de saisie partagent les mêmes verrous : un champ pris en mode graphique apparaît
verrouillé pour quelqu'un qui édite le même projet en mode formulaire.

> **Limites :** la position des nœuds sur le canvas n'est pas partagée. En cas de changements de
> **structure** simultanés sur le même chemin, le dernier publié gagne ; les **valeurs**, elles,
> fusionnent chacune à leur chemin.

> **Déploiement :** présence et verrous sont conservés en mémoire. Avec `replicaCount > 1`, il faut
> des sessions persistantes (sticky sessions). `replicaCount: 1` (défaut) convient.

#### Recharger le schéma

**Recharger le schéma** remet le schéma à jour depuis son dépôt et reconstruit le formulaire sur sa
nouvelle structure, **en conservant les valeurs saisies** : seules celles dont le champ a disparu du
schéma sont perdues, et un champ nouveau arrive avec sa valeur par défaut. Changer la branche source
du schéma les conserve de la même façon.

Avec un projet Git ouvert, l'action vaut **pour tout le monde** : les autres participants
reconstruisent leur formulaire à l'identique, valeurs conservées. La confirmation demandée nomme le
nombre de participants concernés. Un schéma devenu illisible n'est annoncé à personne.

### Modèle de sécurité

- Les identifiants sont chiffrés en **AES‑256‑GCM** dans un cookie `HttpOnly; SameSite=Strict`
  (+ `Secure` derrière HTTPS) : ils ne sont **jamais** écrits sur le disque du serveur, ni lisibles
  par un script de la page.
- Le cookie est autoportant : pas de table de sessions côté serveur, et le mécanisme fonctionne avec
  plusieurs réplicas dès lors qu'elles partagent `SESSION_SECRET`.
- Aucune URL authentifiée ne subsiste sur disque, et les commandes Git sont exécutées sans shell.
- Les messages d'erreur Git sont expurgés de tout élément ressemblant à un identifiant avant
  d'atteindre les logs ou l'interface.
- Une réponse `401` de la forge invalide la session et rouvre la fenêtre de connexion.

---

## 🔗 Adresses et liens directs

Chaque écran a **une vraie adresse**. L'application reste une Single Page Application, mais la barre
d'adresse décrit en permanence l'endroit exact où vous vous trouvez : copier l'URL suffit à partager
ce que vous avez sous les yeux.

| Adresse | Écran |
|---|---|
| `/` | Accueil : choix du point de départ. |
| `/edit/<mode>/local/<schéma>` | Édition hors Git sur un schéma déclaré. |
| `/edit/<mode>/git/<forge>/<chemin/projet>/-/<branche>` | Projet Git ouvert depuis cette branche source. |

`<mode>` vaut `graph` (visuel) ou `form` (formulaire). Exemples :

```
http://localhost:3000/edit/graph/local/app-infra
http://localhost:3000/edit/graph/git/gitlab-interne/infra/socle-k8s/-/main
http://localhost:3000/edit/form/git/gitlab-interne/infra/socle/apps/api/-/feature/refonte-ui
```

Le chemin d'un projet **et** un nom de branche peuvent contenir des `/` : le segment `-` les sépare,
comme dans les URLs de GitLab.

Deux paramètres de requête portent l'état de vue transitoire :

| Paramètre | Rôle | Exemple |
|---|---|---|
| `tab` | Index du document actif en multi-documents YAML. | `?tab=1` |
| `node` | Chemin de données du conteneur ouvert en mode visuel. | `?node=servers%5B0%5D.disks` |

À l'ouverture d'un lien, la forge est sélectionnée automatiquement ; si la session Git est encore
valide, le projet est chargé sans intervention, sinon la fenêtre de connexion s'affiche et
l'ouverture reprend après authentification. La vue partagée (mode, onglet, objet ouvert) est ensuite
rejouée.

> Une adresse ne contient **aucun secret** : ni jeton, ni mot de passe, ni URL de dépôt privé. Le
> destinataire s'authentifie avec ses propres accès à la forge.

Quelques comportements utiles :

- une adresse inconnue ramène à l'accueil ;
- un `node` qui n'existe plus ouvre simplement la racine du graphe ;
- si le lien ne peut pas être honoré (forge inconnue, projet inaccessible), l'application reste sur
  l'accueil et affiche la raison ;
- tant qu'un projet Git est ouvert, **Précédent / Suivant** du navigateur ne rejouent que la vue.

> **Rupture de compatibilité (depuis la 1.7.0).** Les anciens liens à paramètres de requête
> (`/?config=…`, `/?provider=…&project=…`) ouvrent l'accueil et doivent être régénérés. Le paramètre
> `?repo=` reste accepté : il ouvre le paramétrage du dépôt non déclaré.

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
| `HTTP_PROXY` | Proxy HTTP pour le clonage Git et les requêtes sortantes | — | Non |
| `HTTPS_PROXY` | Proxy HTTPS pour le clonage Git et les requêtes sortantes | — | Non |
| `CONFIGS_JSON` | Liste des configurations au format JSON (mode multi-config) | — | Non |
| `CONFIGS_FILE` | Chemin vers un fichier JSON/YAML listant les configurations | — | Non |
| `CONFIGS_DIR` | Dossier à scanner pour enregistrer automatiquement tous les schémas présents | — | Non |
| `JSON_BODY_LIMIT` | Taille maximale du corps JSON accepté par l'API | `5mb` | Non |
| `ENV_FILE` | Fichier de configuration à charger au démarrage (développement local) | `.env.local` puis `.env` | Non |

### Couche projets Git

| Variable | Description | Valeur par défaut | Requis |
|---|---|---|---|
| `GIT_PROVIDERS_JSON` | Déclaration JSON des forges Git et de leurs racines | — | Oui pour activer la couche projets |
| `GIT_PROVIDERS_FILE` | Chemin d'un fichier JSON/YAML équivalent (typiquement une ConfigMap) | — | Non |
| `SESSION_SECRET` | Clé de chiffrement des sessions Git (AES‑256‑GCM). Sans elle, une clé éphémère est générée au démarrage | — | Fortement recommandé |
| `SESSION_TTL_HOURS` | Durée de vie d'une session Git | `8` | Non |
| `COOKIE_SECURE` | Attribut `Secure` du cookie : `auto`, `true` ou `false` | `auto` | Non |
| `PUBLIC_BASE_URL` | Adresse publique de l'application, utilisée comme adresse de retour OAuth | Déduite des en‑têtes de la requête | Non |
| `FORMATTER_WORK_BRANCH` | Branche de travail sur laquelle atterrissent toutes les éditions | `formatter` | Non |
| `FORMATTER_MANIFEST_PATH` | Nom du fichier de configuration projet | `.formatter.yml` | Non |
| `FORMATTER_LOCK_TTL_MS` | Expiration d'un verrou de champ abandonné | `120000` | Non |
| `FORMATTER_DRAFT_TTL_MS` | Conservation d'un brouillon partagé après le départ du dernier participant | `1800000` | Non |
| `GIT_TIMEOUT_MS` | Délai maximal d'une commande Git | `120000` | Non |
| `HTTP_CLIENT_TIMEOUT_MS` | Délai maximal des appels à l'API de la forge | `30000` | Non |
| `AUDIT_ENABLED` | Écriture du journal des modifications. `false` le désactive entièrement | `true` | Non |
| `AUDIT_RETENTION_DAYS` | Conservation du journal, en jours. `0` ne supprime jamais rien | `30` | Non |
| `AUDIT_DIR` | Répertoire du journal | `git-repos/audit` | Non |

> Le journal est écrit par défaut sous `/app/git-repos`, monté en `emptyDir` : **pointez `AUDIT_DIR`
> vers un volume persistant** si le journal doit survivre au redémarrage d'un pod.

> La couche projets reste **masquée dans l'interface** tant que `GIT_PROVIDERS_JSON` ou
> `GIT_PROVIDERS_FILE` n'est pas défini.

> En Kubernetes, ces variables n'ont pas à être écrites à la main : le chart Helm les dérive de
> `app.gitProviders` et génère lui-même `SESSION_SECRET`.

### Fichier `.env` (développement local)

Pour une exécution locale (`pnpm start`), toutes les variables ci-dessus peuvent être placées dans un
fichier `.env` à la racine du projet, chargé automatiquement au démarrage :

```bash
cp .env.example .env
# éditer .env puis :
pnpm start
```

- **L'environnement réel gagne toujours** : une variable déjà définie n'est jamais écrasée par le
  fichier.
- **Ordre de recherche :** `ENV_FILE` s'il est défini, sinon `.env.local`, sinon `.env`. Le premier
  fichier trouvé est le seul lu.
- **Format :** `CLE=valeur`, un couple par ligne. `export` est accepté, `#` ouvre un commentaire.
  Les guillemets doubles interprètent `\n` et `\t`, les simples donnent une valeur littérale ; une
  valeur entre guillemets peut s'étendre sur plusieurs lignes.

> ⚠️ Ce fichier contient des jetons et `SESSION_SECRET` : il est git-ignoré et exclu de l'image. En
> déploiement, utilisez un Secret Kubernetes.

### Authentification Git (repos privés)

Le token est **séparé de l'URL** pour permettre un stockage sécurisé :

**Docker** — via variable d'environnement :
```bash
docker run -e GIT_TOKEN=ghp_xxxx -e GIT_REPO_URL=https://github.com/org/repo.git ...
```

**Kubernetes** — via Secret :
```bash
kubectl create secret generic my-git-token --from-literal=GIT_TOKEN=ghp_xxxxxxxxxxxx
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
        token: "ghp_xxxxxxxxxxxx"              # → crée un Secret automatiquement
        # OU
        existingTokenSecret: "my-git-secret"   # → utilise un Secret existant (clé : GIT_TOKEN)
```

> L'injection est automatique — GitHub reçoit `https://TOKEN@github.com/...`, GitLab
> `https://oauth2:TOKEN@gitlab.com/...`. Le token est masqué dans les logs serveur et dans les
> messages d'erreur renvoyés à l'interface.

---

## 🗂️ Mode multi-configurations

L'application peut servir plusieurs schémas indépendants, entre lesquels l'utilisateur bascule via un
sélecteur de l'interface ou directement par l'URL. Trois façons de les déclarer :

**Option 1 — variable d'environnement JSON (`CONFIGS_JSON`)**, idéale pour Docker ou Helm :

```bash
docker run -d -p 3000:3000 \
  -e CONFIGS_JSON='[{"id":"frontend","name":"Frontend","sourceType":"local","localPath":"/app/examples/schema.yaml"},{"id":"backend","name":"Backend (Git)","sourceType":"git","gitRepoUrl":"https://github.com/my-org/backend-repo.git","gitBranch":"main","gitConfigPath":"variables.tf"}]' \
  ghcr.io/ookami-git/formatter:latest
```

**Option 2 — scan d'un répertoire (`CONFIGS_DIR`)** : tous les fichiers `.yaml`, `.yml`, `.json` et
`.tf` du dossier deviennent des configurations, dont l'ID et le nom sont dérivés du nom de fichier.

```bash
docker run -d -p 3000:3000 \
  -v $(pwd)/mes-schemas:/app/mes-schemas \
  -e CONFIGS_DIR=/app/mes-schemas \
  ghcr.io/ookami-git/formatter:latest
```

En Kubernetes, montez un ConfigMap dans `/app/config` et réglez `app.configsDir` sur ce dossier.

**Option 3 — fichier d'index (`CONFIGS_FILE`)** :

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

```bash
docker run -d -p 3000:3000 \
  -v $(pwd)/mes-configs.yaml:/app/mes-configs.yaml \
  -e CONFIGS_FILE=/app/mes-configs.yaml \
  ghcr.io/ookami-git/formatter:latest
```

---

## 📦 Écrire un schéma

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
    fields:
      - name: ip
        label: "Adresse IP"
        type: string
      - name: role
        label: "Rôle"
        type: string
        default: worker
```

Avec `dynamicKeys: true`, l'utilisateur ajoute autant d'entrées qu'il veut, saisit la clé de chacune
puis remplit le sous-formulaire :

```yaml
hosts:
  vm1:
    ip: 10.0.0.10
    role: control-plane
  vm2:
    ip: 10.0.0.11
    role: worker
```

### Structure racine

| Propriété | Type | Description |
| :--- | :--- | :--- |
| `title` | `string` | Titre affiché en haut du formulaire. |
| `description` | `string` | Texte explicatif affiché sous le titre (supporte le HTML basique). |
| `outputs` | `array` | Optionnel. Les fichiers que ce schéma produit : chemin, format et gabarit de chacun. |
| `fields` | `array` | Liste des définitions de champs composant le formulaire. |

> [!IMPORTANT]
> La clé est `outputs`, **au pluriel**. `output` au singulier, ainsi que `outputTemplate` et
> `outputFormat` à la racine, ne sont pas lus : le schéma paraît complet mais aucun gabarit n'est
> appliqué. L'application le signale dans sa bannière d'avertissements.

### Types de champs supportés

| Type | Rendu | Notes |
|---|---|---|
| `string` | Champ texte | Supporte la validation par expression régulière (`validation.regex`). |
| `integer` / `number` | Champ numérique | La notation scientifique (`1e2`) est refusée à la saisie. |
| `boolean` | Bascule | Deux boutons sur les cartes du mode graphique. |
| `select` | Liste déroulante | Requiert `options` (ou extrait des blocs de validation Terraform). |
| `object` | Carte imbriquée | Sous-champs récursifs via `fields`. |
| `array` | Liste dynamique | Supporte `itemType`. Si `itemType: object`, requiert `fields`. |
| `object` + `dynamicKeys: true` | Carte d'objets à clés libres | Chaque entrée affiche une clé éditable suivie d'un sous-formulaire. |

### Propriétés d'un champ

| Propriété | Type | Usage | Description |
| :--- | :--- | :--- | :--- |
| `name` | `string` | **Requis** | Identifiant technique du champ (clé dans le document généré). |
| `type` | `string` | **Requis** | `string`, `integer`, `number`, `boolean`, `select`, `object`, `array`. |
| `label` | `string` | Optionnel | Libellé affiché. Par défaut, le `name` converti en Title Case. |
| `icon` | `string` | Optionnel | Classes Font Awesome Free, par exemple `fa-solid fa-server`. Servies localement. |
| `description` | `string` | Optionnel | Aide affichée sous le champ. |
| `required` | `boolean` | Optionnel | Rend le champ obligatoire et bloque la validation. |
| `default` | `any` | Optionnel | Valeur préremplie au chargement. |
| `options` | `array` | Requis si `select` | `["dev", "prod"]` ou `[{"value": "dev", "label": "Développement"}]`. |
| `optionsFrom` | `string` | Optionnel | Chemin vers une autre valeur du schéma (`/subnets`, `../add_volumes`). |
| `optionsUrl` | `string` \| `object` | Optionnel | Options chargées depuis une URL HTTP(S) (voir ci-dessous). |
| `itemType` | `string` | Requis si `array` | Type des éléments (`string`, `integer`, `number`, `boolean`, `object`). |
| `fields` | `array` | Requis si `object` | Liste récursive des sous-champs. |
| `dynamicKeys` | `boolean` | Optionnel | Objet rendu comme une carte dont les clés sont ajoutées à la volée. |
| `keyLabel` | `string` | Optionnel | Libellé du champ de saisie de la clé d'un objet dynamique. |
| `validation` | `object` | Optionnel | Règles de validation (champs `string`). |
| `condition` | `string` | Optionnel | Expression de visibilité (`enable_ssl == true`, `../enable_ssl`). |
| `min` / `max` | `number` | Optionnel | Longueur (`string`), valeur (`integer`/`number`), nombre d'éléments ou d'entrées (`array`, objet dynamique). |

### Options dynamiques

**Depuis une autre valeur du formulaire (`optionsFrom`)** :

```yaml
fields:
  - name: subnets
    type: array
    itemType: string
    default: [a, b, c]

  - name: subnet_name
    type: select
    optionsFrom: /subnets
```

**Depuis une URL (`optionsUrl`)** — requête GET, avec un bouton de rafraîchissement forcé à côté du
champ (cache client de 5 minutes) :

```yaml
fields:
  - name: subnets_from_url
    label: "Sélection de sous-réseau"
    type: select
    optionsUrl:
      url: "https://api.mon-infra.com/subnets"
      ignoreSsl: true              # Optionnel
      path: "project.all.subnets"  # Optionnel, notation pointée vers un tableau imbriqué
      auth:                        # Optionnel, Basic ou Bearer
        type: "bearer"
        token: "mon-token-statique"
        # tokenEnv: "MON_TOKEN_ENV_VAR"     # ou lecture depuis l'environnement
        # tokenFile: "/secrets/token"       # ou depuis un fichier monté
        # type: "basic"
        # username: "mon-utilisateur"
        # passwordEnv: "MON_PASSWORD_ENV_VAR"
```

**Sélection multiple (checklist)** — si le champ qui porte `optionsFrom` ou `optionsUrl` est de type
`array`, les options sont rendues en cases à cocher, dans un bloc défilant avec barre de recherche :

```yaml
fields:
  - name: subnets
    label: "Sous-réseaux"
    type: array
    itemType: string
    optionsUrl: "https://api.mon-infra.com/subnets"
```

### Champs conditionnés

Un champ masqué par sa condition est aussi **exclu du document généré**. Les conditions sont des
expressions évaluées dynamiquement : comparaisons (`==`, `!=`, `<`, `>`, `===`), opérateurs logiques
(`&&`, `||`, `!`) et parenthèses.

Les autres champs se désignent par un chemin relatif ou absolu : `enable_ssl` (frère), `../enable_ssl`
(parent), `../../env`, `/env` (racine).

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

### Validation

**Format (regex)** — champs `string` :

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

`regex` est requis (doubler les antislashs en YAML/JSON), `message` est optionnel.

**Valeur, longueur et quantité (`min` / `max`)** :

| Type de champ | `min` / `max` | Comportement |
| :--- | :--- | :--- |
| `string` | Longueur du texte | Erreur si trop court ; `maxlength` empêche de dépasser `max`. |
| `integer` / `number` | Valeur numérique | La valeur est ramenée dans l'intervalle à la saisie. |
| `array` (liste) | Nombre d'éléments | Erreur sous `min` ; bouton « Ajouter » désactivé à `max`. |
| `array` (checklist) | Nombre d'options cochées | Erreur sous `min` ; cases non cochées désactivées à `max`. |
| `object` (clés dynamiques) | Nombre d'entrées | Erreur sous `min` ; bouton « Ajouter une entrée » désactivé à `max`. |

```yaml
fields:
  - name: replica_count
    type: integer
    min: 1
    max: 5
    default: 3

  - name: environment_variables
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

Les annotations se placent dans la `description` d'une variable :

- `@ignore` — exclut totalement la variable du formulaire généré.
- `@optionsFrom(<target> = <source>)` — remplit un `select` depuis une autre propriété du schéma.
  `<source>` peut être un chemin absolu (`/subnets`) ou relatif (`../`), `<target>` peut cibler un
  sous-champ d'un objet complexe.
- `@optionsUrl(<target> = <url ou JSON>)` — options chargées depuis une URL HTTP(S). Le JSON accepte
  les mêmes clés que `optionsUrl` (`url`, `path`, `ignoreSsl`, `auth`).
- `@condition(<expression>)` ou `@condition(<target> = <expression>)` — condition de visibilité.

```hcl
variable "subnet_name" {
  description = "Nom du subnet. @optionsFrom(subnet_name = /subnets)"
  type        = string
}

# URL directe (simples quotes recommandées)
variable "app_environment" {
  type        = string
  description = "Environnement cible. @optionsUrl(app_environment = 'https://api.mon-infra.com/environments')"
}

# Objet JSON complet
variable "target_network" {
  type        = string
  description = "Réseau cible. @optionsUrl(target_network = {'url': 'https://api.mon-infra.com/networks', 'path': 'project.all.networks', 'ignoreSsl': true, 'auth': {'type': 'basic', 'username': 'admin', 'passwordEnv': 'MY_NETWORKS_PASSWORD'}})"
}

variable "internal_token" {
  description = "Champ interne ignoré par le générateur. @ignore"
  type        = string
  default     = "hidden"
}
```

> Pour les schémas YAML/JSON, utilisez directement les propriétés `optionsFrom`, `optionsUrl` ou
> `condition` au niveau du champ.

---

## 📤 Les fichiers produits (`outputs`)

Un schéma déclare lui-même où va ce qu'il génère — et il peut produire **plusieurs fichiers depuis un
seul formulaire**, chacun avec son format et sa propre transformation. La question « dans quel fichier
écrire ? » n'est alors plus posée à l'utilisateur.

| Propriété | Type | Description |
| :--- | :--- | :--- |
| `path` | `string` | Chemin du fichier, relatif à la racine du dépôt. Les répertoires manquants sont créés. **Interpolable** : `apps/${app_name}/${environment}/values.yaml`. Requis dès qu'il y a plus d'une sortie. |
| `format` | `string` | `yaml`, `json` ou `hcl`. Par défaut, déduit de l'extension de `path`. |
| `template` | `object` | Optionnel. Gabarit de transformation appliqué aux valeurs. Absent : le fichier reprend les valeurs telles quelles. |
| `when` | `string` \| `boolean` | Optionnel. Le fichier n'est généré que si l'expression est vraie — sinon il est **retiré du dépôt** s'il y avait été publié. |
| `keepEmpty` | `boolean` | Optionnel, `false` par défaut. Conserve les clés dont la valeur est vide. |
| `id` | `string` | Optionnel. Clé stable de la sortie (`output-1`, `output-2`… par défaut), utilisée par `/api/format`. |
| `name` | `string` | Optionnel. Libellé de l'onglet d'aperçu. |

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

Un exemple complet est fourni dans
[`examples/multi-outputs-schema.yaml`](examples/multi-outputs-schema.yaml).

**Ce qui part et ce qui ne part pas se lit dans la liste d'aperçu.** Les fichiers qu'aucune valeur ne
produit (condition `when` non remplie) sont regroupés derrière un séparateur nommé. Les ouvrir
affiche la condition telle que le schéma l'écrit et ce que cela change à la publication. Un chemin
interpolé inexploitable est signalé en rouge.

> [!TIP]
> **Chemins qui suivent les valeurs.** Un `path` interpolé se déplace quand la valeur dont il dépend
> change : la publication écrit le fichier à son nouvel emplacement et **retire l'ancien du dépôt**.
> Tant qu'une interpolation ne donne rien, l'aperçu de publication refuse de partir et dit quel
> fichier n'a pas de destination.

Un schéma **sans `outputs`** — c'est le cas d'un `variables.tf` — produit un seul fichier, dont le
format se choisit dans l'interface et dont le chemin est demandé à l'ouverture du projet Git.

### Gabarit de transformation (`outputs[].template`)

Sans `template`, le fichier généré est calqué sur les valeurs saisies (Input = Output). Un `template`
permet de **dissocier complètement** la structure du formulaire de celle du document final : deux
sorties peuvent présenter les mêmes valeurs de deux façons différentes.

Les directives s'écrivent en clés préfixées par `$` :

| Directive | Type | Description |
| :--- | :--- | :--- |
| `$repeat` | `string` \| `number` | Nombre d'itérations : un nombre (`3`), un nom de champ (`worker_count`) ou une expression (`"${worker_count + 1}"`). |
| `$item` | `any` | **Requis avec `$repeat`**. Modèle instancié à chaque itération. |
| `$key` | `string` | Optionnel avec `$repeat`. Génère un objet/dictionnaire au lieu d'un tableau, la clé étant évaluée à chaque itération (`vm-${_index + 1}`). |
| `$if` | `string` \| `boolean` | Condition d'inclusion du bloc. |
| `$then` | `any` | **Requis avec `$if`**. Valeur injectée si la condition est vraie. |
| `$else` | `any` | Optionnel. Valeur injectée sinon ; absent, la clé parente est omise. |
| `$value` | `string` | Évalue une expression et retourne sa valeur brute. |

**Interpolation `${…}`** — toute chaîne contenant `${...}` est évaluée dans le contexte des valeurs du
formulaire : accès direct (`${env}`), notation pointée (`${disque.taille_go}`), arithmétique
(`${worker_count * vm_cpu}`), ternaires (`${_index === 0 ? 'primary' : 'worker'}`).

**Variables de boucle** — dans `$item` et `$key` : `_index` (index 0-based) et `_count` (nombre total
d'itérations).

> [!TIP]
> **Préservation des types** : si la chaîne est constituée d'une seule expression (`"${worker_count}"`),
> le type natif (nombre, booléen) est conservé dans le document final.

```yaml
title: "Cluster Virtuel"

outputs:
  - id: cluster
    path: "infra/${env}/${project_name}.yaml"
    template:
      cluster_name: "${env}-${project_name}"

      # Liste (tableau) de serveurs
      vms:
        $repeat: worker_count
        $item:
          name: "${env}-${project_name}-vm${_index + 1}"
          role: "${_index === 0 ? 'primary' : 'worker'}"
          cpu: "${vm_cpu}"

          # Bloc inclus si disque_supplementaire n'est pas vide
          extra_disk:
            $if: disque_supplementaire
            $then:
              size_gb: "${disque_supplementaire.taille_go}"
              type: "${disque_supplementaire.type_disque}"

      # Map (dictionnaire) dynamique via $key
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

## ☸️ Déploiement Kubernetes

### Helm Chart (recommandé)

La configuration se définit sous la racine `app` du `values.yaml` (ou via `--set`).

**Mono-configuration (inline, par défaut) :**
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
          fields:
            - name: app_name
              label: "Nom de l'application"
              type: string
              default: "my-app"
              required: true
```

**Multi-configurations (inline + Git) :**
```yaml
app:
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

**Mode répertoire (scan d'un dossier monté) :**
```yaml
app:
  configsDir: "/app/config"   # y monter le ConfigMap/Secret portant les schémas
```

#### Activer la couche projets Git

Déclarez vos forges dans les values : le chart crée le ConfigMap, le monte et renseigne toutes les
variables d'environnement de la couche projets.

```yaml
app:
  gitProviders:
    enabled: true
    providers:
      - id: gitlab-interne
        name: GitLab Interne
        type: gitlab
        baseUrl: https://gitlab.example.com
        # Bouton « Se connecter avec GitLab ». Le secret client vient d'un
        # Secret : la déclaration, elle, devient un ConfigMap.
        oauth:
          clientId: abcdef0123456789
          existingSecret:
            name: formatter-oauth   # kubectl create secret generic formatter-oauth --from-literal=clientSecret=…
            key: clientSecret       # défaut
          scopes: [api]
        # false si le grant OAuth password est désactivé ou la 2FA imposée :
        # la connexion se fera alors uniquement par jeton personnel.
        allowPasswordLogin: true
        roots:
          - group:1234
          - { type: group, id: plateforme/applications }
          - { type: project, id: infra/socle-k8s, name: Socle K8s }
```

**Clé de session** — `SESSION_SECRET` n'a pas à être fournie : le chart génère une clé aléatoire à la
première installation, la stocke dans le Secret `<release>-session` et la relit à chaque
`helm upgrade` pour ne pas invalider les sessions en cours.

```yaml
app:
  gitProviders:
    session:
      secret: ""                    # (défaut) généré par le chart, stable entre upgrades
      # secret: "ma-cle-explicite"  # valeur imposée
      # existingSecret:             # Secret que vous gérez vous-même (prioritaire)
      #   name: formatter-session
      #   key: SESSION_SECRET
```

> ⚠️ **En GitOps** (ArgoCD, Flux), le chart est rendu hors du cluster : la relecture du Secret est
> impossible et une nouvelle clé serait générée à chaque synchronisation, déconnectant les
> utilisateurs. Utilisez alors `existingSecret` (ou `secret`).

Pour une déclaration gérée hors du chart :

```yaml
app:
  gitProviders:
    enabled: true
    existingConfigMap:
      name: mes-forges-gitlab
      key: providers.yml    # .yml/.yaml → YAML ; .json → JSON
```

Dans ce mode, relancez les pods après modification du ConfigMap
(`kubectl rollout restart deploy/<release>-formatter`).

#### Commandes d'installation

```bash
# Valeurs par défaut (schéma exemple inline)
helm install my-form ./helm

# Depuis le registre OCI
helm install my-formatter oci://ghcr.io/ookami-git/charts/formatter --version 1.2.3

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
```

#### Paramètres Helm

| Paramètre | Description | Défaut |
|---|---|---|
| `replicaCount` | Nombre de réplicas | `1` |
| `image.repository` | Image Docker | `ghcr.io/ookami-git/formatter` |
| `image.tag` | Tag de l'image | `appVersion` du chart |
| `app.port` | Port d'écoute | `3000` |
| `app.configsDir` | Répertoire à scanner pour charger plusieurs configurations | `""` |
| `app.configs` | Liste des configurations gérées par l'application | (1 configuration inline) |
| `app.configs[].id` | ID unique de la configuration (utilisé dans l'URL) | `default` |
| `app.configs[].name` | Nom affiché dans le sélecteur | `Configuration principale` |
| `app.configs[].source` | `inline` \| `configmap` \| `secret` \| `url` \| `git` | `inline` |
| `app.configs[].inline.schema` | Schéma YAML défini en ligne | Schéma exemple |
| `app.configs[].configmap.name` / `.key` | ConfigMap existant et clé du schéma | `""` / `schema.yaml` |
| `app.configs[].secret.name` / `.key` | Secret existant et clé du schéma | `""` / `schema.yaml` |
| `app.configs[].url.address` / `.ignoreSsl` | URL du schéma et vérification SSL | `""` / `false` |
| `app.configs[].git.repoUrl` | URL du dépôt Git | `""` |
| `app.configs[].git.branch` | Branche à cloner | `main` |
| `app.configs[].git.configPath` | Chemin du fichier dans le dépôt | `variables.tf` |
| `app.configs[].git.token` | Token Git (crée un Secret automatiquement) | `""` |
| `app.configs[].git.existingTokenSecret` | Secret existant contenant `GIT_TOKEN` | `""` |
| `app.gitProviders.enabled` | Activer la couche projets Git | `false` |
| `app.gitProviders.providers` | Déclaration des forges et de leurs racines | `[]` |
| `app.gitProviders.existingConfigMap.name` / `.key` | ConfigMap existant portant la déclaration | `""` / `providers.yml` |
| `app.gitProviders.session.secret` | Clé de chiffrement des sessions. Vide → générée par le chart | `""` |
| `app.gitProviders.session.existingSecret.name` / `.key` | Secret existant portant la clé (prioritaire) | `""` / `SESSION_SECRET` |
| `app.gitProviders.session.ttlHours` | Durée de vie d'une session Git (heures) | `8` |
| `app.gitProviders.session.cookieSecure` | `auto` \| `true` \| `false` | `auto` |
| `app.gitProviders.providers[].oauth.clientId` | Identifiant de l'application OAuth déclarée sur la forge | — |
| `app.gitProviders.providers[].oauth.existingSecret.name` / `.key` | Secret portant le secret client | `""` / `clientSecret` |
| `app.gitProviders.publicBaseUrl` | Adresse publique servant d'adresse de retour OAuth | `""` (déduite de l'ingress) |
| `app.gitProviders.workBranch` | Branche de travail recevant les éditions | `formatter` |
| `app.gitProviders.manifestPath` | Nom du fichier de configuration projet | `.formatter.yml` |
| `app.gitProviders.lockTtlMs` | Expiration d'un verrou de champ abandonné (ms) | `120000` |
| `app.gitProviders.draftTtlMs` | Conservation d'un brouillon partagé (ms) | `1800000` |
| `app.gitProviders.gitTimeoutMs` / `httpTimeoutMs` | Délais Git et API de la forge (ms) | `120000` / `30000` |
| `extraEnv` / `extraVolumes` / `extraVolumeMounts` | Ajouts au Deployment | `[]` |
| `service.type` / `service.port` | Service Kubernetes | `ClusterIP` / `80` |
| `ingress.enabled` / `ingress.className` | Ingress | `false` / `""` |
| `resources.limits.cpu` / `.memory` | Limites | `200m` / `256Mi` |

### Manifestes YAML bruts

`k8s/deployment.yaml` contient un déploiement complet (ConfigMap + Deployment + Service) :

```bash
kubectl apply -f k8s/deployment.yaml
kubectl port-forward svc/formatter-service 3000:80
```

### Healthcheck

L'endpoint `/healthz` est prévu pour les probes *liveness* et *readiness* de Kubernetes.

### Versions et images

L'image est publiée sur **GitHub Container Registry** (`ghcr.io/ookami-git/formatter`) et le chart sur
`oci://ghcr.io/ookami-git/charts/formatter`, tous deux tagués `X.Y.Z` (plus `X.Y`, `X` et `latest`
pour l'image). Les versions suivent les Conventional Commits : `fix:` publie un patch, `feat:` une
version mineure, `feat!:` une version majeure.

---

## 🔌 API REST de formatage

### Formater des données (`POST /api/format`)

Formate des données brutes avec un schéma fourni en direct ou une configuration préconfigurée sur le
serveur. Les paramètres se passent en query string ou dans le corps JSON
(`Content-Type: application/json`).

| Propriété | Type | Description |
|---|---|---|
| `config` ou `configId` | `string` | *(Optionnel)* ID d'une configuration du serveur. |
| `schema` | `object` \| `string` | *(Optionnel, corps uniquement)* Schéma brut JSON ou YAML. Utilisé si aucun `config` n'est fourni. |
| `output` | `string` | *(Optionnel)* Sortie voulue : son `id` ou son rang à partir de 1. Par défaut, la première. Sortie inconnue → `404` ; condition `when` non remplie → `409`. |
| `format` | `string` | *(Optionnel)* Force `yaml`, `json` ou `hcl`/`tfvars`. |
| `keepEmpty` | `boolean` | *(Optionnel)* Conserve les valeurs vides. |

**Données du formulaire** — enveloppées dans `input`, `data` ou `formData`, ou placées directement à
la racine du corps JSON (les propriétés `config`, `schema`… sont alors ignorées). Les valeurs par
défaut du schéma sont fusionnées récursivement avec les valeurs fournies.

**Exemple 1 — paramètres en query string, valeurs à la racine :**

`POST http://localhost:3000/api/format?config=schema&format=yaml`

```json
{
  "appName": "mon-app",
  "replicaCount": 3,
  "enableIngress": false
}
```

Réponse (`text/yaml`) :

```yaml
appName: mon-app
replicaCount: 3
port: 8080
environment: production
enableIngress: false
```

**Exemple 2 — enveloppe JSON complète :**

`POST http://localhost:3000/api/format`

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
  "input": { "env": "prod", "name": "api", "count": 2 },
  "output": "cluster"
}
```

Réponse (`application/json`) :

```json
{ "cluster": "prod-api", "replicas": 2 }
```

En cas d'erreur (`400` / `500`) : `{ "error": "Configuration 'invalide' non trouvée." }`

### Récupérer la structure du formulaire (`GET /api/form`)

Renvoie la description pure du formulaire (titre, description, `fields`), sans rien de ce qui décrit
les fichiers produits.

| Paramètre | Type | Description |
|---|---|---|
| `config` | `string` | *(Optionnel)* ID de la configuration. Par défaut, la configuration par défaut. |
| `branch` | `string` | *(Optionnel)* Branche à interroger pour une configuration Git. |
| `refresh` | `boolean` | *(Optionnel)* Force la mise à jour du dépôt de schémas. |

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

Pour un schéma multi-documents, la réponse est un tableau `[{ "tabName": …, "schema": { … } }]`.

### Lister les schémas déclarés (`GET /api/configs`)

Renvoie la liste des schémas servis par l'instance **sans en charger aucun** : ni clonage, ni appel
distant.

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

### Lister les versions d'un schéma (`GET /api/branches`)

Branches et tags du dépôt qui héberge un schéma, avec la branche déclarée par l'administrateur.

| Paramètre | Type | Description |
|---|---|---|
| `config` | `string` | *(Optionnel)* ID de la configuration. Par défaut, la configuration par défaut. |

```json
{ "success": true, "branches": ["main", "feat/v3"], "tags": ["v2.3.0"], "defaultBranch": "main" }
```

`400` si la configuration n'est pas servie par Git, `404` si l'`id` demandé n'existe pas.

---

## 📄 License

MIT
