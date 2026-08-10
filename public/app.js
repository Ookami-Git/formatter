// State Management
let appSchema = null; // Can be a single schema object or an array of { tabName, schema }
let currentFormat = 'json';
let isMultiDoc = false;
let activeTabIndex = 0;
let tabDataCache = []; // Cache for form state per tab
let currentConfigMeta = null;
let activeConfigId = '';
const collapsedPaths = new Set();
let hasUnsavedChanges = false;

// Une route de projet Git (/edit/<mode>/git/…) est honorée par projects.js : le
// schéma vient alors de .formatter.yml. On diffère l'affichage pour ne pas
// montrer puis remplacer un formulaire.
let deepLinkBootPending = false;
let deepLinkBootTimer = null;

/* ==================================================================== *
 * Écran d'attente d'ouverture
 *
 * Le voile est posé dès l'analyse du document (script en tête de `<body>`) :
 * une adresse d'édition ouvre sur une attente nommée, jamais sur l'accueil,
 * où l'utilisateur chercherait où cliquer pendant que le projet se charge.
 * Il est levé par ce qui prend le relais : le formulaire, une fenêtre de
 * connexion, ou l'accueil quand l'ouverture échoue.
 * ==================================================================== */

// Une attente sans issue est pire que l'accueil : passé ce délai, la sortie de
// secours (un lien vers `/`, qui recharge la page) est proposée sans attendre
// le garde-fou.
const BOOT_ESCAPE_DELAY = 8000;
let bootEscapeTimer = null;

function showBootLoader(title, detail) {
  const loader = document.getElementById('boot-loader');
  if (!loader) return;

  const elTitle = document.getElementById('boot-loader-title');
  const elDetail = document.getElementById('boot-loader-detail');
  const elEscape = document.getElementById('boot-loader-escape');
  if (elTitle) elTitle.textContent = title || 'Ouverture…';
  if (elDetail) elDetail.textContent = detail || '';
  if (elEscape) elEscape.style.display = 'none';

  loader.style.display = 'flex';

  clearTimeout(bootEscapeTimer);
  bootEscapeTimer = setTimeout(() => {
    if (elEscape) elEscape.style.display = '';
  }, BOOT_ESCAPE_DELAY);
}

function hideBootLoader() {
  clearTimeout(bootEscapeTimer);
  const loader = document.getElementById('boot-loader');
  if (loader) loader.style.display = 'none';
}

// La couche projets lève le voile dès qu'une fenêtre demande une action.
window.AppBoot = { show: showBootLoader, hide: hideBootLoader };

/**
 * Rend la main au démarrage standard.
 * @param {boolean} handled La couche projets a-t-elle ouvert le projet ?
 */
function completeDeepLinkBoot(handled) {
  if (!deepLinkBootPending) return Promise.resolve(false);
  deepLinkBootPending = false;
  clearTimeout(deepLinkBootTimer);
  hideBootLoader();

  if (handled) return Promise.resolve(true);

  // Le projet demandé n'a pas pu être ouvert : l'utilisateur reprend la main
  // depuis l'accueil, où la raison lui est affichée.
  showHome();
  return Promise.resolve(false);
}

function markConfigDirty() {
  hasUnsavedChanges = true;
}

function clearConfigDirty() {
  hasUnsavedChanges = false;
}

window.addEventListener('beforeunload', (event) => {
  if (!hasUnsavedChanges) return;
  event.preventDefault();
  event.returnValue = '';
});

// DOM Elements
const elAppTitle = document.getElementById('app-title');
const elAppDescription = document.getElementById('app-description');
const elConfigPath = document.getElementById('config-path');
const elSchemaStatus = document.getElementById('schema-status');
const elAppVersion = document.getElementById('app-version');
const elBtnRefresh = document.getElementById('btn-refresh');
const elBtnHome = document.getElementById('btn-home');
const elHdrMark = document.getElementById('hdr-mark');
const elForgeLink = document.getElementById('project-forge-link');
const elBtnMore = document.getElementById('btn-more');
const elMenuMore = document.getElementById('menu-more');
const elHomeView = document.getElementById('home-view');
const elFormFieldsContainer = document.getElementById('form-fields-container');

const elCodeOutput = document.getElementById('code-output');
const elBtnCopy = document.getElementById('btn-copy');
const elCopyText = document.getElementById('copy-text');
const elChkKeepEmpty = document.getElementById('chk-keep-empty');
const elChkKeepEmptyGraph = document.getElementById('graph-chk-keep-empty');
const elTabBarContainer = document.getElementById('tab-bar-container');

// Sync / Import elements
const elSyncImportContainer = document.getElementById('sync-import-container');
const elContentSyncGit = document.getElementById('content-sync-git');
const elContentSyncManual = document.getElementById('content-sync-manual');

const elImportTextarea = document.getElementById('import-textarea');
const elBtnApplyImport = document.getElementById('btn-apply-import');
let importModeActive = false;

// Git branch selector elements
const elBranchSelectorContainer = document.getElementById('branch-selector-container');
const elSelectGitBranch = document.getElementById('select-git-branch');

// Config selector elements
const elConfigSelectorContainer = document.getElementById('config-selector-container');
const elSelectConfig = document.getElementById('select-config');

// Error View elements
const elErrorView = document.getElementById('error-view');
const elErrorMessage = document.getElementById('error-message');
const elBtnErrorRetry = document.getElementById('btn-error-retry');
const elModeSwitch = document.querySelector('.mode-switch');
const elWarningsBanner = document.getElementById('warnings-banner');
const elWarningsList = document.getElementById('warnings-list');
const elBtnCloseWarnings = document.getElementById('btn-close-warnings');

// Format Buttons
const elFormatYaml = document.getElementById('format-yaml');
const elFormatJson = document.getElementById('format-json');
const elFormatHcl = document.getElementById('format-hcl');
const formatButtons = [elFormatYaml, elFormatJson, elFormatHcl];

// Initialize Application
document.addEventListener('DOMContentLoaded', () => {
  const route = window.AppRouter ? AppRouter.initial : { name: 'home' };

  if (route.name !== 'edit') {
    // Rien de demandé : l'application s'ouvre sur son point de départ.
    hideBootLoader();
    showHome({ keepUrl: true });
  } else if (route.source === 'git') {
    // L'ouverture est menée par la couche projets : le schéma vient du dépôt.
    // L'accueil est préparé sous le voile, pour être prêt si elle échoue.
    deepLinkBootPending = true;
    showHome({ keepUrl: true });
    announceProjectOpening(route);
    // Garde-fou : couche projets absente, session expirée sans retour, réseau
    // muet… l'application ne doit pas rester bloquée sur ce message.
    deepLinkBootTimer = setTimeout(() => completeDeepLinkBoot(false), 20000);
  } else {
    // Le schéma peut demander un clonage côté serveur : l'éditeur n'apparaît
    // qu'une fois le formulaire construit, jamais vide entre-temps.
    showBootLoader('Chargement du schéma…', route.configId || '');
    showEditor();
    loadConfig(false)
      .then(() => {
        if (window.AppRouter) AppRouter.applyView(route);
      })
      .finally(hideBootLoader);
  }

  loadApplicationVersion();
  initGitSyncUI();
  initHomeUI();

  // Set up event listeners
  elBtnRefresh.addEventListener('click', async () => {
    const projectOpen = !!(window.FormatterProjects && FormatterProjects.isOpen());
    // Le dépôt du schéma est cloné une fois côté serveur et le projet impose le
    // même à tout le monde : recharger sert le salon entier, et le formulaire est
    // reconstruit chez chacun. La saisie est conservée, mais un champ que le
    // nouveau schéma ne déclare plus emporte sa valeur : celui qui clique doit le
    // savoir avant, il n'agit pas que pour lui.
    const shared = projectOpen
      && !!(window.FormatterRealtime && FormatterRealtime.isConnected());
    // Seul dans le salon, l'avertissement ne parle que de soi : il n'y a pas
    // d'autre formulaire à reconstruire.
    const others = shared ? FormatterRealtime.otherParticipants() : 0;

    const warning = others > 0
      ? "Recharger le schéma va reconstruire le formulaire — le vôtre et celui des "
        + `${others} autre(s) participant(s) — sur la structure de son dépôt. Vos valeurs sont `
        + "conservées, sauf celles dont le champ a disparu du schéma. Voulez-vous continuer ?"
      : "Recharger le schéma va reconstruire le formulaire sur la structure de son dépôt. Vos "
        + "valeurs sont conservées, sauf celles dont le champ a disparu du schéma. Voulez-vous continuer ?";
    if (!confirm(warning)) return;

    branchesLoaded = false; // Reset branches cache on manual refresh
    urlOptionsCache.clear(); // Clear url options cache on manual refresh

    // Un projet ouvert impose son schéma : le rechargement doit le respecter,
    // alors que l'adresse ne désigne plus de schéma.
    const override = projectOpen ? FormatterProjects.schemaOverride() : null;
    const reloaded = await reloadSchemaKeepingValues(override);

    // Les autres participants travaillent encore sur l'ancienne structure : sans
    // cette annonce, ils n'avaient que le rafraîchissement de leur page pour s'en
    // apercevoir. Un schéma devenu illisible n'est en revanche annoncé à
    // personne : il n'y a rien à reconstruire chez eux, et leur formulaire est
    // encore debout.
    if (shared && reloaded) FormatterRealtime.announceSchemaReload();
  });
  elBtnCopy.addEventListener('click', copyToClipboard);
  elChkKeepEmpty.addEventListener('change', onKeepEmptyChanged);
  if (elChkKeepEmptyGraph) elChkKeepEmptyGraph.addEventListener('change', onKeepEmptyChanged);
  elFormFieldsContainer.addEventListener('input', markConfigDirty);
  elFormFieldsContainer.addEventListener('change', markConfigDirty);

  // Sync / Import event listeners
  if (elBtnApplyImport) {
    elBtnApplyImport.addEventListener('click', applyImport);
  }
  if (elBtnErrorRetry) {
    elBtnErrorRetry.addEventListener('click', () => {
      loadConfig(false);
    });
  }
  if (elBtnCloseWarnings && elWarningsBanner) {
    elBtnCloseWarnings.addEventListener('click', () => {
      elWarningsBanner.style.display = 'none';
    });
  }

  // Même schéma, autre branche : sa structure peut différer, mais la saisie garde
  // son sens et n'a pas à être refaite.
  elSelectGitBranch.addEventListener('change', () => {
    const selectedBranch = elSelectGitBranch.value;
    if (selectedBranch) {
      localStorage.setItem(schemaBranchKey(activeConfigId), selectedBranch);
      reloadSchemaKeepingValues();
    }
  });

  // Config selector
  if (elSelectConfig) {
    elSelectConfig.addEventListener('change', () => {
      const selectedConfigId = elSelectConfig.value;
      if (!selectedConfigId) return;

      if (window.AppRouter) {
        AppRouter.navigate(
          { name: 'edit', mode: currentEditMode(), source: 'local', configId: selectedConfigId },
          { push: true }
        );
      }

      branchesLoaded = false;
      urlOptionsCache.clear();
      loadConfig(false);
    });
  }

  // Sortie unique de l'éditeur : cette flèche vaut aussi bien pour un schéma
  // seul que pour un projet Git ouvert, qu'elle referme au passage. C'est ce qui
  // permet de n'avoir ni bouton « Accueil » ni croix « Fermer le projet ».
  if (elBtnHome) {
    elBtnHome.addEventListener('click', () => {
      if (!confirmLeaveEditor()) return;
      if (window.FormatterProjects && FormatterProjects.isOpen()) FormatterProjects.close();
      showHome({ push: true });
    });
  }

  initMoreMenu();

  // Boutons Précédent / Suivant du navigateur
  if (window.AppRouter) AppRouter.onNavigate(handleRouteChange);


  formatButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      setFormat(btn.dataset.format);
    });
  });
});

/* ==================================================================== *
 * Écrans : accueil et édition
 *
 * L'accueil est le point de départ de l'application. L'éditeur n'est atteint
 * qu'avec un point de départ choisi : un projet Git, ou un schéma.
 * ==================================================================== */

let currentView = 'home'; // 'home' | 'editor'

function currentEditMode() {
  return typeof currentMode !== 'undefined' ? currentMode : 'graph';
}

/**
 * Affiche l'écran d'accueil.
 * @param {{push?: boolean, keepUrl?: boolean}} options `push` empile une entrée
 *        d'historique (retour volontaire à l'accueil) ; `keepUrl` laisse
 *        l'adresse intacte (démarrage, ou navigation déjà effectuée par le
 *        navigateur).
 */
function showHome(options = {}) {
  currentView = 'home';

  const mainView = document.getElementById('main-form-view');
  const graphView = document.getElementById('graph-view');
  if (mainView) mainView.style.display = 'none';
  if (graphView) graphView.classList.remove('active');
  if (elErrorView) elErrorView.style.display = 'none';
  if (elHomeView) elHomeView.style.display = 'block';
  document.body.classList.add('home-active');

  // Le message de la visite précédente (échec d'ouverture, ouverture en cours)
  // ne survit pas au retour sur l'accueil.
  const homeStatus = document.getElementById('home-status');
  if (homeStatus) homeStatus.style.display = 'none';

  elAppTitle.textContent = 'Formulaire Dynamique';
  elAppTitle.title = '';
  elAppDescription.textContent = 'Générateur de configuration';
  if (elHdrMark) elHdrMark.textContent = '⚡';
  if (elForgeLink) elForgeLink.style.display = 'none';
  if (elConfigPath) elConfigPath.textContent = '';

  if (!options.keepUrl && window.AppRouter) {
    AppRouter.navigate({ name: 'home' }, { push: !!options.push });
  }

  loadHomeConfigs();

  // La couche projets rend son propre bloc : elle peut être prête avant comme
  // après cet affichage.
  window.dispatchEvent(new CustomEvent('app-home-shown'));
}

function showEditor() {
  currentView = 'editor';
  if (elHomeView) elHomeView.style.display = 'none';
  document.body.classList.remove('home-active');
  applyModeVisibility();
  updateEditorActions();
}

// L'un des deux écrans d'édition est visible, jamais les deux : le mode courant
// tranche, et à défaut la classe déjà posée sur la vue graphique.
function applyModeVisibility() {
  const mainView = document.getElementById('main-form-view');
  const graphView = document.getElementById('graph-view');
  const wantsGraph = (typeof currentMode !== 'undefined')
    ? currentMode === 'graph'
    : !!(graphView && graphView.classList.contains('active'));

  if (wantsGraph) {
    if (mainView) mainView.style.display = 'none';
    if (graphView) graphView.classList.add('active');
  } else {
    if (graphView) graphView.classList.remove('active');
    if (mainView) mainView.style.display = '';
  }
}

// La couche projets bascule d'écran à l'ouverture et à la fermeture d'un projet.
window.AppViews = { showHome, showEditor };

// Quitter l'éditeur emporte les saisies non publiées : on ne le fait pas dans
// le dos de l'utilisateur. Un projet Git ouvert est refermé du même geste, ce
// qui vaut confirmation même sans saisie en cours.
function confirmLeaveEditor() {
  if (currentView !== 'editor') return true;

  const projectOpen = !!(window.FormatterProjects && FormatterProjects.isOpen());
  if (!hasUnsavedChanges && !projectOpen) return true;

  return confirm(projectOpen
    ? 'Fermer le projet et revenir à l’accueil ? Les modifications non publiées seront perdues.'
    : 'Revenir à l’accueil ? Les modifications non publiées seront perdues.');
}

/* ==================================================================== *
 * Menu « … » de l'en-tête
 *
 * Tout ce qui n'est ni la vue, ni l'action du moment, y descend : importer,
 * recharger le schéma, régler le projet, changer sa branche source, supprimer
 * sa copie locale. Chaque entrée porte une phrase qui dit ce qu'elle fait —
 * c'est ce qui évite deux boutons voisins nommés par des synonymes.
 * ==================================================================== */

function setMoreMenuOpen(open) {
  if (!elBtnMore || !elMenuMore) return;
  elMenuMore.hidden = !open;
  elBtnMore.setAttribute('aria-expanded', String(open));

  // L'infobulle native du navigateur s'affiche sous le curseur, donc par-dessus
  // le panneau ouvert, et aucun z-index ne la déplace : elle est retirée le temps
  // de l'ouverture. `aria-label` reste, la commande garde son nom accessible.
  if (open) {
    elBtnMore.removeAttribute('title');
  } else {
    elBtnMore.title = 'Autres actions';
  }
}

function initMoreMenu() {
  if (!elBtnMore || !elMenuMore) return;

  elBtnMore.addEventListener('click', event => {
    event.stopPropagation();
    setMoreMenuOpen(elMenuMore.hidden);
  });

  // Une commande choisie referme le menu : la fenêtre qu'elle ouvre, ou la
  // confirmation qu'elle demande, prend le relais.
  elMenuMore.addEventListener('click', event => {
    if (event.target.closest('.hdr-menu-item')) setMoreMenuOpen(false);
  });

  document.addEventListener('click', event => {
    if (!elMenuMore.hidden && !event.target.closest('.hdr-menu')) setMoreMenuOpen(false);
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !elMenuMore.hidden) {
      setMoreMenuOpen(false);
      elBtnMore.focus();
    }
  });
}

/**
 * Navigation par les boutons Précédent / Suivant du navigateur.
 * @param {object} target Route désignée par l'entrée d'historique.
 */
function handleRouteChange(target) {
  const projectOpen = !!(window.FormatterProjects && FormatterProjects.isOpen());
  const context = projectOpen ? FormatterProjects.context() : null;

  // Retour sur le projet déjà ouvert : un projet impose son schéma et porte des
  // saisies non publiées. Seule la vue est rejouée, jamais un rechargement.
  if (target.name === 'edit' && target.source === 'git' && context
    && context.providerId === target.providerId
    && context.projectPath === target.projectPath
    && (!target.branch || context.sourceBranch === target.branch)) {
    AppRouter.applyView(target);
    return;
  }

  if (projectOpen) {
    if (!confirmLeaveEditor()) {
      // L'utilisateur reste : l'adresse redécrit le projet ouvert.
      AppRouter.syncView();
      return;
    }
    FormatterProjects.close();
  }

  if (target.name !== 'edit') {
    showHome({ keepUrl: true });
    return;
  }

  if (target.source === 'git') {
    // La couche projets rend elle-même compte de son échec sur l'accueil.
    showHome({ keepUrl: true });
    announceProjectOpening(target);
    // `openAt` ne rejette pas : succès comme échec, l'attente se termine ici.
    FormatterProjects.openAt({
      providerId: target.providerId,
      projectPath: target.projectPath,
      branch: target.branch
    }).then(hideBootLoader);
    return;
  }

  showEditor();
  if ((target.configId || '') !== (activeConfigId || '')) {
    branchesLoaded = false;
    urlOptionsCache.clear();
    showBootLoader('Chargement du schéma…', target.configId || '');
    loadConfig(false)
      .then(() => AppRouter.applyView(target))
      .finally(hideBootLoader);
    return;
  }
  AppRouter.applyView(target);
}

/* ==================================================================== *
 * Points de départ sans projet Git déclaré
 * ==================================================================== */

let homeConfigsLoaded = false;

// La liste des schémas est demandée sans en charger aucun : l'accueil ne doit
// déclencher ni clonage, ni appel distant.
async function loadHomeConfigs() {
  if (homeConfigsLoaded) return;

  const selects = [
    document.getElementById('home-blank-config'),
    document.getElementById('home-manual-config')
  ].filter(Boolean);
  if (selects.length === 0) return;

  try {
    const response = await fetch('/api/configs');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json();
    if (!result.success || !Array.isArray(result.configs) || result.configs.length === 0) {
      throw new Error(result.error || 'Aucun schéma déclaré.');
    }

    selects.forEach(select => {
      select.innerHTML = '';
      result.configs.forEach(config => {
        const option = document.createElement('option');
        option.value = config.id;
        option.textContent = config.name;
        option.title = config.description || '';
        select.appendChild(option);
      });
    });
    homeConfigsLoaded = true;
  } catch (error) {
    console.warn('Liste des schémas indisponible :', error.message);
    selects.forEach(select => {
      select.innerHTML = '<option value="">Schémas indisponibles</option>';
    });
  }
}

/**
 * Démarre hors Git sur un schéma déclaré.
 * @param {string} configId
 */
async function startWithoutProject(configId) {
  if (!configId) return false;

  if (window.AppRouter) {
    AppRouter.navigate(
      { name: 'edit', mode: currentEditMode(), source: 'local', configId },
      { push: true }
    );
  }

  // Nouveau point de départ : le dépôt lu précédemment n'a plus rien à voir avec
  // le schéma qui se charge, et l'écriture ne doit plus être proposée vers lui.
  repoContext = null;

  showEditor();
  branchesLoaded = false;
  urlOptionsCache.clear();
  await loadConfig(false);
  return true;
}

// Schéma retenu sur l'accueil pour un dépôt non déclaré. Il n'est chargé qu'une
// fois le dépôt lu : l'éditeur ne doit pas s'ouvrir avant que les coordonnées
// aient été saisies et acceptées.
let pendingSyncConfigId = null;

function syncHomeConfigId() {
  const select = document.getElementById('home-manual-config');
  return pendingSyncConfigId || (select ? select.value : '');
}

/**
 * Dépôt non déclaré : le paramétrage se fait en amont, sur l'accueil. La lecture
 * du fichier est ce qui fait entrer dans l'éditeur — pas l'inverse.
 * @param {string} configId Schéma choisi sur la carte.
 */
function openRepoSyncFromHome(configId) {
  pendingSyncConfigId = configId || '';
  openSyncWindow('read');

  const repoUrl = document.getElementById('sync-repo-url');
  if (repoUrl) repoUrl.focus();
}

function initHomeUI() {
  const blankButton = document.getElementById('btn-home-blank');
  const manualButton = document.getElementById('btn-home-manual');

  if (blankButton) {
    blankButton.addEventListener('click', () => {
      startWithoutProject(document.getElementById('home-blank-config').value);
    });
  }
  if (manualButton) {
    manualButton.addEventListener('click', () => {
      openRepoSyncFromHome(document.getElementById('home-manual-config').value);
    });
  }
}

async function loadApplicationVersion() {
  if (!elAppVersion) return;

  try {
    const response = await fetch('/api/version');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { version } = await response.json();
    elAppVersion.textContent = `v${version}`;
  } catch (error) {
    elAppVersion.textContent = 'v?';
    console.warn('Impossible de charger la version de l’application :', error.message);
  }
}

// Toggle UI views on success or error of loading schema config
function updateUIForError(error) {
  // La raison de l'échec est à l'écran : plus rien ne justifie d'attendre.
  hideBootLoader();

  const mainView = document.getElementById('main-form-view');
  const graphView = document.getElementById('graph-view');
  if (mainView) mainView.style.display = 'none';
  if (graphView) graphView.classList.remove('active');
  if (elHomeView) elHomeView.style.display = 'none';
  document.body.classList.remove('home-active');

  if (elModeSwitch) {
    elModeSwitch.classList.add('disabled');
  }

  displayWarnings([]); // Hide warnings on fatal error

  if (elErrorView && elErrorMessage) {
    elErrorMessage.textContent = error.message || String(error);
    elErrorView.style.display = 'flex';
  }
}

function updateUIForSuccess() {
  if (elErrorView) {
    elErrorView.style.display = 'none';
  }

  if (elModeSwitch) {
    elModeSwitch.classList.remove('disabled');
  }

  applyModeVisibility();
}

/**
 * Route de projet Git : l'accueil reste affiché, avec l'annonce de l'ouverture
 * en cours. L'éditeur n'apparaît qu'une fois le projet chargé — et si
 * l'ouverture échoue, la raison s'affiche là où l'utilisateur peut agir.
 * @param {object} route
 */
function announceProjectOpening(route) {
  // Le voile porte l'attente ; le message d'accueil reste écrit dessous, pour
  // le cas où une fenêtre de connexion le fait tomber.
  showBootLoader('Ouverture du projet…', route.projectPath || '');

  const status = document.getElementById('home-status');
  if (status) {
    status.style.display = 'block';
    status.className = 'projects-status projects-status-info';
    status.textContent = `Ouverture de ${route.projectPath}…`;
  }
  setStatus('Ouverture du projet…', 'orange');
}

function displayWarnings(warnings) {
  if (!elWarningsBanner || !elWarningsList) return;

  if (warnings && Array.isArray(warnings) && warnings.length > 0) {
    elWarningsList.innerHTML = '';
    warnings.forEach(warning => {
      const li = document.createElement('li');
      li.textContent = warning;
      elWarningsList.appendChild(li);
    });
    elWarningsBanner.style.display = 'block';
  } else {
    elWarningsBanner.style.display = 'none';
    elWarningsList.innerHTML = '';
  }
}

// Clé de mémorisation de la branche/tag du dépôt de schémas, par schéma.
function schemaBranchKey(configId) {
  return configId ? `active_git_branch_${configId}` : 'active_git_branch';
}

// Schéma désigné par l'adresse courante, hors projet Git (où c'est
// .formatter.yml qui l'impose).
function routeConfigId() {
  if (!window.AppRouter) return '';
  const route = AppRouter.current();
  return (route.name === 'edit' && route.source === 'local') ? (route.configId || '') : '';
}

// Load Config Schema from Backend API
/**
 * @param {boolean} forceRefresh Re-clone/re-fetch the schema source.
 * @param {{configId?: string, branch?: string}|null} override Forces a schema
 *        and a ref instead of reading them from the route and localStorage.
 *        Used when a Git project imposes its own schema via .formatter.yml.
 * @returns {Promise<boolean>} Vrai quand le formulaire a bien été reconstruit.
 *        Un schéma illisible s'affiche sur l'écran d'erreur : rien de ce qui
 *        suit un rechargement (annonce au salon, par exemple) n'a alors de sens.
 */
async function loadConfig(forceRefresh = false, override = null) {
  setLoadingState(true);

  if (elErrorView) {
    elErrorView.style.display = 'none';
  }
  if (elModeSwitch) {
    elModeSwitch.classList.remove('disabled');
  }
  displayWarnings([]); // Clear warnings on reload

  // Restore visual spinner state inside form view in case we reload after an error
  if (elFormFieldsContainer) {
    elFormFieldsContainer.innerHTML = `
      <div class="loading-spinner-container">
        <div class="spinner"></div>
        <p>Génération du formulaire...</p>
      </div>
    `;
  }

  // Temporary display restoration for the loading phase
  applyModeVisibility();

  try {
    const currentConfigId = (override && override.configId)
      ? override.configId
      : routeConfigId();

    const branchKey = schemaBranchKey(currentConfigId);
    const savedBranch = (override && override.branch !== undefined)
      ? override.branch
      : (localStorage.getItem(branchKey) || localStorage.getItem('active_git_branch'));

    let url = '/api/config?';
    if (forceRefresh) url += 'refresh=true&';
    if (savedBranch) url += `branch=${encodeURIComponent(savedBranch)}&`;
    if (currentConfigId) url += `config=${encodeURIComponent(currentConfigId)}&`;

    const response = await fetch(url);

    if (!response.ok) {
      const errRes = await response.json().catch(() => ({}));
      throw new Error(errRes.error || `HTTP error! status: ${response.status}`);
    }

    const result = await response.json();
    if (!result.success) {
      throw new Error(result.error || 'Failed to parse config');
    }

    isMultiDoc = !!result.isMultiDoc;
    activeConfigId = result.configId || '';
    // Nouveau schéma, nouvelles sorties : l'aperçu repart de la première.
    activeOutputIndex = 0;
    lastOutputs = [];
    currentConfigMeta = {
      source: result.source,
      sourceType: result.sourceType
    };

    // Render the configuration selector
    renderConfigSelector(result.configsList, result.configId);

    if (result.sourceType === 'git') {
      elBranchSelectorContainer.style.display = 'flex';
      // Load branches list from API and set select element active option
      loadGitBranches(result.gitBranch || savedBranch);
    } else {
      elBranchSelectorContainer.style.display = 'none';
    }

    if (isMultiDoc) {
      appSchema = result.data; // Array of { tabName, schema }
      activeTabIndex = 0;
      tabDataCache = appSchema.map(tabItem => getDefaultValues(tabItem.schema.fields));

      const activeSchema = appSchema[activeTabIndex].schema;

      elTabBarContainer.style.display = 'flex';
      renderTabs();

      renderForm(activeSchema.fields);
    } else {
      appSchema = result.data; // Single schema object
      isMultiDoc = false;
      tabDataCache = [];

      elTabBarContainer.style.display = 'none';
      elTabBarContainer.innerHTML = '';

      renderForm(appSchema.fields);
    }

    updateAppHeader();

    elConfigPath.textContent = result.source;
    if (result.configPath) {
      const elSyncTargetPath = document.getElementById('sync-target-path');
      if (elSyncTargetPath) {
        elSyncTargetPath.value = result.configPath;
      }
    }
    updateFormatButtons();

    // Trigger initial generation of output
    updateLiveOutput();
    refreshGraphIfActive();
    clearConfigDirty();

    setStatus('Prêt', 'green');
    updateUIForSuccess();
    displayWarnings(result.warnings);

    // La barre d'adresse décrit en permanence la position courante : elle est
    // partageable telle quelle, sans passer par le bouton dédié.
    if (window.AppRouter) AppRouter.syncView();
    return true;
  } catch (error) {
    console.error('Error loading schema:', error);
    setStatus('Erreur de chargement', 'orange');
    updateUIForError(error);
    return false;
  } finally {
    setLoadingState(false);
  }
}

// Render tabs for multi-doc YAML
function renderTabs() {
  elTabBarContainer.innerHTML = '';
  if (!isMultiDoc || !appSchema) return;

  appSchema.forEach((tabItem, index) => {
    const tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.className = 'tab-btn';
    if (index === activeTabIndex) {
      tabBtn.classList.add('active');
    }
    tabBtn.textContent = tabItem.tabName;
    tabBtn.addEventListener('click', () => switchTab(index));
    elTabBarContainer.appendChild(tabBtn);
  });
}

// Switch between dynamic schemas
function switchTab(newIndex) {
  if (newIndex === activeTabIndex) return;

  // Save current form state to cache
  tabDataCache[activeTabIndex] = extractFormData();

  activeTabIndex = newIndex;

  // Refresh tab buttons
  renderTabs();

  const activeSchema = appSchema[activeTabIndex].schema;
  updateAppHeader();

  // Re-render form with cached data
  renderForm(activeSchema.fields, tabDataCache[activeTabIndex]);

  // L'aperçu suit le document affiché : il montre son premier fichier, et non
  // celui d'un document que l'on vient de quitter.
  focusOutputOfDocument(activeTabIndex);

  updateLiveOutput();
  refreshGraphIfActive();

  // Le graphe repart de la racine : le conteneur mémorisé dans l'URL
  // appartenait au document précédent.
  if (window.AppRouter) AppRouter.syncView();
}

function pathBasename(pathStr) {
  return pathStr.split(/[\\/]/).pop();
}

function escapeForHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * L'identité de ce qui est édité, écrite une seule fois, au même endroit.
 *
 * Un projet Git ouvert est l'objet du travail : c'est son nom qui titre
 * l'en-tête, et le schéma n'est plus qu'un de ses paramètres, rappelé sur la
 * ligne de contexte. Sans projet, le titre est celui du schéma lui-même — le
 * générique « Formulaire de Configuration » ne désignait rien.
 */
function updateAppHeader() {
  const schemaTitle = appSchema
    ? (isMultiDoc
      ? (appSchema[activeTabIndex].schema.title || 'Multi-documents')
      : (appSchema.title || 'Configuration'))
    : '';

  const project = (window.FormatterProjects && FormatterProjects.identity)
    ? FormatterProjects.identity()
    : null;

  if (project) {
    if (elHdrMark) elHdrMark.textContent = '📁';
    elAppTitle.textContent = project.name;
    elAppTitle.title = project.name;

    if (elForgeLink) {
      elForgeLink.href = project.url || '#';
      elForgeLink.style.display = project.url ? '' : 'none';
    }

    elAppDescription.innerHTML = schemaTitle
      ? `${project.meta}<span class="hdr-dot">•</span>schéma <strong>${escapeForHtml(schemaTitle)}</strong>`
      : project.meta;
    return;
  }

  if (elForgeLink) elForgeLink.style.display = 'none';
  if (elHdrMark) elHdrMark.textContent = '⚡';

  if (!appSchema) return;

  elAppTitle.textContent = schemaTitle;
  elAppTitle.title = schemaTitle;

  if (currentConfigMeta) {
    const sourceName = pathBasename(currentConfigMeta.source);
    const sourceTypeLabel = currentConfigMeta.sourceType === 'git' ? 'Git' : 'Local';
    elAppDescription.innerHTML =
      `<span class="source-tag source-${currentConfigMeta.sourceType}" `
      + `title="${escapeForHtml(currentConfigMeta.source)}">`
      + `${escapeForHtml(sourceName)} (${sourceTypeLabel})</span>`;
  } else {
    elAppDescription.textContent = '';
  }
}

// Le rechargement du schéma vit dans le menu « … » : pendant l'opération, la
// commande est simplement rendue inopérante — c'est l'état du pied de page qui
// dit ce qui se passe.
function setLoadingState(isLoading) {
  if (!elBtnRefresh) return;
  elBtnRefresh.disabled = isLoading;
}

function setStatus(text, colorClass) {
  elSchemaStatus.textContent = text;
  const dot = elSchemaStatus.previousElementSibling;
  dot.className = `status-dot ${colorClass}`;
}

/* ==================================================================== *
 * Sort des valeurs vides
 *
 * Un seul réglage, un seul état. La case est présente dans les deux vues, au
 * même endroit relatif — à côté de l'aperçu dont elle change le contenu — mais
 * une seule des deux est à l'écran, et `chk-keep-empty` reste la case que tous
 * les générateurs interrogent.
 * ==================================================================== */

function setKeepEmpty(value) {
  const keep = !!value;
  if (elChkKeepEmpty) elChkKeepEmpty.checked = keep;
  if (elChkKeepEmptyGraph) elChkKeepEmptyGraph.checked = keep;
}

function onKeepEmptyChanged(event) {
  setKeepEmpty(event.target.checked);

  if (typeof currentMode !== 'undefined' && currentMode === 'graph'
      && typeof updateGraphOutput === 'function') {
    updateGraphOutput();
  } else {
    updateLiveOutput();
  }
}

// Set Output Format (YAML / JSON / HCL)
function setFormat(format) {
  currentFormat = format;
  updateFormatButtons();

  // Update class of code output for Prism
  elCodeOutput.className = `language-${format === 'hcl' ? 'hcl' : format}`;

  // If graph mode is active, update graph output too
  if (typeof currentMode !== 'undefined' && currentMode === 'graph' && typeof updateGraphOutput === 'function') {
    if (typeof graphEngine !== 'undefined' && graphEngine) graphEngine.updateGraphFormatButtons(format);
    updateGraphOutput();
  } else {
    updateLiveOutput();
  }
}

/**
 * Les boutons de format suivent la sortie affichée.
 *
 * Quand le schéma déclare ses sorties, ce sont elles qui imposent le format : les
 * boutons sont alors masqués (cf. `body.outputs-declared` dans style.css) et ne
 * servent plus qu'à montrer lequel s'applique.
 */
function updateFormatButtons() {
  const active = typeof activeOutput === 'function' ? activeOutput() : null;
  const shown = active ? active.format : currentFormat;

  formatButtons.forEach(btn => {
    if (!btn) return;
    btn.classList.toggle('active', btn.dataset.format === shown);
  });
}

// Generate the Dynamic Form
function renderForm(fields, cache = null) {
  elFormFieldsContainer.innerHTML = '';

  if (!fields || !Array.isArray(fields) || fields.length === 0) {
    elFormFieldsContainer.innerHTML = '<p class="array-empty-state">Aucun champ défini dans la configuration.</p>';
    return;
  }

  fields.forEach(field => {
    const cachedVal = cache && cache[field.name] !== undefined ? cache[field.name] : undefined;
    const fieldElement = createFieldElement(field, '', cachedVal);
    if (fieldElement) {
      elFormFieldsContainer.appendChild(fieldElement);
    }
  });

  // Attach event listener to detect live changes
  const inputs = elFormFieldsContainer.querySelectorAll('input, select, textarea');
  inputs.forEach(input => {
    input.addEventListener('input', updateLiveOutput);
    input.addEventListener('change', updateLiveOutput);
  });

  // Le formulaire vient d'être reconstruit : réafficher les verrous en cours.
  window.FormatterRealtime?.refreshLocks();
}

// Chemin de données complet d'un champ. Sert d'attribut name en mode
// formulaire et de clé de verrou pour la collaboration temps réel : le mode
// graphique doit produire exactement la même clé (cf. buildGlobalFieldsHTML
// dans graph-engine.js), sinon un champ verrouillé d'un côté reste éditable
// de l'autre.
function fieldLockKey(parentPath, fieldName) {
  const basePath = parentPath ? `${parentPath}.${fieldName}` : fieldName;
  return isMultiDoc ? `tab${activeTabIndex}.${basePath}` : basePath;
}

// Create individual form control wrapper based on field configuration
function createFieldElement(field, parentPath = '', cachedVal = undefined) {
  const fieldPath = fieldLockKey(parentPath, field.name);

  const formGroup = document.createElement('div');
  formGroup.className = 'form-group';
  formGroup.dataset.fieldName = field.name;
  formGroup.dataset.fieldType = field.type;
  formGroup.dataset.fieldPath = fieldPath;

  // Create label and description header
  const labelContainer = document.createElement('div');
  labelContainer.className = 'form-label-container';

  const labelEl = document.createElement('label');
  labelEl.className = 'form-label';
  if (field.required) {
    labelEl.classList.add('required');
  }
  labelEl.textContent = field.label || field.name;
  if (field.icon && window.ConfigIcons) {
    labelEl.insertAdjacentHTML('afterbegin', ConfigIcons.markup(field.icon, 'schema-icon'));
  }

  // Add regex badge hint if field has regex validation
  if (field.validation && field.validation.regex) {
    const regexBadge = document.createElement('span');
    regexBadge.className = 'regex-hint-badge';
    regexBadge.textContent = 'regex';
    regexBadge.title = `Pattern: ${field.validation.regex}`;
    labelEl.appendChild(regexBadge);
  }

  labelContainer.appendChild(labelEl);
  formGroup.appendChild(labelContainer);

  const isCollapsible = field.type === 'object' || field.type === 'array';
  if (isCollapsible) {
    labelContainer.classList.add('collapsible');
    
    // Add chevron SVG icon
    const chevronSpan = document.createElement('span');
    chevronSpan.className = 'chevron-wrapper';
    chevronSpan.innerHTML = `
      <svg class="collapse-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="6 9 12 15 18 9"></polyline>
      </svg>
    `;
    labelContainer.insertBefore(chevronSpan, labelContainer.firstChild);

    // Create a container for the inline preview summary
    const previewEl = document.createElement('span');
    previewEl.className = 'collapse-preview';
    previewEl.dataset.previewPath = fieldPath;
    labelContainer.appendChild(previewEl);

    // Add click handler to toggle collapse state
    labelContainer.addEventListener('click', (e) => {
      if (e.target.closest('.regex-hint-badge')) return;
      
      const collapsed = formGroup.classList.toggle('is-collapsed');
      if (collapsed) {
        collapsedPaths.add(fieldPath);
      } else {
        collapsedPaths.delete(fieldPath);
      }
      
      // Update preview text immediately
      updateCollapsePreviews();
      // Update live output
      updateLiveOutput();
    });

    // Restore collapse state if saved
    if (collapsedPaths.has(fieldPath)) {
      formGroup.classList.add('is-collapsed');
    }
  }

  if (field.optionsUrl && field.type !== 'array') {
    const selectWrapper = document.createElement('div');
    selectWrapper.style.display = 'flex';
    selectWrapper.style.gap = '8px';
    selectWrapper.style.width = '100%';

    const select = document.createElement('select');
    select.className = 'form-control';
    select.name = fieldPath;
    select.required = !!field.required;
    select.dataset.fieldBind = 'select';
    select.style.flex = '1';

    if (!field.required) {
      const emptyOption = document.createElement('option');
      emptyOption.value = '';
      emptyOption.textContent = '-- Non spécifié (optionnel) --';
      select.appendChild(emptyOption);
    }

    const loadingOption = document.createElement('option');
    loadingOption.value = '';
    loadingOption.textContent = 'Chargement des options...';
    select.appendChild(loadingOption);
    select.disabled = true;

    const finalVal = cachedVal !== undefined ? cachedVal : (field.default !== undefined ? field.default : '');
    
    loadOptionsFromUrl(field.optionsUrl, select, finalVal);

    selectWrapper.appendChild(select);

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'btn btn-secondary';
    refreshBtn.style.padding = '0 12px';
    refreshBtn.title = 'Forcer le rafraîchissement';
    refreshBtn.innerHTML = `
      <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 16px; height: 16px;">
        <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/>
      </svg>
    `;
    refreshBtn.addEventListener('click', (e) => {
      e.preventDefault();
      select.innerHTML = '';
      const loadingOpt = document.createElement('option');
      loadingOpt.value = '';
      loadingOpt.textContent = 'Chargement des options...';
      select.appendChild(loadingOpt);
      select.disabled = true;
      loadOptionsFromUrl(field.optionsUrl, select, select.value, true);
    });
    selectWrapper.appendChild(refreshBtn);

    formGroup.appendChild(selectWrapper);
    return formGroup;
  }

  if (field.optionsFrom && field.type !== 'array') {
    const select = document.createElement('select');
    select.className = 'form-control';
    select.name = fieldPath;
    select.required = !!field.required;
    select.dataset.fieldBind = 'select';
    select.dataset.optionsFrom = field.optionsFrom;

    if (!field.required) {
      const emptyOption = document.createElement('option');
      emptyOption.value = '';
      emptyOption.textContent = '-- Non spécifié (optionnel) --';
      select.appendChild(emptyOption);
    }

    const finalVal = cachedVal !== undefined ? cachedVal : (field.default !== undefined ? field.default : '');
    if (finalVal) {
      const opt = document.createElement('option');
      opt.value = finalVal;
      opt.textContent = finalVal;
      select.appendChild(opt);
      select.value = finalVal;
    } else {
      select.value = '';
    }
    formGroup.appendChild(select);
    return formGroup;
  }

  // Render based on field type
  switch (field.type) {
    case 'boolean':
      formGroup.classList.remove('form-group');
      formGroup.className = 'switch-container';
      formGroup.dataset.fieldName = field.name;
      formGroup.dataset.fieldType = field.type;

      // Re-structure switch container layout
      formGroup.innerHTML = '';

      const labelWrapper = document.createElement('div');
      labelWrapper.className = 'switch-label-wrapper';

      const switchLabel = document.createElement('span');
      switchLabel.className = 'form-label';
      switchLabel.textContent = field.label || field.name;
      if (field.icon && window.ConfigIcons) {
        switchLabel.insertAdjacentHTML('afterbegin', ConfigIcons.markup(field.icon, 'schema-icon'));
      }
      labelWrapper.appendChild(switchLabel);

      if (field.description) {
        const switchDesc = document.createElement('span');
        switchDesc.className = 'form-desc';
        switchDesc.textContent = field.description;
        labelWrapper.appendChild(switchDesc);
      }

      formGroup.appendChild(labelWrapper);

      const switchEl = document.createElement('label');
      switchEl.className = 'switch';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = fieldPath;
      checkbox.checked = cachedVal !== undefined ? cachedVal : (field.default !== undefined ? field.default : false);
      checkbox.dataset.fieldBind = 'boolean';

      const slider = document.createElement('span');
      slider.className = 'slider';

      switchEl.appendChild(checkbox);
      switchEl.appendChild(slider);
      formGroup.appendChild(switchEl);
      break;

    case 'select':
      const select = document.createElement('select');
      select.className = 'form-control';
      select.name = fieldPath;
      select.required = !!field.required;
      select.dataset.fieldBind = 'select';

      // Add empty option at the top if the field is not required
      if (!field.required) {
        const emptyOption = document.createElement('option');
        emptyOption.value = '';
        emptyOption.textContent = '-- Non spécifié (optionnel) --';
        select.appendChild(emptyOption);
      }

      if (field.options && Array.isArray(field.options)) {
        field.options.forEach(opt => {
          const option = document.createElement('option');
          if (typeof opt === 'object') {
            option.value = opt.value;
            option.textContent = opt.label || opt.value;
          } else {
            option.value = opt;
            option.textContent = opt;
          }
          select.appendChild(option);
        });
      }

      const finalSelectVal = cachedVal !== undefined ? cachedVal : (field.default !== undefined ? field.default : '');
      select.value = finalSelectVal;
      formGroup.appendChild(select);
      break;

    case 'integer':
    case 'number':
      const numInput = document.createElement('input');
      numInput.type = 'number';
      numInput.className = 'form-control';
      numInput.name = fieldPath;
      numInput.required = !!field.required;
      numInput.dataset.fieldBind = field.type;

      if (field.type === 'integer') {
        numInput.step = '1';
      } else {
        numInput.step = 'any';
      }

      Object.entries(FieldConstraints.inputAttributes(field)).forEach(([name, value]) => {
        numInput.setAttribute(name, value);
      });

      const finalNumVal = cachedVal !== undefined ? cachedVal : (field.default !== undefined ? field.default : '');
      numInput.value = finalNumVal;

      const clampValue = () => {
        if (numInput.value === '') return;
        const initialValue = numInput.value;
        const val = FieldConstraints.clampNumber(field, initialValue);
        if (!Number.isFinite(Number(val))) return;
        const corrected = String(val) !== initialValue;

        if (corrected) {
          numInput.value = val;
          updateLiveOutput();
        }
      };

      numInput.addEventListener('change', clampValue);
      numInput.addEventListener('blur', clampValue);
      clampValue();

      formGroup.appendChild(numInput);
      break;

    case 'object':
      if (field.dynamicKeys) {
        // Dynamic object keys: render as a list of named entries, each holding the same object shape.
        const objectContainer = document.createElement('div');
        objectContainer.className = 'array-container dynamic-object-container';
        objectContainer.dataset.dynamicObjectContainer = 'true';

        const entriesList = document.createElement('div');
        entriesList.className = 'array-items-list';
        entriesList.dataset.dynamicObjectEntriesList = 'true';

        const btnAddEntry = document.createElement('button');
        btnAddEntry.type = 'button';
        btnAddEntry.className = 'btn btn-secondary btn-sm';
        btnAddEntry.style.alignSelf = 'flex-start';
        btnAddEntry.textContent = 'Ajouter une entrée';

        const hasMin = field.min !== undefined && field.min !== null && field.min !== '';
        const hasMax = field.max !== undefined && field.max !== null && field.max !== '';

        let errEl = null;
        if (hasMin) {
          errEl = document.createElement('span');
          errEl.className = 'field-validation-error';
          errEl.setAttribute('aria-live', 'polite');
          errEl.style.display = 'none';
          formGroup.appendChild(errEl);
        }

        const checkObjectConstraints = () => {
          const count = entriesList.children.length;

          if (hasMin && errEl) {
            const minVal = parseInt(field.min, 10);
            if (count < minVal) {
              errEl.textContent = `Le nombre d'éléments doit être d'au moins ${minVal} (actuellement ${count})`;
              errEl.style.display = 'block';
            } else {
              errEl.style.display = 'none';
            }
          }

          if (hasMax) {
            const maxVal = parseInt(field.max, 10);
            if (count >= maxVal) {
              btnAddEntry.disabled = true;
              btnAddEntry.title = `Limite maximale de ${maxVal} entrée(s) atteinte`;
              btnAddEntry.textContent = 'Quantité max atteinte';
            } else {
              btnAddEntry.disabled = false;
              btnAddEntry.title = '';
              btnAddEntry.textContent = 'Ajouter une entrée';
            }
          }
        };

        let entryIndex = 0;
        const createEntryRow = (entryName = '', initialVal = null, insertAfterEl = null) => {
          const entryCard = document.createElement('div');
          entryCard.className = 'array-item-card dynamic-object-entry has-header';
          entryCard.dataset.dynamicObjectEntryIndex = entryIndex;

          const entryContent = document.createElement('div');
          entryContent.className = 'array-item-content';

          const keyGroup = document.createElement('div');
          keyGroup.className = 'form-group dynamic-object-key-group';
          keyGroup.dataset.fieldName = 'key';
          keyGroup.dataset.fieldType = 'string';

          const keyLabel = document.createElement('label');
          keyLabel.className = 'form-label required';
          keyLabel.textContent = field.keyLabel || 'Nom de l\'objet';
          keyGroup.appendChild(keyLabel);

          const keyInput = document.createElement('input');
          keyInput.type = 'text';
          keyInput.className = 'form-control';
          keyInput.value = entryName;
          keyInput.required = true;
          keyInput.dataset.dynamicObjectKey = 'true';
          keyGroup.appendChild(keyInput);

          entryContent.appendChild(keyGroup);

          const valueGroup = document.createElement('div');
          valueGroup.className = 'nested-object-card dynamic-object-value';
          valueGroup.dataset.fieldName = 'value';
          valueGroup.dataset.fieldType = 'object';
          valueGroup.dataset.objectContainer = 'true';

          if (field.fields && Array.isArray(field.fields)) {
            field.fields.forEach(subField => {
              const subCachedVal = initialVal && initialVal[subField.name] !== undefined ? initialVal[subField.name] : undefined;
              const subEl = createFieldElement(subField, `${fieldPath}.${entryName || 'entry'}`, subCachedVal);
              if (subEl) {
                valueGroup.appendChild(subEl);
              }
            });
          } else {
            valueGroup.innerHTML = '<p class="array-empty-state">Objet vide</p>';
          }

          const btnRemove = document.createElement('button');
          btnRemove.type = 'button';
          btnRemove.className = 'btn-remove-item';
          btnRemove.title = 'Supprimer cette entrée';
          btnRemove.innerHTML = `
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>
            </svg>
          `;

          btnRemove.addEventListener('click', () => {
            entryCard.style.animation = 'fadeIn 0.2s reverse ease-out';
            setTimeout(() => {
              entryCard.remove();
              updateEmptyState();
              checkObjectConstraints();
              updateLiveOutput();
            }, 180);
          });

          const btnDuplicate = document.createElement('button');
          btnDuplicate.type = 'button';
          btnDuplicate.className = 'btn-duplicate-item';
          btnDuplicate.title = 'Dupliquer cette entrée';
          btnDuplicate.innerHTML = `
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg>
          `;

          btnDuplicate.addEventListener('click', () => {
            if (hasMax) {
              const maxVal = parseInt(field.max, 10);
              if (entriesList.children.length >= maxVal) {
                alert(`Limite maximale de ${maxVal} entrée(s) atteinte. Impossible de dupliquer.`);
                return;
              }
            }
            const entryKey = keyInput.value.trim();
            const duplicatedKey = entryKey ? `${entryKey}_copy` : '';
            const entryValue = {};
            if (field.fields) {
              field.fields.forEach(subField => {
                const subGroup = valueGroup.querySelector(`:scope > [data-field-name="${subField.name}"]`);
                if (subGroup) {
                  const val = extractFieldValue(subGroup, subField);
                  if (val !== undefined) {
                    entryValue[subField.name] = val;
                  }
                }
              });
            }
            createEntryRow(duplicatedKey, entryValue, entryCard);
            checkObjectConstraints();
            updateLiveOutput();
          });

          const entryPath = `${fieldPath}[entry_${entryIndex}]`;

          const entryHeader = document.createElement('div');
          entryHeader.className = 'array-item-header';

          const titleWrapper = document.createElement('div');
          titleWrapper.className = 'array-item-title-wrapper';
          titleWrapper.innerHTML = `
            <svg class="collapse-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
            <span class="array-item-title">Entrée : ${entryName || '(sans nom)'}</span>
            <span class="collapse-preview" data-preview-path="${entryPath}"></span>
          `;

          const titleEl = titleWrapper.querySelector('.array-item-title');
          keyInput.addEventListener('input', () => {
            const trimmed = keyInput.value.trim();
            titleEl.textContent = `Entrée : ${trimmed || '(sans nom)'}`;
            const newKeyName = trimmed || 'entry';
            const inputs = entryCard.querySelectorAll('input, select, textarea');
            inputs.forEach(input => {
              if (input === keyInput) return;
              const currentName = input.name;
              const escapedPath = fieldPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const regex = new RegExp(`^(${escapedPath})\\.[^.]+`);
              input.name = currentName.replace(regex, `$1.${newKeyName}`);
            });
          });

          titleWrapper.addEventListener('click', () => {
            const collapsed = entryCard.classList.toggle('is-collapsed');
            if (collapsed) {
              collapsedPaths.add(entryPath);
            } else {
              collapsedPaths.delete(entryPath);
            }
            updateCollapsePreviews();
          });

          if (collapsedPaths.has(entryPath)) {
            entryCard.classList.add('is-collapsed');
          }

          const headerActions = document.createElement('div');
          headerActions.className = 'array-item-actions';
          headerActions.style.display = 'flex';
          headerActions.style.gap = '4px';
          headerActions.appendChild(btnDuplicate);
          headerActions.appendChild(btnRemove);

          entryHeader.appendChild(titleWrapper);
          entryHeader.appendChild(headerActions);
          entryCard.appendChild(entryHeader);
          entryCard.appendChild(entryContent);
          entryCard.appendChild(valueGroup);

          const newInputs = entryCard.querySelectorAll('input, select, textarea');
          newInputs.forEach(inp => {
            inp.addEventListener('input', updateLiveOutput);
            inp.addEventListener('change', updateLiveOutput);
          });

          if (insertAfterEl) {
            entriesList.insertBefore(entryCard, insertAfterEl.nextSibling);
          } else {
            entriesList.appendChild(entryCard);
          }
          entryIndex++;
          updateEmptyState();
        };

        const updateEmptyState = () => {
          const emptyState = objectContainer.querySelector(':scope > [data-dynamic-object-empty-state="true"]');
          if (entriesList.children.length === 0) {
            if (!emptyState) {
              const empty = document.createElement('div');
              empty.className = 'array-empty-state';
              empty.dataset.dynamicObjectEmptyState = 'true';
              empty.textContent = 'Aucune entrée définie.';
              objectContainer.insertBefore(empty, btnAddEntry);
            }
          } else if (emptyState) {
            emptyState.remove();
          }
        };

        const objectValues = cachedVal !== undefined ? cachedVal : field.default;
        if (objectValues && typeof objectValues === 'object' && !Array.isArray(objectValues)) {
          Object.entries(objectValues).forEach(([entryName, entryValue]) => {
            createEntryRow(entryName, entryValue);
          });
        }

        checkObjectConstraints();

        btnAddEntry.addEventListener('click', () => {
          createEntryRow();
          checkObjectConstraints();
          updateLiveOutput();
        });

        objectContainer.appendChild(entriesList);
        objectContainer.appendChild(btnAddEntry);
        formGroup.appendChild(objectContainer);

        updateEmptyState();
      } else {
        // Nested fields container
        const objectCard = document.createElement('div');
        objectCard.className = 'nested-object-card';
        objectCard.dataset.objectContainer = 'true';

        if (field.fields && Array.isArray(field.fields)) {
          field.fields.forEach(subField => {
            const subCachedVal = cachedVal && cachedVal[subField.name] !== undefined ? cachedVal[subField.name] : undefined;
            const subEl = createFieldElement(subField, fieldPath, subCachedVal);
            if (subEl) {
              objectCard.appendChild(subEl);
            }
          });
        } else {
          objectCard.innerHTML = '<p class="array-empty-state">Objet vide</p>';
        }

        formGroup.appendChild(objectCard);
      }
      break;

    case 'array': {
      const hasChoices = field.options || field.optionsFrom || field.optionsUrl;
      if (hasChoices) {
        const checklistContainer = document.createElement('div');
        checklistContainer.className = 'checklist-container';
        checklistContainer.dataset.fieldBind = 'checklist';
        checklistContainer.setAttribute('name', fieldPath);
        // La collaboration temps réel lit et écrit ce champ par son conteneur :
        // les cases ne sont que les options d'une seule valeur de type tableau,
        // qu'elle doit convertir comme le fait extractFieldValue.
        checklistContainer.dataset.fieldItemType = field.itemType || 'string';

        const searchWrapper = document.createElement('div');
        searchWrapper.style.display = 'flex';
        searchWrapper.style.gap = '8px';
        searchWrapper.style.marginBottom = '8px';

        const searchInput = document.createElement('input');
        searchInput.type = 'text';
        searchInput.className = 'form-control checklist-search';
        searchInput.placeholder = 'Rechercher...';
        // Filtre d'affichage, pas une donnée du document : le temps réel ne doit
        // ni verrouiller ce champ pour les autres, ni diffuser ce qu'on y tape.
        searchInput.dataset.rtIgnore = 'true';
        searchInput.style.flex = '1';
        searchInput.style.marginBottom = '0';
        searchWrapper.appendChild(searchInput);

        const itemsWrapper = document.createElement('div');
        itemsWrapper.className = 'checklist-items-wrapper';
        itemsWrapper.style.maxHeight = '200px';
        itemsWrapper.style.overflowY = 'auto';
        itemsWrapper.style.border = '1px solid var(--border-color)';
        itemsWrapper.style.borderRadius = '4px';
        itemsWrapper.style.padding = '8px';
        itemsWrapper.style.backgroundColor = 'rgba(var(--rgb-tint), 0.03)';

        if (field.optionsUrl) {
          const refreshBtn = document.createElement('button');
          refreshBtn.type = 'button';
          refreshBtn.className = 'btn btn-secondary';
          refreshBtn.style.padding = '0 12px';
          refreshBtn.title = 'Forcer le rafraîchissement';
          refreshBtn.innerHTML = `
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 16px; height: 16px;">
              <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/>
            </svg>
          `;
          refreshBtn.addEventListener('click', (e) => {
            e.preventDefault();
            const checkedBoxes = itemsWrapper.querySelectorAll('input[type="checkbox"]:checked');
            const currentVal = Array.from(checkedBoxes).map(cb => cb.value);
            itemsWrapper.innerHTML = '<div class="loading-text" style="color: var(--text-muted); font-size: 14px;">Chargement des options...</div>';
            // Le temps du rechargement, la sélection n'est plus lisible : le
            // brouillon partagé attend plutôt que de la publier vide.
            checklistContainer.dataset.optionsPending = '1';
            loadOptionsFromUrl(field.optionsUrl, checklistContainer, currentVal, true);
          });
          searchWrapper.appendChild(refreshBtn);
        }

        checklistContainer.appendChild(searchWrapper);
        checklistContainer.appendChild(itemsWrapper);

        searchInput.addEventListener('input', () => {
          const query = searchInput.value.toLowerCase().trim();
          const labels = itemsWrapper.querySelectorAll('label');
          labels.forEach(label => {
            const text = label.textContent.toLowerCase();
            if (text.includes(query)) {
              label.style.display = 'flex';
            } else {
              label.style.display = 'none';
            }
          });
        });

        const finalVal = cachedVal !== undefined ? cachedVal : (field.default !== undefined ? field.default : []);

        const hasMin = field.min !== undefined && field.min !== null && field.min !== '';
        const hasMax = field.max !== undefined && field.max !== null && field.max !== '';

        let errEl = null;
        if (hasMin) {
          errEl = document.createElement('span');
          errEl.className = 'field-validation-error';
          errEl.setAttribute('aria-live', 'polite');
          errEl.style.display = 'none';
          formGroup.appendChild(errEl);
        }

        const checkChecklistConstraints = () => {
          const checkedBoxes = checklistContainer.querySelectorAll('input[type="checkbox"]:checked');
          const count = checkedBoxes.length;

          if (hasMin && errEl) {
            const minVal = parseInt(field.min, 10);
            if (count < minVal) {
              errEl.textContent = `Le nombre d'éléments doit être d'au moins ${minVal} (actuellement ${count})`;
              errEl.style.display = 'block';
            } else {
              errEl.style.display = 'none';
            }
          }

          if (hasMax) {
            const maxVal = parseInt(field.max, 10);
            const allBoxes = checklistContainer.querySelectorAll('input[type="checkbox"]');
            if (count >= maxVal) {
              allBoxes.forEach(cb => {
                if (!cb.checked) {
                  cb.disabled = true;
                }
              });
            } else {
              allBoxes.forEach(cb => {
                cb.disabled = false;
              });
            }
          }
        };

        checklistContainer.checkConstraints = checkChecklistConstraints;
        checklistContainer.addEventListener('change', (e) => {
          if (e.target && e.target.type === 'checkbox') {
            checkChecklistConstraints();
          }
        });

        if (field.optionsUrl) {
          itemsWrapper.innerHTML = '<div class="loading-text" style="color: var(--text-muted); font-size: 14px;">Chargement des options...</div>';
          // Tant que les options ne sont pas là, ce champ se lit comme une
          // sélection vide : le brouillon partagé attend (cf. hasPendingChoices
          // dans realtime-client.js) plutôt que d'effacer le choix des autres.
          checklistContainer.dataset.optionsPending = '1';
          loadOptionsFromUrl(field.optionsUrl, checklistContainer, finalVal);
        } else if (field.optionsFrom) {
          checklistContainer.dataset.optionsFrom = field.optionsFrom;
          // The choices are populated later by updateDynamicDropdowns(). Keep the
          // value used to build this field so that first population does not lose
          // an existing selection (notably when a graph drawer is reopened).
          checklistContainer.dataset.pendingValues = JSON.stringify(
            Array.isArray(finalVal) ? finalVal.map(String) : []
          );
        } else if (field.options) {
          populateChecklistChoices(checklistContainer, field.options, finalVal);
        }

        checkChecklistConstraints();

        formGroup.appendChild(checklistContainer);
        break;
      }

      // Array elements container
      const arrayContainer = document.createElement('div');
      arrayContainer.className = 'array-container';

      const itemsList = document.createElement('div');
      itemsList.className = 'array-items-list';
      itemsList.dataset.arrayItemsList = 'true';

      const btnAdd = document.createElement('button');
      btnAdd.type = 'button';
      btnAdd.className = 'btn btn-secondary btn-sm';
      btnAdd.style.alignSelf = 'flex-start';
      btnAdd.innerHTML = `
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
        Ajouter un élément
      `;

      const hasMin = field.min !== undefined && field.min !== null && field.min !== '';
      const hasMax = field.max !== undefined && field.max !== null && field.max !== '';

      let errEl = null;
      if (hasMin) {
        errEl = document.createElement('span');
        errEl.className = 'field-validation-error';
        errEl.setAttribute('aria-live', 'polite');
        errEl.style.display = 'none';
        formGroup.appendChild(errEl);
      }

      const checkArrayConstraints = () => {
        const count = itemsList.children.length;

        if (hasMin && errEl) {
          const minVal = parseInt(field.min, 10);
          if (count < minVal) {
            errEl.textContent = `Le nombre d'éléments doit être d'au moins ${minVal} (actuellement ${count})`;
            errEl.style.display = 'block';
          } else {
            errEl.style.display = 'none';
          }
        }

        if (hasMax) {
          const maxVal = parseInt(field.max, 10);
          if (count >= maxVal) {
            btnAdd.disabled = true;
            btnAdd.title = `Limite maximale de ${maxVal} élément(s) atteinte`;
            btnAdd.innerHTML = `
              <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
              Quantité max atteinte
            `;
          } else {
            btnAdd.disabled = false;
            btnAdd.title = '';
            btnAdd.innerHTML = `
              <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
              Ajouter un élément
            `;
          }
        }
      };

      // Handle array items creation
      let itemIndex = 0;
      const createItemRow = (initialVal = null, insertAfterEl = null) => {
        const itemCard = document.createElement('div');
        itemCard.dataset.arrayItemIndex = itemIndex;

        const itemContent = document.createElement('div');
        itemContent.className = 'array-item-content';

        // Render inputs depending on itemType
        const uniquePath = `${fieldPath}[${itemIndex}]`;

        const btnRemove = document.createElement('button');
        btnRemove.type = 'button';
        btnRemove.className = 'btn-remove-item';
        btnRemove.title = 'Supprimer cet élément';
        btnRemove.innerHTML = `
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>
          </svg>
        `;

        btnRemove.addEventListener('click', () => {
          itemCard.style.animation = 'fadeIn 0.2s reverse ease-out';
          setTimeout(() => {
            itemCard.remove();
            updateEmptyState();
            updateAllItemTitles();
            updateArrayItemNames(itemsList, fieldPath);
            checkArrayConstraints();
            updateLiveOutput();
          }, 180);
        });

        const btnDuplicate = document.createElement('button');
        btnDuplicate.type = 'button';
        btnDuplicate.className = 'btn-duplicate-item';
        btnDuplicate.title = 'Dupliquer cet élément';
        btnDuplicate.innerHTML = `
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
        `;

        btnDuplicate.addEventListener('click', () => {
          if (hasMax) {
            const maxVal = parseInt(field.max, 10);
            if (itemsList.children.length >= maxVal) {
              alert(`Limite maximale de ${maxVal} élément(s) atteinte. Impossible de dupliquer.`);
              return;
            }
          }
          let itemVal = null;
          if (field.itemType === 'object') {
            itemVal = {};
            if (field.fields) {
              field.fields.forEach(subField => {
                const subGroup = itemCard.querySelector(`:scope > .array-item-content > [data-field-name="${subField.name}"]`);
                if (subGroup) {
                  const val = extractFieldValue(subGroup, subField);
                  if (val !== undefined) {
                    itemVal[subField.name] = val;
                  }
                }
              });
            }
          } else {
            const valueGroup = itemCard.querySelector(':scope > .array-item-content > [data-field-name="value"]');
            if (valueGroup) {
              const primitiveField = { type: field.itemType || 'string' };
              const val = extractFieldValue(valueGroup, primitiveField);
              if (val !== undefined) {
                itemVal = val;
              }
            }
          }

          createItemRow(itemVal, itemCard);
          updateAllItemTitles();
          updateArrayItemNames(itemsList, fieldPath);
          checkArrayConstraints();
          updateLiveOutput();
        });

        if (field.itemType === 'object') {
          // Object item: Render each subfield inside the item card, make it collapsible
          itemCard.className = 'array-item-card has-header';
          itemCard.dataset.itemKind = 'object';

          const itemPath = `${fieldPath}[item_${itemIndex}]`;

          const itemHeader = document.createElement('div');
          itemHeader.className = 'array-item-header';

          const titleWrapper = document.createElement('div');
          titleWrapper.className = 'array-item-title-wrapper';
          titleWrapper.innerHTML = `
            <svg class="collapse-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
            <span class="array-item-title">Élément n°${itemIndex + 1}</span>
            <span class="collapse-preview" data-preview-path="${itemPath}"></span>
          `;

          titleWrapper.addEventListener('click', () => {
            const collapsed = itemCard.classList.toggle('is-collapsed');
            if (collapsed) {
              collapsedPaths.add(itemPath);
            } else {
              collapsedPaths.delete(itemPath);
            }
            updateCollapsePreviews();
          });

          if (collapsedPaths.has(itemPath)) {
            itemCard.classList.add('is-collapsed');
          }

          const headerActions = document.createElement('div');
          headerActions.className = 'array-item-actions';
          headerActions.style.display = 'flex';
          headerActions.style.gap = '4px';
          headerActions.appendChild(btnDuplicate);
          headerActions.appendChild(btnRemove);

          itemHeader.appendChild(titleWrapper);
          itemHeader.appendChild(headerActions);
          itemCard.appendChild(itemHeader);

          if (field.fields && Array.isArray(field.fields)) {
            field.fields.forEach(subField => {
              // Copy field configuration, set unique name and load default/initial value
              const itemSubField = { ...subField };
              if (initialVal && initialVal[subField.name] !== undefined) {
                itemSubField.default = initialVal[subField.name];
              }
              const subEl = createFieldElement(itemSubField, uniquePath);
              if (subEl) {
                itemContent.appendChild(subEl);
              }
            });
          }
          itemCard.appendChild(itemContent);
        } else {
          // Primitive item (string, number, integer, boolean)
          itemCard.className = 'array-item-card';
          itemCard.dataset.itemKind = 'primitive';

          const primitiveField = {
            name: 'value',
            label: 'Valeur',
            type: field.itemType || 'string',
            required: true,
            default: initialVal !== null ? initialVal : '',
            optionsFrom: field.optionsFrom,
            optionsUrl: field.optionsUrl
          };
          const primEl = createFieldElement(primitiveField, uniquePath);
          if (primEl) {
            // Remove label for cleaner array display
            const lbl = primEl.querySelector('.form-label-container');
            if (lbl) lbl.remove();
            itemContent.appendChild(primEl);
          }
          itemCard.appendChild(itemContent);

          const itemActions = document.createElement('div');
          itemActions.className = 'array-item-actions';
          itemActions.style.display = 'flex';
          itemActions.style.gap = '4px';
          itemActions.appendChild(btnDuplicate);
          itemActions.appendChild(btnRemove);

          itemCard.appendChild(itemActions);
        }

        // Listen to dynamic inputs inside new row
        const newInputs = itemCard.querySelectorAll('input, select, textarea');
        newInputs.forEach(inp => {
          inp.addEventListener('input', updateLiveOutput);
          inp.addEventListener('change', updateLiveOutput);
        });

        if (insertAfterEl) {
          itemsList.insertBefore(itemCard, insertAfterEl.nextSibling);
        } else {
          itemsList.appendChild(itemCard);
        }
        itemIndex++;

        updateEmptyState();
      };

      const updateEmptyState = () => {
        const emptyState = arrayContainer.querySelector('.array-empty-state');
        if (itemsList.children.length === 0) {
          if (!emptyState) {
            const empty = document.createElement('div');
            empty.className = 'array-empty-state';
            empty.textContent = 'Aucun élément saisi.';
            arrayContainer.insertBefore(empty, btnAdd);
          }
        } else if (emptyState) {
          emptyState.remove();
        }
      };

      // Load initial array defaults if present (handle map array formats)
      const arrayValues = cachedVal !== undefined ? cachedVal : field.default;
      if (arrayValues) {
        let displayValues = arrayValues;
        const isMap = field.itemType === 'object' &&
          field.fields && field.fields.length === 2 &&
          field.fields[0].name === 'key' &&
          field.fields[1].name === 'value';

        if (isMap && displayValues && typeof displayValues === 'object' && !Array.isArray(displayValues)) {
          displayValues = Object.entries(displayValues).map(([k, v]) => ({ key: k, value: v }));
        }

        if (Array.isArray(displayValues)) {
          displayValues.forEach(val => createItemRow(val));
          updateArrayItemNames(itemsList, fieldPath);
        }
      }

      checkArrayConstraints();

      btnAdd.addEventListener('click', () => {
        createItemRow();
        updateArrayItemNames(itemsList, fieldPath);
        checkArrayConstraints();
        updateLiveOutput();
      });

      arrayContainer.appendChild(itemsList);
      arrayContainer.appendChild(btnAdd);
      formGroup.appendChild(arrayContainer);

      updateEmptyState();
      break;
    }

    case 'string':
    default: {
      const txtInput = document.createElement('input');
      txtInput.type = 'text';
      txtInput.className = 'form-control';
      txtInput.name = fieldPath;
      txtInput.required = !!field.required;
      txtInput.dataset.fieldBind = 'string';

      const finalTxtVal = cachedVal !== undefined ? cachedVal : (field.default !== undefined ? field.default : '');
      txtInput.value = finalTxtVal;

      Object.entries(FieldConstraints.inputAttributes(field)).forEach(([name, value]) => {
        txtInput.setAttribute(name, value);
      });

      if (field.validation?.regex || FieldConstraints.hasBound(field, 'min') || FieldConstraints.hasBound(field, 'max')) {
        const errEl = document.createElement('span');
        errEl.className = 'field-validation-error';
        errEl.setAttribute('aria-live', 'polite');
        errEl.style.display = 'none';

        const validateInput = () => {
          const issue = FieldConstraints.getIssues(field, txtInput.value)[0];
          txtInput.classList.toggle('input-invalid', !!issue);
          errEl.textContent = issue || '';
          errEl.style.display = issue ? 'block' : 'none';
        };

        txtInput.addEventListener('input', validateInput);
        txtInput.addEventListener('change', validateInput);
        validateInput();

        formGroup.appendChild(txtInput);
        formGroup.appendChild(errEl);
      } else {
        formGroup.appendChild(txtInput);
      }
      break;
    }
  }

  return formGroup;
}

// Recursively traverse and extract data from DOM tree matching form fields
function extractFormData(ignoreConditions = false) {
  const activeSchema = isMultiDoc ? appSchema[activeTabIndex].schema : appSchema;
  if (!activeSchema || !activeSchema.fields) return {};

  const data = {};

  activeSchema.fields.forEach(field => {
    // Find the root form group for this field
    const formGroup = elFormFieldsContainer.querySelector(`:scope > [data-field-name="${field.name}"]`);
    if (formGroup) {
      if (!ignoreConditions && formGroup.classList.contains('condition-hidden')) {
        return;
      }
      const val = extractFieldValue(formGroup, field, ignoreConditions);
      if (val !== undefined) {
        data[field.name] = val;
      }
    }
  });

  return data;
}

function extractFieldValue(formGroup, field, ignoreConditions = false) {
  switch (field.type) {
    case 'boolean':
      const cb = formGroup.querySelector('input[type="checkbox"]');
      return cb ? cb.checked : false;

    case 'select':
      const sel = formGroup.querySelector('select');
      return sel ? sel.value : '';

    case 'integer':
      const intInput = formGroup.querySelector('input[type="number"]');
      return intInput && intInput.value !== '' ? parseInt(intInput.value, 10) : undefined;

    case 'number':
      const numInput = formGroup.querySelector('input[type="number"]');
      return numInput && numInput.value !== '' ? parseFloat(numInput.value) : undefined;

    case 'string':
      const selInput = formGroup.querySelector('select');
      if (selInput) return selInput.value;
      const txtInput = formGroup.querySelector('input[type="text"]');
      return txtInput ? txtInput.value : '';

    case 'object':
      if (field.dynamicKeys) {
        const dynamicContainer = formGroup.querySelector(':scope > [data-dynamic-object-container="true"]');
        if (!dynamicContainer) return {};

        const dynamicData = {};
        const entryCards = dynamicContainer.querySelectorAll(':scope > [data-dynamic-object-entries-list="true"] > .dynamic-object-entry');
        entryCards.forEach(entryCard => {
          const keyInput = entryCard.querySelector(':scope .array-item-content [data-dynamic-object-key="true"]');
          const valueGroup = entryCard.querySelector(':scope > .dynamic-object-value');
          const entryKey = keyInput ? keyInput.value.trim() : '';

          if (!entryKey || !valueGroup) return;

          const entryValue = {};
          if (field.fields) {
            field.fields.forEach(subField => {
              const subGroup = valueGroup.querySelector(`:scope > [data-field-name="${subField.name}"]`);
              if (subGroup) {
                if (!ignoreConditions && subGroup.classList.contains('condition-hidden')) {
                  return;
                }
                const val = extractFieldValue(subGroup, subField, ignoreConditions);
                if (val !== undefined) {
                  entryValue[subField.name] = val;
                }
              }
            });
          }

          dynamicData[entryKey] = entryValue;
        });

        return dynamicData;
      }

      const objectContainer = formGroup.querySelector(':scope > [data-object-container="true"]');
      if (!objectContainer || !field.fields) return {};

      const objData = {};
      field.fields.forEach(subField => {
        const subGroup = objectContainer.querySelector(`:scope > [data-field-name="${subField.name}"]`);
        if (subGroup) {
          if (!ignoreConditions && subGroup.classList.contains('condition-hidden')) {
            return;
          }
          const val = extractFieldValue(subGroup, subField, ignoreConditions);
          if (val !== undefined) {
            objData[subField.name] = val;
          }
        }
      });
      return objData;

    case 'array':
      const checklistContainer = formGroup.querySelector(':scope > [data-field-bind="checklist"]');
      if (checklistContainer) {
        const checkedBoxes = checklistContainer.querySelectorAll('input[type="checkbox"]:checked');
        return Array.from(checkedBoxes).map(cb => {
          const val = cb.value;
          if (field.itemType === 'integer') {
            return parseInt(val, 10);
          } else if (field.itemType === 'number') {
            return parseFloat(val);
          } else if (field.itemType === 'boolean') {
            return val === 'true';
          }
          return val;
        });
      }

      const itemsList = formGroup.querySelector(':scope > .array-container > [data-array-items-list="true"]');
      if (!itemsList) return [];

      const itemCards = itemsList.querySelectorAll(':scope > .array-item-card');

      // Check if this is a map representation (key/value pairs)
      const isMap = field.itemType === 'object' &&
        field.fields && field.fields.length === 2 &&
        field.fields[0].name === 'key' &&
        field.fields[1].name === 'value';

      if (isMap) {
        const mapData = {};
        itemCards.forEach(itemCard => {
          const keyGroup = itemCard.querySelector(':scope > .array-item-content > [data-field-name="key"]');
          const valueGroup = itemCard.querySelector(':scope > .array-item-content > [data-field-name="value"]');
          if (keyGroup && valueGroup) {
            if (!ignoreConditions && (keyGroup.classList.contains('condition-hidden') || valueGroup.classList.contains('condition-hidden'))) {
              return;
            }
            const k = extractFieldValue(keyGroup, { type: 'string' }, ignoreConditions);
            const v = extractFieldValue(valueGroup, { type: field.fields[1].type || 'string' }, ignoreConditions);
            if (k) {
              mapData[k] = v;
            }
          }
        });
        return mapData;
      }

      const arrayData = [];
      itemCards.forEach(itemCard => {
        if (itemCard.dataset.itemKind === 'object') {
          // Object item in array
          const itemVal = {};
          if (field.fields) {
            field.fields.forEach(subField => {
              const subGroup = itemCard.querySelector(`:scope > .array-item-content > [data-field-name="${subField.name}"]`);
              if (subGroup) {
                if (!ignoreConditions && subGroup.classList.contains('condition-hidden')) {
                  return;
                }
                const val = extractFieldValue(subGroup, subField, ignoreConditions);
                if (val !== undefined) {
                  itemVal[subField.name] = val;
                }
              }
            });
          }
          arrayData.push(itemVal);
        } else {
          // Primitive item in array (has a wrapper div with data-field-name="value")
          const valueGroup = itemCard.querySelector(':scope > .array-item-content > [data-field-name="value"]');
          if (valueGroup) {
            if (!ignoreConditions && valueGroup.classList.contains('condition-hidden')) {
              return;
            }
            const primitiveField = { type: field.itemType || 'string' };
            const val = extractFieldValue(valueGroup, primitiveField, ignoreConditions);
            if (val !== undefined) {
              arrayData.push(val);
            }
          }
        }
      });
      return arrayData;

    default:
      const fallbackInput = formGroup.querySelector('input');
      return fallbackInput ? fallbackInput.value : '';
  }
}

// Convert JSON object data to HCL (HashiCorp Configuration Language) format
function toHCL(obj, indent = 0) {
  const spaces = '  '.repeat(indent);
  let hcl = '';

  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) {
      continue;
    }

    const hclKey = key;

    if (typeof value === 'boolean') {
      hcl += `${spaces}${hclKey} = ${value}\n`;
    } else if (typeof value === 'number') {
      hcl += `${spaces}${hclKey} = ${value}\n`;
    } else if (typeof value === 'string') {
      hcl += `${spaces}${hclKey} = "${escapeHclString(value)}"\n`;
    } else if (Array.isArray(value)) {
      if (value.length > 0 && typeof value[0] === 'object' && value[0] !== null) {
        // Output array of objects as HCL list of blocks
        hcl += `${spaces}${hclKey} = [\n`;
        value.forEach((item, index) => {
          hcl += `${spaces}  {\n`;
          hcl += toHCL(item, indent + 2);
          hcl += `${spaces}  }${index < value.length - 1 ? ',' : ''}\n`;
        });
        hcl += `${spaces}]\n`;
      } else {
        // Output array of primitives as HCL list
        const itemsStr = value.map(val => {
          if (typeof val === 'string') return `"${escapeHclString(val)}"`;
          return val;
        }).join(', ');
        hcl += `${spaces}${hclKey} = [${itemsStr}]\n`;
      }
    } else if (typeof value === 'object') {
      // Output object as HCL assignment block
      hcl += `${spaces}${hclKey} = {\n`;
      hcl += toHCL(value, indent + 1);
      hcl += `${spaces}}\n`;
    }
  }
  return hcl;
}

function escapeHclString(str) {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/**
 * Le mode graphique est-il celui qui tient les valeurs à cet instant ?
 *
 * Son moteur est la référence tant qu'il est à l'écran : le formulaire, masqué,
 * n'est reconstruit qu'au retour en mode formulaire (voir `switchToMode`).
 */
function isGraphMode() {
  return typeof currentMode !== 'undefined' && currentMode === 'graph'
    && typeof graphEngine !== 'undefined' && !!graphEngine;
}

/**
 * Valeurs de la vue active, quelle qu'elle soit.
 *
 * À utiliser partout où l'on a besoin de « ce que l'utilisateur a saisi » —
 * aperçu, publication, enregistrement. Lire directement `extractFormData()`
 * revient à lire le DOM du formulaire : en mode graphique, il porte encore
 * l'état d'avant les modifications faites dans le graphe.
 */
function activeFormData(ignoreConditions = false) {
  return isGraphMode()
    ? graphEngine.toFormData(ignoreConditions)
    : extractFormData(ignoreConditions);
}

/* ==================================================================== *
 * Sorties du schéma
 *
 * Un schéma déclare les fichiers qu'il produit (`outputs`) : chemin, format et
 * gabarit propres à chacun. Tout ce qui sort de l'application — aperçu, copie,
 * publication — passe par `buildOutputs()`, qui les résout ensemble : c'est le
 * seul endroit où l'on décide ce que contient un fichier.
 *
 * Un schéma muet en a une seule, implicite : les valeurs brutes du formulaire,
 * dans le format choisi dans l'interface, à l'emplacement que le projet indique.
 * ==================================================================== */

// Sortie affichée dans l'aperçu. Indice dans la liste rendue par buildOutputs().
let activeOutputIndex = 0;

// Dernières sorties calculées : ce que la publication envoie et ce que la copie
// reprend, sans les recalculer et risquer de livrer autre chose que l'affiché.
let lastOutputs = [];

function schemaDeclaresOutputs() {
  if (!appSchema) return false;
  const schemas = isMultiDoc ? appSchema.map(doc => doc.schema) : [appSchema];
  return schemas.some(schema => declaresOutputs(schema));
}

/**
 * Les documents à générer, avec leurs valeurs.
 *
 * Un schéma multi-documents en a un par onglet : celui à l'écran donne ses
 * valeurs vivantes, les autres celles gardées en cache. Publier depuis un onglet
 * ne doit pas laisser les fichiers des autres derrière.
 */
function outputDocuments(liveValues) {
  if (!appSchema) return [];

  if (!isMultiDoc) {
    return [{ index: 0, tabName: '', schema: appSchema, values: liveValues }];
  }

  return appSchema.map((doc, index) => ({
    index,
    tabName: doc.tabName,
    schema: doc.schema,
    values: index === activeTabIndex ? liveValues : (tabDataCache[index] || {})
  }));
}

// Valeurs de la vue active, listes dépendantes rafraîchies au passage. Les
// options d'une liste peuvent dépendre d'un autre champ : elles se mettent à
// jour avant qu'on lise le formulaire, pas après.
function liveDocumentValues() {
  if (isGraphMode()) return graphEngine.toFormData();

  const formData = extractFormData();
  return updateDynamicDropdowns(formData) ? extractFormData() : formData;
}

function renderOutputText(data, format) {
  try {
    switch (format) {
      case 'json':
        return JSON.stringify(data, null, 2);
      case 'hcl': {
        const text = toHCL(data).trim();
        return text === '' ? '# Aucun champ configuré' : text;
      }
      case 'yaml':
      default:
        return jsyaml.dump(data, { indent: 2, noRefs: true, lineWidth: -1 });
    }
  } catch (err) {
    return `# Erreur de formatage : ${err.message}`;
  }
}

/**
 * Toutes les sorties du schéma, résolues sur les valeurs saisies.
 *
 * @returns {Array<{key, id, name, path, format, included, pathError, text,
 *          docIndex, docName, implicit}>}
 */
function buildOutputs() {
  if (!appSchema) return [];

  // Ce que l'interface et le projet fournissent à une sortie implicite : le
  // format choisi dans l'en-tête, le sort des valeurs vides coché à côté de
  // l'aperçu, et le fichier inscrit dans `.formatter.yml`.
  const project = (window.FormatterProjects && FormatterProjects.outputFallback)
    ? FormatterProjects.outputFallback()
    : null;
  const fallback = {
    path: project ? project.path : '',
    format: currentFormat,
    keepEmpty: !!(elChkKeepEmpty && elChkKeepEmpty.checked)
  };

  const outputs = [];
  outputDocuments(liveDocumentValues()).forEach(doc => {
    resolveOutputs(doc.schema, doc.values, fallback).forEach(resolved => {
      outputs.push({
        ...resolved,
        docIndex: doc.index,
        docName: doc.tabName,
        // Identifiant unique dans toute l'application : deux documents peuvent
        // nommer leurs sorties de la même façon.
        key: isMultiDoc ? `tab${doc.index}.${resolved.id}` : resolved.id,
        text: renderOutputText(resolved.data, resolved.format)
      });
    });
  });

  return outputs;
}

// Premier fichier d'un document donné, pour que l'aperçu suive l'onglet de saisie.
function focusOutputOfDocument(docIndex) {
  const found = buildOutputs().findIndex(output => output.docIndex === docIndex);
  activeOutputIndex = found >= 0 ? found : 0;
}

// Sortie affichée, celle que la copie et le presse-papier reprennent.
function activeOutput() {
  if (lastOutputs.length === 0) return null;
  return lastOutputs[activeOutputIndex] || lastOutputs[0];
}

// Texte de la sortie affichée. Conservé sous ce nom : c'est ce que l'écriture
// directe dans un dépôt (hors projet) envoie.
function generateOutputText() {
  const outputs = buildOutputs();
  if (outputs.length === 0) return '';
  const active = outputs[activeOutputIndex] || outputs[0];
  return active.text;
}

// Condition de génération, telle qu'écrite dans le schéma. Un `when` booléen ou
// numérique est rendu tel quel : c'est ce que l'auteur du schéma a saisi.
function conditionText(output) {
  return (output && output.when !== null && output.when !== undefined)
    ? String(output.when)
    : '';
}

/**
 * Ce que l'aperçu doit dire quand le fichier affiché ne partira pas.
 *
 * Deux cas, et un seul endroit pour les formuler : la condition du schéma n'est
 * pas remplie (le fichier n'est pas généré), ou son chemin est inexploitable (il
 * ne peut pas être écrit). Dans les deux cas, ce qui manque à l'utilisateur
 * n'est pas le constat mais la raison et la conséquence.
 *
 * @returns {null|{kind, title, reason, condition, consequence, action, hideCode}}
 */
function outputNoticeFor(output) {
  if (!output) return null;

  if (!output.included) {
    const condition = conditionText(output);
    return {
      kind: 'skipped',
      title: "Ce fichier n'est pas généré",
      reason: condition
        ? 'Le schéma ne le produit que si sa condition est remplie. Avec les valeurs saisies, elle ne l’est pas.'
        : 'Le schéma ne le produit pas avec les valeurs saisies.',
      condition,
      consequence: 'Il ne sera pas écrit lors de la publication. S’il avait été publié auparavant, '
        + 'la prochaine publication le retirera du dépôt.',
      action: condition
        ? 'Pour le produire, modifiez les champs dont dépend cette condition.'
        : '',
      // Le contenu affiché serait celui d'un fichier qui n'existera pas : le
      // montrer laisserait croire qu'il part avec les autres.
      hideCode: true
    };
  }

  if (output.pathError) {
    return {
      kind: 'invalid',
      title: 'Ce fichier ne peut pas être écrit',
      reason: `Son chemin dépend des valeurs saisies, et le résultat n’est pas exploitable : ${output.pathError}.`,
      condition: '',
      consequence: 'La publication est bloquée tant qu’il reste indéterminé : aucun fichier ne partirait au bon endroit.',
      action: 'Complétez les champs dont le chemin dépend, ou corrigez le chemin déclaré par le schéma.',
      hideCode: false
    };
  }

  return null;
}

/**
 * Affiche — ou retire — ce message dans une vue.
 *
 * @param {string} noticeId Élément qui porte le message.
 * @param {string} codeId   Élément qui porte le contenu, masqué quand le montrer
 *                          induirait en erreur.
 */
function applyOutputNotice(noticeId, codeId, output) {
  const notice = document.getElementById(noticeId);
  const code = document.getElementById(codeId);
  const content = outputNoticeFor(output);

  if (!notice) return content;

  if (!content) {
    notice.style.display = 'none';
    notice.innerHTML = '';
    if (code) code.style.display = '';
    return null;
  }

  const condition = content.condition
    ? `<p class="output-notice-condition">Condition déclarée par le schéma :
         <code>${escapeForHtml(content.condition)}</code></p>`
    : '';
  const action = content.action ? `<p class="output-notice-action">${escapeForHtml(content.action)}</p>` : '';

  notice.className = `output-notice output-notice-${content.kind}`;
  notice.style.display = '';
  notice.innerHTML = `
    <div class="output-notice-body">
      <strong class="output-notice-title">${escapeForHtml(content.title)}</strong>
      <p>${escapeForHtml(content.reason)}</p>
      ${condition}
      <p class="output-notice-consequence">${escapeForHtml(content.consequence)}</p>
      ${action}
    </div>
  `;

  if (code) code.style.display = content.hideCode ? 'none' : '';
  return content;
}

/**
 * Onglets d'aperçu : un par fichier généré.
 *
 * Rendus seulement quand le schéma déclare ses sorties — sinon il n'y a qu'un
 * fichier, dont le format se choisit dans l'en-tête et le nom est celui que le
 * projet indique.
 *
 * Les fichiers qu'aucune valeur ne produit sont regroupés derrière un séparateur
 * nommé : ce qui part et ce qui ne part pas se distingue d'un coup d'œil, sans
 * avoir à ouvrir chaque onglet. L'ordre d'affichage ne touche pas à celui des
 * sorties : `activeOutputIndex` désigne toujours une place dans `outputs`.
 */
function renderOutputTabs(outputs) {
  const bar = document.getElementById('output-tab-bar');
  if (!bar) return;

  const declared = schemaDeclaresOutputs();
  bar.style.display = declared ? 'flex' : 'none';
  document.body.classList.toggle('outputs-declared', declared);
  if (!declared) {
    bar.innerHTML = '';
    return;
  }

  bar.innerHTML = '';

  const addTab = (output, index) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'output-tab';
    if (index === activeOutputIndex) tab.classList.add('active');
    if (!output.included) tab.classList.add('is-skipped');
    if (output.pathError) tab.classList.add('is-invalid');

    const label = output.docName ? `${output.docName} · ${output.name}` : output.name;
    tab.innerHTML = `
      <span class="output-tab-head">
        <span class="output-tab-name">${escapeForHtml(label)}</span>
        <span class="output-tab-format">${escapeForHtml(output.format)}</span>
      </span>
      <span class="output-tab-path">${escapeForHtml(output.path || 'chemin fourni par le projet')}</span>
    `;

    const condition = conditionText(output);
    tab.title = output.pathError
      ? `Chemin inexploitable : ${output.pathError}`
      : (output.included
        ? `${output.path || 'chemin fourni par le projet'} (${output.format})`
        : `Non généré : la condition « ${condition} » n'est pas remplie par les valeurs saisies.`);

    tab.addEventListener('click', () => {
      activeOutputIndex = index;
      updateLiveOutput();
      if (typeof updateGraphOutput === 'function' && isGraphMode()) updateGraphOutput();
    });

    bar.appendChild(tab);
  };

  outputs.forEach((output, index) => { if (output.included) addTab(output, index); });

  const skipped = outputs.filter(output => !output.included).length;
  if (skipped > 0) {
    const divider = document.createElement('span');
    divider.className = 'output-tab-divider';
    divider.setAttribute('role', 'separator');
    divider.textContent = skipped > 1 ? `${skipped} fichiers non générés` : '1 fichier non généré';
    divider.title = "Ces fichiers ne seront pas écrits : leur condition n'est pas remplie par les valeurs saisies.";
    bar.appendChild(divider);

    outputs.forEach((output, index) => { if (!output.included) addTab(output, index); });
  }
}

/**
 * Même choix de fichier, en version compacte : le panneau du mode graphique est
 * étroit, une liste déroulante y tient là où des onglets déborderaient.
 *
 * Deux groupes, comme les onglets de la vue formulaire : ce qui sera écrit, et
 * ce qui ne le sera pas.
 */
function renderGraphOutputSelect(outputs) {
  const select = document.getElementById('graph-output-select');
  if (!select) return;

  const declared = schemaDeclaresOutputs();
  select.style.display = declared ? '' : 'none';
  if (!declared) {
    select.innerHTML = '';
    return;
  }

  select.innerHTML = '';

  const group = (label) => {
    const element = document.createElement('optgroup');
    element.label = label;
    select.appendChild(element);
    return element;
  };

  const generated = outputs.some(output => output.included) ? group('Fichiers générés') : null;
  const skipped = outputs.some(output => !output.included) ? group('Non générés — condition non remplie') : null;

  outputs.forEach((output, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = output.docName ? `${output.docName} · ${output.name}` : output.name;
    (output.included ? generated : skipped).appendChild(option);
  });
  select.value = String(activeOutputIndex);

  if (!select.dataset.bound) {
    select.dataset.bound = '1';
    select.addEventListener('change', () => {
      activeOutputIndex = Number(select.value) || 0;
      if (typeof updateGraphOutput === 'function') updateGraphOutput();
    });
  }
}

// Refresh code output panel
function updateLiveOutput() {
  if (!appSchema) return;
  if (typeof currentMode !== 'undefined' && currentMode === 'graph') {
    return;
  }

  // Update conditional fields visibility first!
  updateConditionalFields();

  // Update collapsible previews and item titles
  updateAllItemTitles();
  updateCollapsePreviews();

  // Update cache for the active tab with current values
  if (isMultiDoc) {
    tabDataCache[activeTabIndex] = extractFormData();
  }

  lastOutputs = buildOutputs();
  if (activeOutputIndex >= lastOutputs.length) activeOutputIndex = 0;
  renderOutputTabs(lastOutputs);
  updateFormatButtons();

  const active = activeOutput();
  // Un fichier que rien ne produit n'a pas de contenu à montrer : le panneau
  // explique pourquoi, au lieu de faire passer le message pour du texte généré.
  applyOutputNotice('output-notice', 'code-container', active);
  elCodeOutput.textContent = active ? active.text : '';
  elCodeOutput.className = `language-${active && active.format === 'hcl' ? 'hcl' : (active ? active.format : 'yaml')}`;

  // Highlight syntax using Prism
  Prism.highlightElement(elCodeOutput);

  // Le mode graphique publie par l'événement « graph-data-changed ».
  window.FormatterRealtime?.publishDocument();
}

/**
 * Document de valeurs courant, quelle que soit la vue active.
 *
 * C'est l'unité d'échange du brouillon partagé : les verrous de champ ne savent
 * pas exprimer un élément ajouté, supprimé ou renommé, alors que le document
 * complet porte la structure comme les valeurs.
 */
function collectCurrentValues() {
  // Le brouillon garde tout, y compris ce qu'une condition masque : c'est ce que
  // l'autre participant devra retrouver si la condition se rouvre chez lui.
  return activeFormData(true);
}

// Portée du brouillon : un schéma YAML multi-documents en a un par onglet, pour
// que deux personnes sur des onglets différents ne s'écrasent pas.
function currentDocumentScope() {
  return isMultiDoc ? `tab${activeTabIndex}` : 'main';
}

/**
 * Valeurs de tous les documents, et non du seul onglet affiché.
 *
 * Un schéma multi-documents produit les fichiers de chacun de ses onglets : ceux
 * qui ne sont pas à l'écran sont lus dans leur cache, la vue active étant la
 * seule à porter des valeurs plus récentes que lui.
 *
 * @param {boolean} ignoreConditions Reprendre aussi ce qu'une condition masque.
 */
function allDocumentsValues(ignoreConditions = false) {
  if (!isMultiDoc) return activeFormData(ignoreConditions);

  return {
    $documents: appSchema.map((doc, index) => (
      index === activeTabIndex ? activeFormData(ignoreConditions) : (tabDataCache[index] || {})
    ))
  };
}

/**
 * Valeurs à conserver dans le dépôt du projet (`state.path`).
 *
 * Tous les documents, sinon la réouverture repartirait des valeurs par défaut
 * pour les onglets absents — et la publication suivante réécrirait leurs fichiers
 * avec. Ce qu'une condition masque n'est pas enregistré : le fichier du dépôt ne
 * décrit que ce qui est réellement demandé.
 */
function projectValues() {
  return allDocumentsValues();
}

/**
 * Ce que le formulaire porte à cet instant, pour le retrouver après une
 * reconstruction.
 *
 * Les conditions sont ignorées à dessein, contrairement à `projectValues()` :
 * rien n'est enregistré ici, et une valeur masquée doit être là si la condition
 * se rouvre — c'est déjà le contrat du brouillon partagé.
 */
function snapshotValues() {
  return appSchema ? allDocumentsValues(true) : null;
}

/**
 * Recharge le schéma depuis son dépôt sans effacer la saisie.
 *
 * Recharger sert à suivre une structure qui a changé — champ ajouté, renommé,
 * retiré — et non à repartir de zéro : le formulaire est reconstruit sur le
 * nouveau schéma, puis les valeurs d'avant y sont reversées. Ce qui n'a plus de
 * champ ne revient pas, ce qui est neuf prend sa valeur par défaut.
 *
 * Ce sont bien les valeurs de l'écran qui sont reprises, et non celles
 * enregistrées dans le projet : la saisie en cours est plus récente qu'elles, et
 * il n'y a le plus souvent rien d'enregistré avant la première publication.
 *
 * @param {{configId?: string, branch?: string}|null} override Schéma imposé par
 *        un projet ouvert, l'adresse ne le désignant plus.
 * @param {boolean} forceRefresh Rafraîchir la source du schéma côté serveur. Faux
 *        pour un participant averti d'un rechargement : il a déjà eu lieu.
 * @returns {Promise<boolean>} Vrai quand le formulaire a bien été reconstruit.
 */
async function reloadSchemaKeepingValues(override = null, forceRefresh = true) {
  const kept = snapshotValues();
  // Une saisie non publiée le reste : la reconstruction ne la publie pas, et
  // `loadConfig` remet le formulaire à propre en repartant du schéma.
  const wasDirty = hasUnsavedChanges;

  const reloaded = await loadConfig(forceRefresh, override);
  if (!reloaded || !kept) return reloaded;

  applyProjectValues(kept);
  updateLiveOutput();
  refreshGraphIfActive();
  if (wasDirty) markConfigDirty();

  return reloaded;
}

/**
 * Verse dans le formulaire un jeu de valeurs, y compris celles des onglets qui ne
 * sont pas à l'écran : à l'ouverture d'un projet, et après toute reconstruction du
 * formulaire (`reloadSchemaKeepingValues()`). Réciproque de `allDocumentsValues()`.
 */
function applyProjectValues(values) {
  if (!appSchema || !values || typeof values !== 'object') return;

  if (isMultiDoc && Array.isArray(values.$documents)) {
    values.$documents.forEach((docValues, index) => {
      if (docValues && typeof docValues === 'object' && index < tabDataCache.length) {
        tabDataCache[index] = docValues;
      }
    });
    const active = tabDataCache[activeTabIndex];
    const activeSchema = appSchema[activeTabIndex].schema;
    if (active && activeSchema && activeSchema.fields) {
      populateFormFromData(active, activeSchema.fields);
    }
    return;
  }

  const activeSchema = isMultiDoc ? appSchema[activeTabIndex].schema : appSchema;
  if (activeSchema && activeSchema.fields) {
    populateFormFromData(values, activeSchema.fields);
  }
}

/**
 * Applique un document reçu d'un autre participant.
 *
 * Le formulaire est reconstruit même lorsqu'il est masqué par le mode
 * graphique : il reste la référence des valeurs au prochain changement de mode.
 */
function applyRemoteValues(values) {
  if (!appSchema || !values || typeof values !== 'object') return;
  const activeSchema = isMultiDoc ? appSchema[activeTabIndex].schema : appSchema;
  if (!activeSchema || !activeSchema.fields) return;

  if (isMultiDoc) tabDataCache[activeTabIndex] = values;
  renderForm(activeSchema.fields, values);

  if (typeof currentMode !== 'undefined' && currentMode === 'graph'
      && typeof graphEngine !== 'undefined' && graphEngine) {
    graphEngine.reloadFromData(values, activeSchema);
    if (typeof updateGraphOutput === 'function') updateGraphOutput();
  } else {
    updateLiveOutput();
  }
}

function refreshGraphIfActive() {
  if (typeof currentMode !== 'undefined' && currentMode === 'graph' && typeof graphEngine !== 'undefined' && graphEngine && appSchema) {
    const schema = isMultiDoc ? appSchema[activeTabIndex].schema : appSchema;
    graphEngine.init(schema);
    const simpleFields = schema.fields ? schema.fields.filter(f => !isComplexField(f)) : [];
    graphEngine.createGlobalNode(simpleFields);
    const formData = extractFormData();
    graphEngine.fromFormData(formData, schema);
    setTimeout(() => updateGraphOutput(), 100);
  }
}

// Copy to Clipboard Action
function copyToClipboard() {
  const codeText = elCodeOutput.textContent;
  if (!codeText) return;

  const onSuccess = () => {
    const iconEl = elBtnCopy.querySelector('.icon-copy');
    if (iconEl) {
      iconEl.innerHTML = '<polyline points="20 6 9 17 4 12"/>';
    }
    elBtnCopy.classList.add('btn-copied');

    setTimeout(() => {
      if (iconEl) {
        iconEl.innerHTML = '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>';
      }
      elBtnCopy.classList.remove('btn-copied');
    }, 2000);
  };

  const onError = (err) => {
    console.error('Could not copy text: ', err);
    alert('Erreur lors de la copie dans le presse-papier.');
  };

  // navigator.clipboard requires a secure context (HTTPS or localhost)
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(codeText).then(onSuccess).catch(onError);
  } else {
    // Fallback for HTTP contexts (e.g. container accessed via IP)
    try {
      const textarea = document.createElement('textarea');
      textarea.value = codeText;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      onSuccess();
    } catch (err) {
      onError(err);
    }
  }
}

// Helper to pre-populate default schema values
function getDefaultValues(fields) {
  const defaults = {};
  if (!fields || !Array.isArray(fields)) return defaults;

  fields.forEach(field => {
    if (field.type === 'object') {
      if (field.dynamicKeys) {
        defaults[field.name] = field.default !== undefined ? field.default : {};
      } else {
        defaults[field.name] = getDefaultValues(field.fields);
      }
    } else if (field.type === 'array') {
      if (field.default !== undefined) {
        defaults[field.name] = field.default;
      } else {
        defaults[field.name] = [];
      }
    } else {
      if (field.default !== undefined) {
        defaults[field.name] = field.default;
      }
    }
  });
  return defaults;
}

// ===== IMPORT FUNCTIONALITY =====

function applyImport() {
  const rawText = elImportTextarea.value.trim();
  if (!rawText) {
    alert('Veuillez coller une configuration à importer.');
    return;
  }

  let parsedData = null;

  // Try JSON first
  try {
    parsedData = JSON.parse(rawText);
  } catch (e) { /* not JSON */ }

  // Try YAML
  if (!parsedData) {
    try {
      const yamlResult = jsyaml.load(rawText);
      if (yamlResult && typeof yamlResult === 'object') {
        parsedData = yamlResult;
      }
    } catch (e) { /* not YAML */ }
  }

  // Try HCL/tfvars
  if (!parsedData) {
    try {
      parsedData = parseTfvars(rawText);
      if (parsedData && Object.keys(parsedData).length === 0) {
        parsedData = null;
      }
    } catch (e) { /* not HCL */ }
  }

  if (!parsedData || typeof parsedData !== 'object') {
    alert('Impossible de parser l\'entrée. Formats supportés : JSON, YAML, HCL/tfvars.');
    return;
  }

  // Populate the form with parsed data
  const activeSchema = isMultiDoc ? appSchema[activeTabIndex].schema : appSchema;
  if (activeSchema && activeSchema.fields) {
    populateFormFromData(parsedData, activeSchema.fields);
  }

  // Update cache & live output
  if (isMultiDoc) {
    tabDataCache[activeTabIndex] = extractFormData();
  }
  updateLiveOutput();
  refreshGraphIfActive();

  // Close import panel
  toggleSyncImportDrawer(false);
}

// Populate form fields from imported data object
function populateFormFromData(data, fields) {
  if (!data || !fields) return;

  fields.forEach(field => {
    const value = data[field.name];
    if (value === undefined) return;

    const formGroup = elFormFieldsContainer.querySelector(`:scope > [data-field-name="${field.name}"]`);
    if (!formGroup) return;

    switch (field.type) {
      case 'boolean':
        const cb = formGroup.querySelector('input[type="checkbox"]');
        if (cb) {
          cb.checked = !!value;
        }
        break;

      case 'select':
        const sel = formGroup.querySelector('select');
        if (sel) {
          sel.value = String(value);
        }
        break;

      case 'integer':
      case 'number':
        const numInput = formGroup.querySelector('input[type="number"]');
        if (numInput) {
          numInput.value = value;
        }
        break;

      case 'string':
        const txtInput = formGroup.querySelector('input[type="text"]');
        if (txtInput) {
          txtInput.value = String(value);
        }
        break;

      case 'object':
        if (field.dynamicKeys) {
          const dynamicContainer = formGroup.querySelector(':scope > [data-dynamic-object-container="true"]');
          if (dynamicContainer && value && typeof value === 'object' && !Array.isArray(value)) {
            const entriesList = dynamicContainer.querySelector(':scope > [data-dynamic-object-entries-list="true"]');
            const addButton = dynamicContainer.querySelector(':scope > button');
            if (entriesList && addButton) {
              entriesList.innerHTML = '';
              Object.entries(value).forEach(([entryName, entryValue]) => {
                addButton.click();
                const entryCard = entriesList.lastElementChild;
                if (!entryCard) return;

                const keyInput = entryCard.querySelector(':scope .array-item-content [data-dynamic-object-key="true"]');
                if (keyInput) {
                  keyInput.value = entryName;
                }

                const valueGroup = entryCard.querySelector(':scope > .dynamic-object-value');
                if (valueGroup && field.fields && entryValue && typeof entryValue === 'object') {
                  field.fields.forEach(subField => {
                    const subValue = entryValue[subField.name];
                    if (subValue === undefined) return;
                    const subGroup = valueGroup.querySelector(`:scope > [data-field-name="${subField.name}"]`);
                    if (subGroup) {
                      populateFieldElement(subGroup, subField, subValue);
                    }
                  });
                }
              });
            }
          }
          break;
        }

        const objectContainer = formGroup.querySelector(':scope > [data-object-container="true"]');
        if (objectContainer && field.fields && typeof value === 'object') {
          // Recurse into nested objects
          field.fields.forEach(subField => {
            const subValue = value[subField.name];
            if (subValue === undefined) return;
            const subGroup = objectContainer.querySelector(`:scope > [data-field-name="${subField.name}"]`);
            if (!subGroup) return;
            populateFieldElement(subGroup, subField, subValue);
          });
        }
        break;

      case 'array':
        // For arrays, we need to re-render the form with cached data
        // The simplest approach: inject into cache and re-render
        if (isMultiDoc) {
          if (!tabDataCache[activeTabIndex]) tabDataCache[activeTabIndex] = {};
          tabDataCache[activeTabIndex][field.name] = value;
        }
        break;
    }
  });

  // For arrays, we need to re-render the form to pick up the new array values
  const hasArrays = fields.some(f => f.type === 'array');
  if (hasArrays) {
    const activeSchema = isMultiDoc ? appSchema[activeTabIndex].schema : appSchema;
    // Build merged cache: existing form data + imported array data
    const currentFormData = extractFormData();
    const mergedData = { ...currentFormData };
    fields.forEach(field => {
      if (field.type === 'array' && data[field.name] !== undefined) {
        mergedData[field.name] = data[field.name];
      }
    });
    renderForm(activeSchema.fields, mergedData);
  }
}

// Helper to populate a single field element
function populateFieldElement(formGroup, field, value) {
  switch (field.type) {
    case 'boolean':
      const cb = formGroup.querySelector('input[type="checkbox"]');
      if (cb) {
        cb.checked = !!value;
        cb.dispatchEvent(new Event('change'));
      }
      break;
    case 'select':
      const sel = formGroup.querySelector('select');
      if (sel) {
        sel.value = String(value);
        sel.dispatchEvent(new Event('change'));
      }
      break;
    case 'integer':
    case 'number':
      const numInput = formGroup.querySelector('input[type="number"]');
      if (numInput) {
        numInput.value = value;
        numInput.dispatchEvent(new Event('change'));
      }
      break;
    case 'object':
      if (field.dynamicKeys) {
        const dynamicContainer = formGroup.querySelector(':scope > [data-dynamic-object-container="true"]');
        const entriesList = dynamicContainer ? dynamicContainer.querySelector(':scope > [data-dynamic-object-entries-list="true"]') : null;
        const addButton = dynamicContainer ? dynamicContainer.querySelector(':scope > button') : null;

        if (!dynamicContainer || !entriesList || !addButton || !value || typeof value !== 'object' || Array.isArray(value)) {
          break;
        }

        entriesList.innerHTML = '';
        Object.entries(value).forEach(([entryName, entryValue]) => {
          addButton.click();
          const entryCard = entriesList.lastElementChild;
          if (!entryCard) return;

          const keyInput = entryCard.querySelector(':scope .array-item-content [data-dynamic-object-key="true"]');
          if (keyInput) {
            keyInput.value = entryName;
          }

          const valueGroup = entryCard.querySelector(':scope > .dynamic-object-value');
          if (valueGroup && field.fields && entryValue && typeof entryValue === 'object' && !Array.isArray(entryValue)) {
            field.fields.forEach(subField => {
              const subValue = entryValue[subField.name];
              if (subValue === undefined) return;
              const subGroup = valueGroup.querySelector(`:scope > [data-field-name="${subField.name}"]`);
              if (subGroup) {
                populateFieldElement(subGroup, subField, subValue);
              }
            });
          }
        });
        break;
      }

      const objectContainer = formGroup.querySelector(':scope > [data-object-container="true"]');
      if (!objectContainer || !field.fields || !value || typeof value !== 'object' || Array.isArray(value)) {
        break;
      }

      field.fields.forEach(subField => {
        const subValue = value[subField.name];
        if (subValue === undefined) return;
        const subGroup = objectContainer.querySelector(`:scope > [data-field-name="${subField.name}"]`);
        if (subGroup) {
          populateFieldElement(subGroup, subField, subValue);
        }
      });
      break;

    case 'array': {
      const checklistContainer = formGroup.querySelector(':scope > [data-field-bind="checklist"]');
      if (checklistContainer) {
        const itemsWrapper = checklistContainer.querySelector('.checklist-items-wrapper');
        if (itemsWrapper) {
          const valuesArray = Array.isArray(value) ? value.map(String) : [String(value)].filter(Boolean);
          const checkboxes = itemsWrapper.querySelectorAll('input[type="checkbox"]');
          checkboxes.forEach(cb => {
            cb.checked = valuesArray.includes(String(cb.value));
          });
        }
        if (typeof checklistContainer.checkConstraints === 'function') {
          checklistContainer.checkConstraints();
        }
        break;
      }

      const arrayContainer = formGroup.querySelector(':scope > .array-container');
      const itemsList = arrayContainer ? arrayContainer.querySelector(':scope > [data-array-items-list="true"]') : null;
      const addButton = arrayContainer ? arrayContainer.querySelector(':scope > button') : null;

      if (!arrayContainer || !itemsList || !addButton) {
        break;
      }

      const isMap = field.itemType === 'object' &&
        field.fields && field.fields.length === 2 &&
        field.fields[0].name === 'key' &&
        field.fields[1].name === 'value';

      let items = value;
      if (isMap && items && typeof items === 'object' && !Array.isArray(items)) {
        items = Object.entries(items).map(([k, v]) => ({ key: k, value: v }));
      }

      if (!Array.isArray(items)) {
        break;
      }

      itemsList.innerHTML = '';
      items.forEach(itemValue => {
        addButton.click();
        const itemCard = itemsList.lastElementChild;
        if (!itemCard) return;

        if (field.itemType === 'object') {
          if (!field.fields || !itemValue || typeof itemValue !== 'object' || Array.isArray(itemValue)) {
            return;
          }

          field.fields.forEach(subField => {
            const subValue = itemValue[subField.name];
            if (subValue === undefined) return;
            const subGroup = itemCard.querySelector(`:scope > .array-item-content > [data-field-name="${subField.name}"]`);
            if (subGroup) {
              populateFieldElement(subGroup, subField, subValue);
            }
          });
        } else {
          const valueGroup = itemCard.querySelector(':scope > .array-item-content > [data-field-name="value"]');
          if (valueGroup) {
            populateFieldElement(valueGroup, { type: field.itemType || 'string' }, itemValue);
          }
        }
      });
      break;
    }
    case 'string':
    default:
      const txtInput = formGroup.querySelector('input[type="text"]');
      if (txtInput) {
        txtInput.value = String(value);
        txtInput.dispatchEvent(new Event('input'));
      }
      break;
  }
}

// Parse HCL / tfvars format (simple key=value assignments)
function parseTfvars(text) {
  const result = {};
  const lines = text.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();

    // Skip empty lines and comments
    if (!line || line.startsWith('#') || line.startsWith('//')) {
      i++;
      continue;
    }

    // Match key = value pattern
    const match = line.match(/^([\w-]+)\s*=\s*(.*)$/);
    if (!match) {
      i++;
      continue;
    }

    const key = match[1];
    let valueStr = match[2].trim();

    // Handle multi-line blocks: { ... } or [ ... ]
    if (valueStr === '{' || valueStr === '[') {
      const openChar = valueStr;
      const closeChar = openChar === '{' ? '}' : ']';
      let depth = 1;
      let block = valueStr + '\n';
      i++;

      while (i < lines.length && depth > 0) {
        const bline = lines[i];
        for (const ch of bline) {
          if (ch === openChar.charAt(0) || (openChar === '{' && ch === '{') || (openChar === '[' && ch === '[')) depth++;
          if (ch === closeChar) depth--;
        }
        block += bline + '\n';
        i++;
      }

      // Try parsing the block as JSON-like
      try {
        result[key] = JSON.parse(block.replace(/([\w-]+)\s*=/g, '"$1":').replace(/,\s*([}\]])/g, '$1'));
      } catch {
        result[key] = block.trim();
      }
      continue;
    }

    // Handle quoted strings
    if (valueStr.startsWith('"') && valueStr.endsWith('"')) {
      result[key] = valueStr.slice(1, -1).replace(/\\\\/g, '\\').replace(/\\"/g, '"');
    }
    // Handle booleans
    else if (valueStr === 'true') {
      result[key] = true;
    } else if (valueStr === 'false') {
      result[key] = false;
    }
    // Handle numbers
    else if (!isNaN(valueStr) && valueStr !== '') {
      result[key] = Number(valueStr);
    }
    // Handle simple lists on one line ["a", "b"]
    else if (valueStr.startsWith('[') && valueStr.endsWith(']')) {
      try {
        result[key] = JSON.parse(valueStr);
      } catch {
        result[key] = valueStr;
      }
    }
    // Default: treat as string
    else {
      result[key] = valueStr;
    }

    i++;
  }

  return result;
}

// ===== GIT BRANCH SELECTOR FUNCTIONALITY =====

let branchesLoaded = false;

async function loadGitBranches(activeBranch) {
  if (branchesLoaded) {
    if (activeBranch) elSelectGitBranch.value = activeBranch;
    return;
  }

  try {
    const currentConfigId = activeConfigId || '';
    let url = '/api/branches';
    if (currentConfigId) {
      url += `?config=${encodeURIComponent(currentConfigId)}`;
    }

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error('Impossible de charger les branches/tags');
    }
    const result = await response.json();
    if (result.success && (Array.isArray(result.branches) || Array.isArray(result.tags))) {
      elSelectGitBranch.innerHTML = '';

      let branchToSelect = activeBranch;

      // Render Branches Group
      if (Array.isArray(result.branches) && result.branches.length > 0) {
        const branchesGroup = document.createElement('optgroup');
        branchesGroup.label = 'Branches';

        result.branches.forEach(branch => {
          const opt = document.createElement('option');
          opt.value = branch;
          opt.textContent = branch;
          branchesGroup.appendChild(opt);
        });
        elSelectGitBranch.appendChild(branchesGroup);
      }

      // Render Tags Group
      if (Array.isArray(result.tags) && result.tags.length > 0) {
        const tagsGroup = document.createElement('optgroup');
        tagsGroup.label = 'Tags / Versions';

        result.tags.forEach(tag => {
          const opt = document.createElement('option');
          opt.value = tag;
          opt.textContent = tag;
          tagsGroup.appendChild(opt);
        });
        elSelectGitBranch.appendChild(tagsGroup);
      }

      // Fallback selection
      if (!branchToSelect) {
        if (result.branches && result.branches.length > 0) {
          branchToSelect = result.branches[0];
        } else if (result.tags && result.tags.length > 0) {
          branchToSelect = result.tags[0];
        }
      }

      if (branchToSelect) {
        elSelectGitBranch.value = branchToSelect;
        localStorage.setItem(schemaBranchKey(currentConfigId), branchToSelect);
      }
      branchesLoaded = true;
    }
  } catch (error) {
    console.error('Error fetching branches/tags:', error);
  }
}

function renderConfigSelector(configsList, activeConfigId) {
  if (!elConfigSelectorContainer || !elSelectConfig) return;

  if (configsList && configsList.length > 1) {
    elConfigSelectorContainer.style.display = 'flex';
    elSelectConfig.innerHTML = '';
    
    configsList.forEach(config => {
      const option = document.createElement('option');
      option.value = config.id;
      option.textContent = config.name;
      option.title = config.description || '';
      if (config.id === activeConfigId) {
        option.selected = true;
      }
      elSelectConfig.appendChild(option);
    });
  } else {
    elConfigSelectorContainer.style.display = 'none';
  }
}

const urlOptionsCache = new Map();
const URL_CACHE_TTL = 300000; // 5 minutes in milliseconds

async function loadOptionsFromUrl(optionsUrlConfig, selectOrContainer, selectValue, forceRefresh = false) {
  const config = typeof optionsUrlConfig === 'string'
    ? { url: optionsUrlConfig }
    : optionsUrlConfig;

  const cacheKey = JSON.stringify(config);
  const promiseKey = `promise_${cacheKey}`;

  if (forceRefresh) {
    urlOptionsCache.delete(cacheKey);
    urlOptionsCache.delete(promiseKey);
  }

  // Check cache first (verify TTL)
  if (urlOptionsCache.has(cacheKey)) {
    const cachedEntry = urlOptionsCache.get(cacheKey);
    if (Date.now() - cachedEntry.timestamp < URL_CACHE_TTL) {
      if (selectOrContainer.tagName === 'SELECT') {
        populateSelectChoices(selectOrContainer, cachedEntry.choices, selectValue);
      } else {
        populateChecklistChoices(selectOrContainer, cachedEntry.choices, selectValue);
      }
      return;
    } else {
      urlOptionsCache.delete(cacheKey);
    }
  }

  // Check if there is an active fetch promise to avoid concurrent duplicates
  if (urlOptionsCache.has(promiseKey)) {
    try {
      const choices = await urlOptionsCache.get(promiseKey);
      if (selectOrContainer.tagName === 'SELECT') {
        populateSelectChoices(selectOrContainer, choices, selectValue);
      } else {
        populateChecklistChoices(selectOrContainer, choices, selectValue);
      }
    } catch (err) {
      showSelectError(selectOrContainer, err.message);
    }
    return;
  }

  // Initiate fetch
  const fetchPromise = (async () => {
    const response = await fetch('/api/options-url', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(config)
    });

    if (!response.ok) {
      const errRes = await response.json().catch(() => ({}));
      throw new Error(errRes.error || `Erreur HTTP ${response.status}`);
    }

    const result = await response.json();
    if (!result.success) {
      throw new Error(result.error || 'Erreur lors du chargement des options');
    }

    return result.choices || [];
  })();

  urlOptionsCache.set(promiseKey, fetchPromise);

  try {
    const choices = await fetchPromise;
    urlOptionsCache.set(cacheKey, {
      timestamp: Date.now(),
      choices: choices
    });
    urlOptionsCache.delete(promiseKey);
    if (selectOrContainer.tagName === 'SELECT') {
      populateSelectChoices(selectOrContainer, choices, selectValue);
    } else {
      populateChecklistChoices(selectOrContainer, choices, selectValue);
    }
  } catch (err) {
    urlOptionsCache.delete(promiseKey);
    showSelectError(selectOrContainer, err.message);
  }
}

function populateSelectChoices(selectElement, choices, selectValue) {
  selectElement.innerHTML = '';
  selectElement.disabled = false;

  const isRequired = selectElement.required;
  if (!isRequired) {
    const emptyOption = document.createElement('option');
    emptyOption.value = '';
    emptyOption.textContent = '-- Non spécifié (optionnel) --';
    selectElement.appendChild(emptyOption);
  }

  let valuePreserved = false;
  choices.forEach(choice => {
    const opt = document.createElement('option');
    if (choice !== null && typeof choice === 'object') {
      opt.value = choice.value;
      opt.textContent = choice.label || choice.value;
    } else {
      opt.value = choice;
      opt.textContent = choice;
    }

    if (String(opt.value) === String(selectValue)) {
      opt.selected = true;
      valuePreserved = true;
    }
    selectElement.appendChild(opt);
  });

  if (valuePreserved) {
    selectElement.value = selectValue;
  } else {
    selectElement.value = isRequired && choices.length > 0
      ? (typeof choices[0] === 'object' ? choices[0].value : choices[0])
      : '';
  }

  updateLiveOutput();
}

// Empreinte des options rendues dans une liste à cocher : valeur et libellé de
// chaque case, dans l'ordre.
function checklistChoicesSignature(choices) {
  return JSON.stringify((choices || []).map(choice => (
    choice !== null && typeof choice === 'object'
      ? [String(choice.value), String(choice.label || choice.value)]
      : [String(choice), String(choice)]
  )));
}

function populateChecklistChoices(checklistContainer, choices, selectedValues) {
  const itemsWrapper = checklistContainer.querySelector('.checklist-items-wrapper');
  if (!itemsWrapper) return;

  // Les options sont résolues, même si la liste revient vide : la publication du
  // brouillon partagé n'a plus de raison d'attendre.
  delete checklistContainer.dataset.optionsPending;

  const valuesArray = Array.isArray(selectedValues)
    ? selectedValues.map(String)
    : [String(selectedValues)].filter(Boolean);

  // Les options d'une liste alimentée par `optionsFrom` sont recalculées à
  // chaque génération live, donc à chaque clic sur une case. Reconstruire le
  // DOM détachait la case qu'on venait de cocher **pendant** la propagation de
  // son propre événement `change` : le temps réel, notifié en dernier, ne
  // trouvait plus ni son champ ni sa valeur, et l'écriture d'une sélection
  // reçue ne posait que sa première case. À options identiques, seul l'état
  // des cases est réajusté.
  const signature = checklistChoicesSignature(choices);
  const boxes = itemsWrapper.querySelectorAll('input[type="checkbox"]');
  // Le nombre de cases est vérifié en plus de l'empreinte : le conteneur porte
  // parfois un message à la place des options (chargement en cours, erreur), et
  // il faut alors reconstruire même si les choix n'ont pas bougé.
  if (boxes.length > 0 && choices && boxes.length === choices.length
      && itemsWrapper.dataset.renderedChoices === signature) {
    boxes.forEach(box => {
      box.checked = valuesArray.includes(String(box.value));
    });
    if (typeof checklistContainer.checkConstraints === 'function') {
      checklistContainer.checkConstraints();
    }
    return;
  }
  itemsWrapper.dataset.renderedChoices = signature;

  itemsWrapper.innerHTML = '';

  if (!choices || choices.length === 0) {
    itemsWrapper.innerHTML = '<div style="color: var(--text-muted); font-size: 14px;">Aucune option disponible</div>';
    return;
  }

  choices.forEach(choice => {
    let val = choice;
    let labelText = choice;

    if (choice !== null && typeof choice === 'object') {
      val = choice.value;
      labelText = choice.label || choice.value;
    }

    const label = document.createElement('label');
    label.style.display = 'flex';
    label.style.alignItems = 'center';
    label.style.gap = '8px';
    label.style.marginBottom = '6px';
    label.style.cursor = 'pointer';
    label.style.fontWeight = 'normal';
    label.style.userSelect = 'none';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = val;
    checkbox.style.cursor = 'pointer';
    
    if (valuesArray.includes(String(val))) {
      checkbox.checked = true;
    }

    checkbox.addEventListener('change', updateLiveOutput);

    const span = document.createElement('span');
    span.textContent = labelText;

    label.appendChild(checkbox);
    label.appendChild(span);
    itemsWrapper.appendChild(label);
  });

  const searchInput = checklistContainer.querySelector('.checklist-search');
  if (searchInput && searchInput.value) {
    const query = searchInput.value.toLowerCase().trim();
    const labels = itemsWrapper.querySelectorAll('label');
    labels.forEach(label => {
      const text = label.textContent.toLowerCase();
      if (text.includes(query)) {
        label.style.display = 'flex';
      } else {
        label.style.display = 'none';
      }
    });
  }

  if (typeof checklistContainer.checkConstraints === 'function') {
    checklistContainer.checkConstraints();
  }
}

function showSelectError(selectOrContainer, errorMessage) {
  if (selectOrContainer.tagName === 'SELECT') {
    selectOrContainer.innerHTML = '';
    const errorOption = document.createElement('option');
    errorOption.value = '';
    errorOption.textContent = `Erreur : ${errorMessage}`;
    selectOrContainer.appendChild(errorOption);
    selectOrContainer.disabled = true;
  } else {
    // Le chargement a échoué : ne pas laisser la publication du brouillon
    // partagé suspendue en attendant des options qui n'arriveront pas.
    delete selectOrContainer.dataset.optionsPending;
    const itemsWrapper = selectOrContainer.querySelector('.checklist-items-wrapper');
    if (itemsWrapper) {
      itemsWrapper.innerHTML = `<div style="color: var(--color-danger); font-size: 14px;">Erreur : ${errorMessage}</div>`;
    }
  }
}

function updateDynamicDropdowns(formData) {
  const selectors = 'select[data-options-from], div[data-options-from][data-field-bind="checklist"]';
  let containers = [];
  if (elFormFieldsContainer) {
    containers = Array.from(elFormFieldsContainer.querySelectorAll(selectors));
  }
  const drawerBody = document.getElementById('graph-drawer-body');
  if (drawerBody) {
    containers = containers.concat(Array.from(drawerBody.querySelectorAll(selectors)));
  }
  let selectChanged = false;
  
  containers.forEach(container => {
    const optionsFrom = container.dataset.optionsFrom;
    const fieldPath = getActualFieldPath(container);
    const isChecklist = container.dataset.fieldBind === 'checklist';

    let currentValue;
    if (isChecklist) {
      const checkedBoxes = container.querySelectorAll('input[type="checkbox"]:checked');
      currentValue = Array.from(checkedBoxes).map(cb => cb.value);
      // A dynamically sourced checklist has no inputs until its first refresh.
      // Use the value captured during creation exactly once, then let the DOM
      // selection remain the source of truth for subsequent refreshes.
      if (currentValue.length === 0 && container.dataset.pendingValues) {
        try {
          const pendingValues = JSON.parse(container.dataset.pendingValues);
          if (Array.isArray(pendingValues)) currentValue = pendingValues;
        } catch (err) {
          // Ignore malformed persisted UI state and fall back to an empty selection.
        }
      }
    } else {
      currentValue = container.value;
    }

    // 1. Resolve Path
    let cleanFieldPath = fieldPath;
    if (isMultiDoc) {
      cleanFieldPath = fieldPath.replace(/^tab\d+\./, '');
    }
    const rawSegments = cleanFieldPath.split(/\.|\[|\]/).filter(Boolean);

    while (rawSegments.length > 0) {
      const last = rawSegments[rawSegments.length - 1];
      if (!isNaN(Number(last)) || last === 'value') {
        rawSegments.pop();
      } else {
        break;
      }
    }
    if (rawSegments.length > 0) {
      rawSegments.pop();
    }

    let resolvedPath = [];
    if (optionsFrom.startsWith('/')) {
      resolvedPath = optionsFrom.split('/').filter(Boolean);
    } else {
      resolvedPath = [...rawSegments];
      const relSegments = optionsFrom.split('/');
      relSegments.forEach(seg => {
        if (seg === '..') {
          resolvedPath.pop();
        } else if (seg && seg !== '.') {
          resolvedPath.push(seg);
        }
      });
    }

    // 2. Fetch value from formData
    let val = formData;
    for (const seg of resolvedPath) {
      if (val && typeof val === 'object') {
        val = val[seg];
      } else {
        val = undefined;
        break;
      }
    }

    // 3. Extract choices
    let choices = [];
    if (val) {
      if (Array.isArray(val)) {
        choices = val.filter(item => typeof item === 'string' || typeof item === 'number');
      } else if (typeof val === 'object') {
        choices = Object.keys(val);
      } else {
        choices = [String(val)];
      }
    }

    // 4. Update container options
    if (isChecklist) {
      populateChecklistChoices(container, choices, currentValue);
      delete container.dataset.pendingValues;
      const newCheckedBoxes = container.querySelectorAll('input[type="checkbox"]:checked');
      const newValue = Array.from(newCheckedBoxes).map(cb => cb.value);
      if (JSON.stringify(newValue) !== JSON.stringify(currentValue)) {
        selectChanged = true;
      }
    } else {
      container.innerHTML = '';
      const isRequired = container.required;
      if (!isRequired) {
        const emptyOption = document.createElement('option');
        emptyOption.value = '';
        emptyOption.textContent = '-- Non spécifié (optionnel) --';
        container.appendChild(emptyOption);
      }

      let valuePreserved = false;
      choices.forEach(choice => {
        const opt = document.createElement('option');
        opt.value = choice;
        opt.textContent = choice;
        if (choice === currentValue) {
          opt.selected = true;
          valuePreserved = true;
        }
        container.appendChild(opt);
      });

      const newValue = valuePreserved ? currentValue : (isRequired && choices.length > 0 ? choices[0] : '');
      container.value = newValue;

      if (container.value !== currentValue) {
        selectChanged = true;
      }
    }
  });
  return selectChanged;
}

// ===== Collapsible Previews & Titles =====

function updateAllItemTitles() {
  const itemCards = document.querySelectorAll('.array-item-card.has-header');
  itemCards.forEach((itemCard) => {
    const titleEl = itemCard.querySelector(':scope > .array-item-header .array-item-title');
    if (!titleEl) return;
    
    // Check if it is a dynamic-key entry
    if (itemCard.classList.contains('dynamic-object-entry')) {
      const keyInput = itemCard.querySelector(':scope .array-item-content [data-dynamic-object-key="true"]');
      if (keyInput) {
        titleEl.textContent = `Entrée : ${keyInput.value.trim() || '(sans nom)'}`;
      }
      return;
    }
    
    // Otherwise it is an array item
    const nameInput = itemCard.querySelector('[data-field-name="name"] input, [data-field-name="key"] input, [data-field-name="id"] input, [data-field-name="label"] input, [data-field-name="title"] input');
    if (nameInput && nameInput.value.trim() !== '') {
      titleEl.textContent = nameInput.value.trim();
    } else {
      // Find index relative to siblings in its parent items list
      const itemsList = itemCard.closest('.array-items-list');
      if (itemsList) {
        const allItems = Array.from(itemsList.querySelectorAll(':scope > .array-item-card'));
        const index = allItems.indexOf(itemCard);
        titleEl.textContent = `Élément n°${index !== -1 ? index + 1 : 1}`;
      }
    }
  });
}

function updateArrayItemNames(itemsList, fieldPath) {
  const escapedPath = fieldPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`^(${escapedPath})\\[\\d+\\]`);

  const itemCards = Array.from(itemsList.querySelectorAll(':scope > .array-item-card'));
  itemCards.forEach((itemCard, index) => {
    const reindex = (element, attribute) => {
      const current = element.getAttribute(attribute);
      if (!current || !current.startsWith(fieldPath)) return;
      element.setAttribute(attribute, current.replace(regex, `$1[${index}]`));
    };

    // Le chemin de données ne vit pas que sur les contrôles : le conteneur d'une
    // liste à cocher le porte aussi (c'est lui qui est le champ, ses cases n'en
    // sont que les options), et le groupe de champ le porte en `data-field-path`
    // — d'où sortent les clés de verrou du temps réel. Laisser ces deux-là sur
    // l'ancien index après un retrait ou une réorganisation d'éléments faisait
    // écrire la valeur cochée au mauvais endroit du brouillon partagé.
    itemCard.querySelectorAll('[name]').forEach(element => reindex(element, 'name'));
    itemCard.querySelectorAll('[data-field-path]').forEach(element => reindex(element, 'data-field-path'));
  });
}

function summarizeObjectContainer(container) {
  if (!container) return '{ }';
  const parts = [];
  const childGroups = container.querySelectorAll(':scope > .form-group');
  
  childGroups.forEach(group => {
    const name = group.dataset.fieldName;
    const type = group.dataset.fieldType;
    let valStr = '';
    
    if (type === 'boolean') {
      const cb = group.querySelector('input[type="checkbox"]');
      valStr = cb ? (cb.checked ? 'true' : 'false') : '';
    } else if (type === 'select') {
      const sel = group.querySelector('select');
      valStr = sel && sel.value ? `"${sel.value}"` : '';
    } else if (type === 'object') {
      valStr = '{...}';
    } else if (type === 'array') {
      valStr = '[...]';
    } else {
      // string, number, integer
      const sel = group.querySelector('select');
      if (sel) {
        valStr = sel.value ? `"${sel.value}"` : '';
      } else {
        const inp = group.querySelector('input');
        if (inp && inp.value !== '') {
          valStr = type === 'string' ? `"${inp.value}"` : inp.value;
        }
      }
    }
    
    if (valStr !== '') {
      parts.push(`${name}: ${valStr}`);
    }
  });
  
  if (parts.length === 0) return '{ }';
  const summary = `{ ${parts.join(', ')} }`;
  return summary.length > 60 ? summary.substring(0, 57) + '...' : summary;
}

function summarizeArrayContainer(container) {
  if (!container) return '[ ]';
  
  const itemsList = container.querySelector(':scope > [data-array-items-list="true"]');
  if (!itemsList) return '[ ]';
  
  const itemCards = itemsList.querySelectorAll(':scope > .array-item-card');
  if (itemCards.length === 0) return '[ ]';
  
  const isObjectArray = Array.from(itemCards).some(card => card.dataset.itemKind === 'object');
  
  if (isObjectArray) {
    const names = [];
    itemCards.forEach(card => {
      const nameInput = card.querySelector('[data-field-name="name"] input, [data-field-name="key"] input, [data-field-name="id"] input, [data-field-name="label"] input, [data-field-name="title"] input');
      if (nameInput && nameInput.value.trim() !== '') {
        names.push(nameInput.value.trim());
      }
    });
    
    if (names.length > 0) {
      const namesStr = names.join(', ');
      const displayStr = namesStr.length > 40 ? namesStr.substring(0, 37) + '...' : namesStr;
      return `[ ${itemCards.length} élém. : ${displayStr} ]`;
    }
    return `[ ${itemCards.length} élément${itemCards.length > 1 ? 's' : ''} ]`;
  } else {
    const vals = [];
    itemCards.forEach(card => {
      const valueGroup = card.querySelector(':scope > .array-item-content > [data-field-name="value"]');
      if (valueGroup) {
        const inp = valueGroup.querySelector('input, select');
        if (inp && inp.value !== '') {
          vals.push(inp.type === 'number' ? inp.value : `"${inp.value}"`);
        }
      }
    });
    
    if (vals.length > 0) {
      const valsStr = vals.join(', ');
      const displayStr = valsStr.length > 40 ? valsStr.substring(0, 37) + '...' : valsStr;
      return `[ ${displayStr} ]`;
    }
    return `[ ${itemCards.length} élément${itemCards.length > 1 ? 's' : ''} ]`;
  }
}

function summarizeDynamicObjectContainer(container) {
  if (!container) return '{ }';
  
  const entriesList = container.querySelector(':scope > [data-dynamic-object-entries-list="true"]');
  if (!entriesList) return '{ }';
  
  const entryCards = entriesList.querySelectorAll(':scope > .dynamic-object-entry');
  if (entryCards.length === 0) return '{ }';
  
  const keys = [];
  entryCards.forEach(card => {
    const keyInput = card.querySelector(':scope .array-item-content [data-dynamic-object-key="true"]');
    if (keyInput && keyInput.value.trim() !== '') {
      keys.push(keyInput.value.trim());
    }
  });
  
  if (keys.length > 0) {
    const keysStr = keys.join(', ');
    const displayStr = keysStr.length > 40 ? keysStr.substring(0, 37) + '...' : keysStr;
    return `{ ${displayStr} }`;
  }
  return `{ ${entryCards.length} entrée${entryCards.length > 1 ? 's' : ''} }`;
}

function updateCollapsePreviews() {
  const previews = document.querySelectorAll('.collapse-preview');
  
  previews.forEach(preview => {
    const formGroup = preview.closest('.form-group');
    if (formGroup && preview.closest('.form-label-container') && !preview.closest('.array-item-card')) {
      const type = formGroup.dataset.fieldType;
      let summaryText = '';
      
      if (type === 'object') {
        const isDynamic = formGroup.querySelector(':scope > [data-dynamic-object-container="true"]');
        if (isDynamic) {
          summaryText = summarizeDynamicObjectContainer(isDynamic);
        } else {
          const objectCard = formGroup.querySelector(':scope > .nested-object-card');
          summaryText = summarizeObjectContainer(objectCard);
        }
      } else if (type === 'array') {
        const arrayContainer = formGroup.querySelector(':scope > .array-container');
        const checklistContainer = formGroup.querySelector(':scope > .checklist-container');
        if (checklistContainer) {
          const checked = checklistContainer.querySelectorAll('input[type="checkbox"]:checked');
          const values = Array.from(checked).map(cb => cb.value);
          if (values.length > 0) {
            const valuesStr = values.join(', ');
            const displayStr = valuesStr.length > 40 ? valuesStr.substring(0, 37) + '...' : valuesStr;
            summaryText = `[ ${displayStr} ]`;
          } else {
            summaryText = '[ ]';
          }
        } else {
          summaryText = summarizeArrayContainer(arrayContainer);
        }
      }
      
      preview.textContent = summaryText;
      return;
    }
    
    const itemCard = preview.closest('.array-item-card');
    if (itemCard && preview.closest('.array-item-title-wrapper')) {
      let summaryText = '';
      if (itemCard.classList.contains('dynamic-object-entry')) {
        const valueGroup = itemCard.querySelector(':scope > .dynamic-object-value');
        summaryText = summarizeObjectContainer(valueGroup);
      } else if (itemCard.dataset.itemKind === 'object') {
        const itemContent = itemCard.querySelector(':scope > .array-item-content');
        summaryText = summarizeObjectContainer(itemContent);
      }
      preview.textContent = summaryText;
    }
  });
}

// ===== Conditional Fields Core Helpers =====

function parsePath(pathStr) {
  let cleanPath = pathStr;
  if (isMultiDoc) {
    cleanPath = pathStr.replace(/^tab\d+\./, '');
  }
  
  const parts = [];
  const regex = /([^.[\]]+)|\[(\d+)\]/g;
  let match;
  while ((match = regex.exec(cleanPath)) !== null) {
    if (match[1] !== undefined) {
      parts.push(match[1]);
    } else if (match[2] !== undefined) {
      parts.push(parseInt(match[2], 10));
    }
  }
  return parts;
}

function getValueByPath(obj, pathParts) {
  let current = obj;
  for (const part of pathParts) {
    if (current === null || current === undefined) return undefined;
    current = current[part];
  }
  return current;
}

function resolveRelativePath(currentPathStr, relPathStr) {
  let currentParts = parsePath(currentPathStr);
  if (currentParts.length > 0) {
    currentParts.pop(); // Remove current field name to get parent/sibling directory
  }
  
  if (relPathStr.startsWith('/')) {
    return relPathStr.split('/').filter(Boolean);
  }
  
  const relSegments = relPathStr.split('/');
  for (const seg of relSegments) {
    if (seg === '..') {
      currentParts.pop();
    } else if (seg && seg !== '.') {
      currentParts.push(seg);
    }
  }
  return currentParts;
}

function preprocessCondition(conditionStr, currentFieldPath, formData, pathVarsMap) {
  const pathRegex = /(?:\.\.\/|\.\/|\/)[\w\-./[\]]*/g;
  
  return conditionStr.replace(pathRegex, (match) => {
    const resolvedPath = resolveRelativePath(currentFieldPath, match);
    const value = getValueByPath(formData, resolvedPath);
    
    const varName = `path_var_${Object.keys(pathVarsMap).length}`;
    pathVarsMap[varName] = value;
    
    return varName;
  });
}

function evaluateCondition(conditionStr, context) {
  const safeContext = new Proxy(context, {
    has(target, key) {
      return true; // Claim we have all keys to prevent ReferenceError
    },
    get(target, key) {
      if (key === Symbol.unscopables) return undefined;
      return target[key];
    }
  });

  try {
    const fn = new Function('ctx', `with(ctx) { return (${conditionStr}); }`);
    return !!fn(safeContext);
  } catch (err) {
    console.warn('Error evaluating condition:', conditionStr, err);
    return false;
  }
}

function getFieldDefinitionByPath(pathStr) {
  let cleanPath = pathStr;
  if (isMultiDoc) {
    cleanPath = pathStr.replace(/^tab\d+\./, '');
  }
  
  const segments = cleanPath.split(/\.|\[|\]/).filter(Boolean);
  const activeSchema = isMultiDoc ? appSchema[activeTabIndex].schema : appSchema;
  if (!activeSchema || !activeSchema.fields) return null;
  
  let currentFields = activeSchema.fields;
  let targetField = null;
  
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    
    // Check if the current parent structure was an array of objects
    // and the segment looks like an index (e.g. 0, item_0, entry_0).
    if (targetField && targetField.type === 'array' && targetField.itemType === 'object') {
      const isIndex = !isNaN(Number(seg)) || seg.startsWith('item_') || seg.startsWith('entry_');
      if (isIndex) {
        targetField = { type: 'object', fields: targetField.fields || [] };
        currentFields = targetField.fields;
        continue;
      }
    }
    
    // Check if the current parent structure was a dynamic key map/object
    // and the segment represents a user-provided dynamic key.
    if (targetField && targetField.type === 'object' && targetField.dynamicKeys) {
      targetField = { type: 'object', fields: targetField.fields || [] };
      currentFields = targetField.fields;
      continue;
    }
    
    const nextField = currentFields.find(f => f.name === seg);
    if (!nextField) return null;
    
    targetField = nextField;
    if (targetField.fields) {
      currentFields = targetField.fields;
    }
  }
  
  return targetField;
}

function buildEvalContext(formData, pathStr) {
  const pathParts = parsePath(pathStr);
  const context = { ...formData };
  
  const currentParts = [];
  for (let i = 0; i < pathParts.length - 1; i++) {
    currentParts.push(pathParts[i]);
    const ancestorVal = getValueByPath(formData, currentParts);
    if (ancestorVal && typeof ancestorVal === 'object' && !Array.isArray(ancestorVal)) {
      Object.assign(context, ancestorVal);
    } else if (ancestorVal && typeof ancestorVal === 'object' && Array.isArray(ancestorVal)) {
      const nextPart = pathParts[i + 1];
      if (typeof nextPart === 'number') {
        const itemVal = ancestorVal[nextPart];
        if (itemVal && typeof itemVal === 'object' && !Array.isArray(itemVal)) {
          Object.assign(context, itemVal);
        }
      }
    }
  }
  
  return context;
}

function getActualFieldPath(element) {
  const drawer = document.getElementById('graph-drawer');
  if (drawer && drawer.contains(element)) {
    const formGroup = element.closest('.form-group');
    if (formGroup && formGroup.dataset.fieldPath) {
      let path = formGroup.dataset.fieldPath;
      if (isMultiDoc) {
        path = path.replace(/^tab\d+\./, '');
      }
      return path;
    }
    if (element.name) {
      let path = element.name;
      if (isMultiDoc) {
        path = path.replace(/^tab\d+\./, '');
      }
      return path;
    }
  }

  const segments = [];
  let current = element;
  
  while (current && current !== elFormFieldsContainer) {
    if (current.classList.contains('form-group')) {
      const fieldName = current.dataset.fieldName;
      if (fieldName) {
        segments.unshift(fieldName);
      }
    }
    else if (current.classList.contains('dynamic-object-entry')) {
      const keyInput = current.querySelector(':scope > .array-item-content [data-dynamic-object-key="true"]');
      const keyVal = keyInput ? keyInput.value.trim() : '';
      segments.unshift(keyVal || 'entry');
    }
    else if (current.classList.contains('array-item-card')) {
      const itemsList = current.closest('.array-items-list');
      if (itemsList) {
        const allItems = Array.from(itemsList.querySelectorAll(':scope > .array-item-card'));
        const index = allItems.indexOf(current);
        segments.unshift(index !== -1 ? index : 0);
      }
    }
    current = current.parentElement;
  }
  
  let pathStr = '';
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (typeof seg === 'number') {
      pathStr += `[${seg}]`;
    } else {
      pathStr += pathStr ? `.${seg}` : seg;
    }
  }
  
  if (isMultiDoc) {
    pathStr = `tab${activeTabIndex}.${pathStr}`;
  }
  
  return pathStr;
}

function updateConditionalFields(container = elFormFieldsContainer, fullData = null) {
  if (!fullData) {
    if (typeof currentMode !== 'undefined' && currentMode === 'graph' && typeof graphEngine !== 'undefined') {
      fullData = graphEngine.toFormData(true, null, graphEngine.activeDrawerNodeId, graphEngine.extractDrawerValues());
    } else {
      fullData = extractFormData(true);
    }
  }
  
  const fieldEls = container.querySelectorAll('.form-group, .switch-container');
  
  fieldEls.forEach(el => {
    const pathStr = getActualFieldPath(el);
    if (!pathStr) return;
    
    const fieldDef = getFieldDefinitionByPath(pathStr);
    if (!fieldDef || !fieldDef.condition) {
      el.classList.remove('condition-hidden');
      return;
    }
    
    const pathVarsMap = {};
    const processedCondition = preprocessCondition(fieldDef.condition, pathStr, fullData, pathVarsMap);
    
    const context = { ...buildEvalContext(fullData, pathStr), ...pathVarsMap };
    const isMet = evaluateCondition(processedCondition, context);
    
    if (isMet) {
      el.classList.remove('condition-hidden');
    } else {
      el.classList.add('condition-hidden');
    }
  });
}

// ── Logic de Synchronisation

/* ==================================================================== *
 * Dépôt non déclaré et import manuel
 *
 * Une seule fenêtre, trois usages, chacun atteint par son propre bouton — il n'y
 * a plus de panneau « Sync » fourre-tout :
 *
 * - `read`   : accueil, paramétrage du dépôt puis lecture. C'est cette lecture
 *              qui ouvre l'éditeur (voir `openRepoSyncFromHome`).
 * - `write`  : éditeur, écriture du fichier généré dans le dépôt qui a été lu.
 * - `import` : éditeur, reprise d'une configuration collée à la main.
 * ==================================================================== */

let syncMode = 'read';

// Coordonnées du dépôt non déclaré effectivement lu dans cette session. Elles
// commandent l'apparition du bouton d'écriture : sans dépôt lu, il n'y a rien à
// pousser. Le jeton n'en fait pas partie — il reste dans son champ, saisi en
// live, et n'est jamais recopié ailleurs.
let repoContext = null;

function initGitSyncUI() {
  const elSyncRepoUrl = document.getElementById('sync-repo-url');
  const elBtnPull = document.getElementById('btn-git-pull');
  const elBtnCommit = document.getElementById('btn-git-commit');
  const elBtnCloseSyncTop = document.getElementById('btn-close-sync-import-top');
  const elSyncOverlay = document.getElementById('sync-modal-overlay');
  const elBtnPushRepo = document.getElementById('btn-push-repo');
  const elBtnImport = document.getElementById('btn-import');

  // Pré-remplissage de l'URL du dépôt par ?repo=… Le paramétrage est proposé
  // aussitôt : depuis l'accueil, c'est l'étape qui précède l'éditeur.
  const repoParam = new URLSearchParams(window.location.search).get('repo');
  if (repoParam) {
    if (elSyncRepoUrl) elSyncRepoUrl.value = repoParam;
    if (currentView === 'home') {
      // Le schéma est celui de la carte, résolu au moment de la lecture : la
      // liste des schémas peut encore être en cours de chargement.
      openRepoSyncFromHome('');
    } else {
      openSyncWindow('write');
    }
  }

  if (elBtnPushRepo) elBtnPushRepo.addEventListener('click', () => openSyncWindow('write'));
  if (elBtnImport) elBtnImport.addEventListener('click', () => openSyncWindow('import'));

  if (elBtnCloseSyncTop) {
    elBtnCloseSyncTop.addEventListener('click', () => toggleSyncImportDrawer(false));
  }
  if (elSyncOverlay) {
    elSyncOverlay.addEventListener('click', () => toggleSyncImportDrawer(false));
  }

  if (elBtnPull) elBtnPull.addEventListener('click', handleGitPull);
  if (elBtnCommit) elBtnCommit.addEventListener('click', handleGitCommit);
}

/**
 * Commandes d'en-tête qui dépendent de ce qui est ouvert.
 * L'écriture vers un dépôt non déclaré n'est proposée qu'après en avoir lu un —
 * et jamais quand un projet Git déclaré est ouvert, où c'est la barre de projet
 * qui publie.
 */
function updateEditorActions() {
  const pushButton = document.getElementById('btn-push-repo');
  if (!pushButton) return;

  const projectOpen = !!(window.FormatterProjects && FormatterProjects.isOpen());
  // Le schéma chargé doit être celui avec lequel le dépôt a été lu : après un
  // changement de schéma, écrire dans ce fichier n'aurait plus de sens.
  const sameSchema = !!repoContext && repoContext.configId === activeConfigId;

  pushButton.style.display = (sameSchema && !projectOpen) ? '' : 'none';
  if (sameSchema) {
    pushButton.title = `Écrire ${repoContext.targetPath} dans ${repoContext.repoUrl} et le pousser`;
  }
}

let syncImportDrawerActive = false;

function openSyncWindow(mode) {
  syncMode = mode;
  toggleSyncImportDrawer(true);
}

function toggleSyncImportDrawer(forceState = null) {
  const elSyncOverlay = document.getElementById('sync-modal-overlay');
  if (!elSyncImportContainer) return;

  if (forceState !== null) {
    syncImportDrawerActive = forceState;
  } else {
    syncImportDrawerActive = !syncImportDrawerActive;
  }

  if (syncImportDrawerActive) {
    applySyncContext();
    elSyncImportContainer.style.display = 'flex';
    if (elSyncOverlay) elSyncOverlay.style.display = 'block';
    if (syncMode === 'import' && elImportTextarea) elImportTextarea.focus();
  } else {
    elSyncImportContainer.style.display = 'none';
    if (elSyncOverlay) elSyncOverlay.style.display = 'none';
  }
}

// Accorde le contenu de la fenêtre à l'usage demandé : chaque bouton n'ouvre que
// ce sur quoi il porte, et rien de ce qui n'aurait pas de sens à ce moment-là.
function applySyncContext() {
  const isRead = syncMode === 'read';
  const isImport = syncMode === 'import';

  const commitButton = document.getElementById('btn-git-commit');
  const pullButton = document.getElementById('btn-git-pull');
  const destGroup = document.getElementById('sync-dest-group');
  const pullLabel = document.getElementById('sync-pull-label');
  const title = document.getElementById('sync-modal-title');
  const hint = document.getElementById('sync-home-hint');

  if (elContentSyncGit) elContentSyncGit.style.display = isImport ? 'none' : 'block';
  if (elContentSyncManual) elContentSyncManual.style.display = isImport ? 'block' : 'none';

  if (title) {
    title.textContent = isImport
      ? 'Importer une configuration'
      : (isRead ? 'Dépôt Git non déclaré' : 'Écrire dans le dépôt');
  }

  // Avant l'éditeur, il n'y a rien à écrire : ni branche de destination, ni commit.
  if (destGroup) destGroup.style.display = isRead ? 'none' : '';
  if (commitButton) commitButton.style.display = isRead ? 'none' : '';
  if (pullLabel) {
    pullLabel.textContent = isRead ? 'Lire le fichier et ouvrir l’éditeur' : 'Relire le fichier du dépôt';
  }
  // En lecture, « écrire » n'est pas encore une option : le bouton de lecture
  // porte seul l'action, et prend donc l'accent.
  if (pullButton) {
    pullButton.classList.toggle('btn-primary', isRead);
    pullButton.classList.toggle('btn-secondary', !isRead);
  }

  if (hint) {
    hint.style.display = isRead ? 'block' : 'none';
    if (isRead) {
      const select = document.getElementById('home-manual-config');
      const option = select && select.selectedIndex >= 0 ? select.options[select.selectedIndex] : null;
      hint.textContent = option
        ? `Le fichier lu dans ce dépôt sera édité avec le schéma « ${option.textContent} ». `
          + `L'éditeur s'ouvre une fois la lecture réussie.`
        : "L'éditeur s'ouvre une fois la lecture réussie.";
    }
  }

  // Le message de l'opération précédente ne survit pas à une nouvelle ouverture.
  hideSyncStatus();
}

function hideSyncStatus() {
  const statusEl = document.getElementById('git-sync-status');
  if (statusEl) statusEl.style.display = 'none';
}

// Verse dans le formulaire le contenu lu dans le dépôt.
function applyPulledData(result) {
  const activeSchema = isMultiDoc ? appSchema[activeTabIndex].schema : appSchema;
  if (activeSchema && activeSchema.fields) {
    populateFormFromData(result.data, activeSchema.fields);
  }

  if (isMultiDoc) {
    tabDataCache[activeTabIndex] = extractFormData();
  }
  updateLiveOutput();
  refreshGraphIfActive();
  displayWarnings(result.warnings);
}

async function handleGitPull() {
  const repoUrl = document.getElementById('sync-repo-url').value.trim();
  const token = document.getElementById('sync-token').value.trim();
  const sourceBranch = document.getElementById('sync-source-branch').value.trim();
  const targetPath = document.getElementById('sync-target-path').value.trim();

  const pullBtn = document.getElementById('btn-git-pull');

  // En amont de l'éditeur, cette lecture est l'étape qui l'ouvre : rien n'est
  // encore chargé, et un dépôt refusé doit laisser l'utilisateur là où il peut
  // corriger ce qu'il vient de saisir.
  const fromHome = syncMode === 'read';

  if (!repoUrl || !sourceBranch || !targetPath) {
    showSyncStatus("Veuillez remplir tous les champs obligatoires (URL du Dépôt, Branche Source, et Fichier cible).", "danger");
    return;
  }

  const configId = fromHome ? syncHomeConfigId() : '';
  if (fromHome && !configId) {
    showSyncStatus(
      "Aucun schéma n'est disponible pour éditer ce fichier : vérifiez les configurations déclarées sur le serveur.",
      "danger"
    );
    return;
  }

  setSyncLoading(pullBtn, true, fromHome ? "Lecture du dépôt..." : "Lecture en cours...");
  showSyncStatus("Clonage et lecture du fichier cible dans le dépôt...", "info");

  try {
    const response = await fetch('/api/sync/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoUrl, token, sourceBranch, targetPath })
    });

    const result = await response.json();
    if (!response.ok || !result.success) {
      throw new Error(result.error || `Erreur serveur (HTTP ${response.status})`);
    }

    // Le dépôt a répondu : le schéma peut être chargé et l'éditeur affiché.
    if (fromHome) {
      await startWithoutProject(configId);
      pendingSyncConfigId = null;

      // Schéma illisible : l'écran d'erreur le dit déjà, et rien ne peut
      // recevoir les valeurs qui viennent d'être lues.
      if (!appSchema) {
        showSyncStatus("Le schéma n'a pas pu être chargé : le fichier lu n'a pas été appliqué.", 'danger');
        return;
      }
    }

    // Ces coordonnées sont celles d'un dépôt réellement lu : c'est ce qui ouvre
    // l'écriture. Posées après le chargement du schéma, qui les remet à zéro.
    repoContext = { repoUrl, sourceBranch, targetPath, configId: activeConfigId };
    updateEditorActions();

    if (result.mode === 'none') {
      const message = result.message || 'Fichier introuvable dans le dépôt.';
      showSyncStatus(message, 'warning');

      // La fenêtre se referme : l'avertissement doit rester lisible dans l'éditeur.
      if (fromHome) {
        displayWarnings([
          `${message} Le formulaire part vierge : le fichier sera créé à la première écriture.`
        ]);
        toggleSyncImportDrawer(false);
        setStatus(`Dépôt lu — ${targetPath} à créer`, 'orange');
      }
      return;
    }

    const modeLabel = result.mode === 'abstract' ? "Mode Abstrait (.formatter-abstract-values.yml)" : "Mode Classique";
    showSyncStatus(`Succès : Configuration chargée avec succès (${modeLabel}) !`, "success");
    applyPulledData(result);

    if (fromHome) {
      toggleSyncImportDrawer(false);
      setStatus(`${targetPath} lu depuis ${sourceBranch}`, 'green');
    }
  } catch (error) {
    showSyncStatus(`Erreur de Pull : ${error.message}`, "danger");
  } finally {
    setSyncLoading(pullBtn, false);
  }
}

async function handleGitCommit() {
  const repoUrl = document.getElementById('sync-repo-url').value.trim();
  const token = document.getElementById('sync-token').value.trim();
  const sourceBranch = document.getElementById('sync-source-branch').value.trim();
  const targetPath = document.getElementById('sync-target-path').value.trim();
  const destOption = document.querySelector('input[name="sync-dest-option"]:checked').value;
  
  const destBranch = destOption === 'feature' ? 'feature/form-update' : sourceBranch;
  const commitBtn = document.getElementById('btn-git-commit');

  if (!repoUrl || !sourceBranch || !targetPath) {
    showSyncStatus("Veuillez remplir tous les champs obligatoires (URL du Dépôt, Branche Source, et Fichier cible).", "danger");
    return;
  }

  // Écriture directe dans un dépôt, hors projet : c'est le fichier affiché dans
  // l'aperçu qui part, à l'emplacement saisi dans cette fenêtre.
  const outputs = buildOutputs();
  const active = outputs[activeOutputIndex] || outputs[0] || null;
  const content = active ? active.text : '';

  // Un fichier issu d'un gabarit ne se relit pas : les valeurs saisies partent
  // à côté de lui, pour pouvoir rouvrir le formulaire dessus.
  const abstractValues = (active && active.hasTemplate) ? activeFormData() : null;

  setSyncLoading(commitBtn, true, "Commit en cours...");
  showSyncStatus("Préparation, commit et push sur la branche de destination...", "info");

  try {
    const response = await fetch('/api/sync/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoUrl, token, sourceBranch, destBranch, targetPath, content, abstractValues })
    });

    const result = await response.json();
    if (!response.ok || !result.success) {
      throw new Error(result.error || `Erreur serveur (HTTP ${response.status})`);
    }

    const linkLabel = result.pushedDirectly
      ? 'Voir le fichier sur la forge ↗'
      : 'Ouvrir la merge / pull request ↗';
    showSyncStatus(
      `Fichier poussé sur <code>${escapeForHtml(result.destBranch)}</code>. `
      + `<a href="${escapeForHtml(result.mergeRequestUrl)}" target="_blank" rel="noopener">${linkLabel}</a>`,
      'success',
      true
    );
  } catch (error) {
    showSyncStatus(`Erreur de Commit : ${error.message}`, "danger");
  } finally {
    setSyncLoading(commitBtn, false);
  }
}

// Même coquille de message que partout ailleurs dans l'application (`.notice`).
function showSyncStatus(message, type, isHtml = false) {
  const statusEl = document.getElementById('git-sync-status');
  if (!statusEl) return;

  statusEl.className = `notice notice-${type || 'info'}`;
  statusEl.style.display = 'block';
  if (isHtml) {
    statusEl.innerHTML = message;
  } else {
    statusEl.textContent = message;
  }
}

function setSyncLoading(btn, isLoading, loadingText = '') {
  if (!btn) return;
  if (isLoading) {
    btn.disabled = true;
    btn.dataset.originalText = btn.innerHTML;
    btn.innerHTML = `
      <svg class="icon loading-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 14px; height: 14px;">
        <line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="7.76" y2="7.76"/><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="7.76" y2="16.24"/><line x1="16.24" y1="7.76" x2="19.07" y2="4.93"/>
      </svg>
      <span>${loadingText}</span>
    `;
  } else {
    btn.disabled = false;
    if (btn.dataset.originalText) {
      btn.innerHTML = btn.dataset.originalText;
    }
  }
}


