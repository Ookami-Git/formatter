/**
 * Couche de gestion de projets Git.
 *
 * Parcours utilisateur : l'accueil affiche les projets de la forge → choisir un
 * projet (ou le reprendre parmi les récents) → choisir la branche source → le
 * formulaire se charge tout seul depuis .formatter.yml → éditer → « Pousser les
 * changements ».
 *
 * Ce module possède le bloc « Projets Git » de l'écran d'accueil : c'est lui
 * qui rend l'arborescence, la recherche et la liste de reprise.
 *
 * Tout l'état Git vit côté serveur ; ce module ne conserve que le contexte du
 * projet ouvert pour construire les appels API.
 */
(function () {
  const state = {
    providers: [],
    providerId: null,
    user: null,
    manifestPath: '.formatter.yml',
    defaultWorkBranch: 'formatter',

    // Forge dont l'arborescence est actuellement affichée, pour ne pas la
    // recharger à chaque retour sur l'accueil.
    treeProviderId: null,

    // Projet en cours d'ouverture (entre le clic et la validation de la branche)
    pending: null,

    // Projet ouvert
    project: null,
    sourceBranch: null,
    workBranch: null,
    manifest: null,
    availableConfigs: [],

    // .formatter.yml préparé ou modifié côté serveur mais jamais poussé : soit
    // la branche de travail n'existe pas encore sur la forge, soit la copie
    // locale la prolonge d'un commit de paramètres.
    pendingCommit: false,

    // Branche de travail publiée sur la forge, et reconstruite depuis une autre
    // branche source : la publication devra la remplacer.
    workBranchExisted: false,
    diverged: false,
    pushForce: false
  };

  // La liste des forges est connue : l'accueil peut être rendu.
  let ready = false;

  // Projet demandé par un lien reçu, en attente d'ouverture (le plus souvent
  // parce que le destinataire doit d'abord se connecter à la forge).
  let pendingDeepLink = null;

  const $ = id => document.getElementById(id);

  /* ================================================================ *
   * Utilitaires d'interface
   * ================================================================ */

  function showStatus(elementId, message, type, isHtml = false) {
    const element = $(elementId);
    if (!element) return;
    element.style.display = 'block';
    element.className = `projects-status projects-status-${type || 'info'}`;
    if (isHtml) {
      element.innerHTML = message;
    } else {
      element.textContent = message;
    }
  }

  function hideStatus(elementId) {
    const element = $(elementId);
    if (element) element.style.display = 'none';
  }

  function setBusy(button, isBusy, busyLabel) {
    if (!button) return;
    if (isBusy) {
      button.disabled = true;
      if (!button.dataset.idleLabel) button.dataset.idleLabel = button.innerHTML;
      button.innerHTML = `<span class="projects-spinner"></span> ${busyLabel || 'Patientez…'}`;
    } else {
      button.disabled = false;
      if (button.dataset.idleLabel) {
        button.innerHTML = button.dataset.idleLabel;
        delete button.dataset.idleLabel;
      }
    }
  }

  function toggleModal(id, visible) {
    const modal = $(id);
    const overlay = $('projects-overlay');
    if (!modal) return;
    modal.style.display = visible ? 'flex' : 'none';
    if (visible) {
      // Une fenêtre attend une action : l'écran d'attente d'ouverture n'a plus
      // lieu d'être — connexion à la forge, assistant d'initialisation…
      if (window.AppBoot) AppBoot.hide();
      if (overlay) overlay.style.display = 'block';
    } else if (!isAnyLayerOpen()) {
      if (overlay) overlay.style.display = 'none';
    }
  }

  const LAYERS = [
    'git-login-modal',
    'project-open-modal',
    'project-setup-modal',
    'project-resync-modal',
    'project-delete-modal',
    'project-push-modal'
  ];

  function isAnyLayerOpen() {
    return LAYERS.some(id => {
      const element = $(id);
      return element && element.style.display !== 'none';
    });
  }

  function closeAllLayers() {
    LAYERS.forEach(id => { const element = $(id); if (element) element.style.display = 'none'; });
    const overlay = $('projects-overlay');
    if (overlay) overlay.style.display = 'none';

    // L'utilisateur referme la connexion sans ouvrir le projet du lien reçu :
    // l'application ne doit pas rester en attente.
    if (pendingDeepLink) {
      abandonDeepLink('Projet non ouvert : connectez-vous à la forge pour y accéder.');
    }
  }

  /* ================================================================ *
   * Appels API
   * ================================================================ */

  async function api(path, options = {}) {
    const response = await fetch(path, {
      method: options.method || 'GET',
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined
    });

    let payload = {};
    try {
      payload = await response.json();
    } catch (e) {
      payload = {};
    }

    if (!response.ok || payload.success === false) {
      const error = new Error(payload.error || `Erreur serveur (HTTP ${response.status})`);
      error.code = payload.code;
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  // Une session expirée renvoie systématiquement l'utilisateur vers la connexion.
  function handleApiError(error, statusElementId) {
    if (error.code === 'AUTH_REQUIRED') {
      state.user = null;
      renderUserChip();
      openLoginModal();
      showStatus('git-login-status', error.message, 'warning');
      return;
    }
    if (statusElementId) showStatus(statusElementId, error.message, 'danger');
  }

  /* ================================================================ *
   * Connexion à la forge
   * ================================================================ */

  function currentProvider() {
    return state.providers.find(provider => provider.id === state.providerId) || null;
  }

  // Nom et logo de la forge, pour le bouton de connexion déléguée. Les logos
  // viennent de la police d'icônes déjà embarquée.
  const FORGE_BRANDS = {
    gitlab: { label: 'GitLab', icon: 'fa-gitlab' },
    github: { label: 'GitHub', icon: 'fa-github' }
  };

  function forgeBrand(provider) {
    return (provider && FORGE_BRANDS[provider.type]) || { label: 'la forge', icon: 'fa-git-alt' };
  }

  const LOGIN_MODES = ['oauth', 'token', 'password'];

  function loginModes(provider) {
    if (!provider) return ['token', 'password'];
    return LOGIN_MODES.filter(mode => (
      mode === 'oauth' ? provider.oauth
        : mode === 'token' ? provider.allowTokenLogin
          : provider.allowPasswordLogin
    ));
  }

  function openLoginModal() {
    const provider = currentProvider();
    if (provider) {
      $('git-login-target').textContent = `${provider.name} — ${provider.baseUrl}`;
      const helpLink = $('login-help-link');
      if (helpLink) helpLink.href = provider.helpUrl || provider.baseUrl;

      const brand = forgeBrand(provider);
      $('tab-login-oauth').textContent = brand.label;
      $('login-oauth-label').textContent = `Se connecter avec ${brand.label}`;
      $('login-oauth-icon').className = `fa-brands ${brand.icon}`;

      // Seuls les moyens d'entrée déclarés par l'administrateur sont proposés,
      // et il n'y a rien à départager quand il n'en reste qu'un.
      const modes = loginModes(provider);
      LOGIN_MODES.forEach(mode => {
        $(`tab-login-${mode}`).style.display = modes.includes(mode) ? '' : 'none';
      });
      $('login-tabs').style.display = modes.length > 1 ? '' : 'none';

      // La connexion déléguée est le chemin le plus court : c'est elle qui
      // s'ouvre quand la forge la propose.
      switchLoginTab(modes[0] || 'token');
    }
    hideStatus('git-login-status');
    toggleModal('git-login-modal', true);

    const focusable = { token: 'login-token', password: 'login-username' }[activeLoginMode()];
    if (focusable) $(focusable).focus();
  }

  /**
   * Départ vers la forge : la page courante est passée en adresse de retour, de
   * sorte qu'un lien de projet reçu s'ouvre tout seul après la connexion.
   */
  function startOAuthLogin() {
    const provider = currentProvider();
    if (!provider || !provider.oauth) return;

    const returnTo = window.location.pathname + window.location.search;
    window.location.assign(
      `/api/auth/oauth/start?provider=${encodeURIComponent(provider.id)}`
      + `&returnTo=${encodeURIComponent(returnTo)}`
    );
  }

  function activeLoginMode() {
    return LOGIN_MODES.find(mode => $(`tab-login-${mode}`).classList.contains('active')) || 'token';
  }

  function switchLoginTab(mode) {
    LOGIN_MODES.forEach(candidate => {
      $(`tab-login-${candidate}`).classList.toggle('active', candidate === mode);
      $(`login-pane-${candidate}`).style.display = candidate === mode ? '' : 'none';
    });
    // La connexion déléguée a son propre bouton : le bouton de validation des
    // identifiants n'aurait rien à envoyer.
    $('login-actions').style.display = mode === 'oauth' ? 'none' : '';
  }

  async function submitLogin() {
    const button = $('btn-git-login');
    const mode = activeLoginMode();
    if (mode === 'oauth') return startOAuthLogin();

    const body = { providerId: state.providerId, mode };
    if (mode === 'token') {
      body.token = $('login-token').value.trim();
      if (!body.token) return showStatus('git-login-status', "Saisissez un jeton d'accès personnel.", 'danger');
    } else {
      body.username = $('login-username').value.trim();
      body.password = $('login-password').value;
      if (!body.username || !body.password) {
        return showStatus('git-login-status', 'Saisissez votre identifiant et votre mot de passe.', 'danger');
      }
    }

    setBusy(button, true, 'Connexion…');
    hideStatus('git-login-status');

    try {
      const result = await api('/api/auth/login', { method: 'POST', body });
      state.user = result.user;

      // Les secrets ne doivent pas rester dans le DOM après usage.
      $('login-token').value = '';
      $('login-password').value = '';

      renderUserChip();
      toggleModal('git-login-modal', false);

      // Connexion déclenchée par un lien reçu : on va droit au projet.
      if (pendingDeepLink) openDeepLink();
      else renderHomeGit();
    } catch (error) {
      showStatus('git-login-status', error.message, 'danger');
    } finally {
      setBusy(button, false);
    }
  }

  async function logout() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch (e) {
      // Peu importe : on nettoie l'état local dans tous les cas.
    }
    state.user = null;
    state.treeProviderId = null;
    $('projects-tree').innerHTML = '';

    // Se déconnecter revient à quitter son poste de travail : le projet ouvert
    // est refermé et l'application retourne à son point de départ.
    leaveProject();
  }

  function renderUserChip() {
    const container = $('projects-user');
    const chip = $('projects-user-chip');
    if (!container || !chip) return;

    if (!state.user) {
      container.style.display = 'none';
      return;
    }
    container.style.display = 'flex';
    chip.textContent = `@${state.user.username}`;
    chip.title = state.user.name || state.user.username;
  }

  /* ================================================================ *
   * Arborescence des groupes et projets
   * ================================================================ */

  function nodeIcon(node) {
    if (node.kind === 'group') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>';
  }

  function createNodeElement(node, depth) {
    const item = document.createElement('div');
    item.className = `projects-node projects-node-${node.kind}`;
    item.style.paddingLeft = `${8 + depth * 16}px`;
    item.setAttribute('role', 'treeitem');

    if (node.unreachable) {
      item.classList.add('projects-node-error');
      item.innerHTML = `<span class="projects-node-icon">⚠</span><span class="projects-node-label">${escapeHtml(node.label)}</span>`;
      item.title = node.error || 'Inaccessible';
      return { item, children: null };
    }

    const chevron = node.kind === 'group'
      ? '<span class="projects-node-chevron">▸</span>'
      : '<span class="projects-node-chevron projects-node-chevron-empty"></span>';

    item.innerHTML = `
      ${chevron}
      <span class="projects-node-icon">${nodeIcon(node)}</span>
      <span class="projects-node-label">${escapeHtml(node.name)}</span>
      ${node.path ? `<span class="projects-node-path">${escapeHtml(node.path)}</span>` : ''}
    `;

    const children = document.createElement('div');
    children.className = 'projects-node-children';
    children.style.display = 'none';

    if (node.kind === 'group') {
      item.addEventListener('click', () => toggleGroup(node, item, children, depth));
    } else {
      item.addEventListener('click', () => startProjectOpen(node, item));
    }

    return { item, children };
  }

  async function toggleGroup(node, item, children, depth) {
    const isOpen = children.style.display !== 'none';
    if (isOpen) {
      children.style.display = 'none';
      item.classList.remove('is-open');
      return;
    }

    item.classList.add('is-open');
    children.style.display = 'block';

    if (children.dataset.loaded === '1') return;

    children.innerHTML = '<div class="projects-node-loading">Chargement…</div>';
    try {
      const result = await api(`/api/git/tree?provider=${encodeURIComponent(state.providerId)}&group=${encodeURIComponent(node.id)}`);
      children.innerHTML = '';
      if (result.nodes.length === 0) {
        children.innerHTML = '<div class="projects-node-empty">Aucun sous-groupe ni projet visible ici.</div>';
      }
      result.nodes.forEach(child => appendNode(children, child, depth + 1));
      children.dataset.loaded = '1';
    } catch (error) {
      children.innerHTML = `<div class="projects-node-error-inline">${escapeHtml(error.message)}</div>`;
      handleApiError(error, null);
    }
  }

  function appendNode(container, node, depth) {
    const { item, children } = createNodeElement(node, depth);
    container.appendChild(item);
    if (children) container.appendChild(children);
  }

  async function loadTree() {
    const tree = $('projects-tree');
    tree.innerHTML = '<div class="projects-node-loading">Chargement de l\'arborescence…</div>';

    try {
      const result = await api(`/api/git/tree?provider=${encodeURIComponent(state.providerId)}`);
      tree.innerHTML = '';
      if (result.nodes.length === 0) {
        tree.innerHTML = '<div class="projects-node-empty">Aucune racine déclarée pour cette forge. Contactez votre administrateur (GIT_PROVIDERS_JSON).</div>';
        return;
      }
      result.nodes.forEach(node => appendNode(tree, node, 0));
    } catch (error) {
      tree.innerHTML = '';
      handleApiError(error, null);
      if (error.code !== 'AUTH_REQUIRED') {
        tree.innerHTML = `<div class="projects-node-error-inline">${escapeHtml(error.message)}</div>`;
      }
    }
  }

  let searchTimer = null;
  function onSearchInput(event) {
    const query = event.target.value.trim();
    clearTimeout(searchTimer);

    if (query.length < 2) {
      searchTimer = setTimeout(loadTree, 150);
      return;
    }

    searchTimer = setTimeout(async () => {
      const tree = $('projects-tree');
      tree.innerHTML = '<div class="projects-node-loading">Recherche…</div>';
      try {
        const result = await api(`/api/git/search?provider=${encodeURIComponent(state.providerId)}&q=${encodeURIComponent(query)}`);
        tree.innerHTML = '';
        if (result.nodes.length === 0) {
          tree.innerHTML = '<div class="projects-node-empty">Aucun projet ne correspond.</div>';
          return;
        }
        result.nodes.forEach(node => appendNode(tree, node, 0));
      } catch (error) {
        tree.innerHTML = '';
        handleApiError(error, null);
      }
    }, 300);
  }

  /* ================================================================ *
   * Ouverture d'un projet
   * ================================================================ */

  // Le nœud cliqué porte l'état de l'ouverture : un projet déjà engagé s'ouvre
  // sans modale, il n'y a donc aucune autre surface pour l'afficher.
  function setNodeBusy(item, label) {
    if (!item) return () => {};

    item.classList.add('projects-node-busy');
    const hint = document.createElement('span');
    hint.className = 'projects-node-busy-hint';
    hint.textContent = label;
    item.appendChild(hint);

    return () => {
      item.classList.remove('projects-node-busy');
      hint.remove();
    };
  }

  /**
   * Clic sur un projet. Un projet déjà en cours de travail impose sa branche
   * source — inscrite dans son `.formatter.yml` — et s'ouvre donc directement.
   * La branche n'est demandée que pour un projet jamais engagé.
   */
  async function startProjectOpen(project, item) {
    const done = setNodeBusy(item, 'Lecture de l’état du projet…');

    let projectState = null;
    try {
      projectState = await api(
        `/api/git/project-state?provider=${encodeURIComponent(state.providerId)}`
        + `&project=${encodeURIComponent(project.id)}`
      );
    } catch (error) {
      done();
      handleApiError(error, null);
      if (error.code !== 'AUTH_REQUIRED' && typeof displayWarnings === 'function') {
        displayWarnings([`Lecture de l'état du projet impossible — ${error.message}`]);
      }
      return;
    }

    if (!projectState.inProgress) {
      done();
      return askSourceBranch(project, projectState);
    }

    // Travail déjà engagé : on ouvre, sans rien demander.
    try {
      const result = await api('/api/git/open', {
        method: 'POST',
        body: {
          provider: state.providerId,
          project: project.id,
          sourceBranch: projectState.sourceBranch || undefined
        }
      });

      if (result.needsSetup) {
        openSetupWizard(result);
        return;
      }

      await applyOpenedProject(result);
    } catch (error) {
      handleApiError(error, null);
      if (error.code !== 'AUTH_REQUIRED' && typeof displayWarnings === 'function') {
        displayWarnings([`Ouverture du projet impossible — ${error.message}`]);
      }
    } finally {
      done();
    }
  }

  // Projet jamais engagé : la base reste à choisir.
  async function askSourceBranch(project, projectState) {
    state.pending = project;

    $('project-open-name').textContent = project.label || project.name;
    $('project-open-explain').textContent =
      `Une branche de ce dépôt : le projet en est cloné, puis l'édition se poursuit sur la branche de travail `
      + `« ${state.defaultWorkBranch} ». La branche source n'est jamais modifiée.`;
    hideStatus('project-open-status');

    toggleModal('project-open-modal', true);

    try {
      const result = await fillRemoteBranches($('project-open-branch'), project.id, projectState && projectState.sourceBranch);
      if (result.branches.length === 0) {
        showStatus('project-open-status', 'Ce dépôt ne contient aucune branche exploitable.', 'warning');
      }
    } catch (error) {
      handleApiError(error, 'project-open-status');
    }
  }

  /**
   * Remplit un sélecteur avec les branches **de la forge**, jamais des branches
   * locales : c'est la seule liste que tous les utilisateurs voient à
   * l'identique. La branche de travail en est exclue côté serveur.
   */
  async function fillRemoteBranches(select, projectId, preferred) {
    select.innerHTML = '<option>Chargement des branches…</option>';
    select.disabled = true;

    const result = await api(
      `/api/git/branches?provider=${encodeURIComponent(state.providerId)}&project=${encodeURIComponent(projectId)}`
    );

    select.innerHTML = '';
    if (result.branches.length === 0) {
      select.innerHTML = '<option value="">Aucune branche disponible</option>';
      return result;
    }

    result.branches.forEach(branch => {
      const option = document.createElement('option');
      option.value = branch.name;
      option.textContent = branch.isDefault ? `${branch.name} (par défaut)` : branch.name;
      select.appendChild(option);
    });

    const target = [preferred, result.defaultBranch]
      .find(name => name && result.branches.some(branch => branch.name === name));
    if (target) select.value = target;

    select.disabled = false;
    return result;
  }

  async function confirmProjectOpen() {
    const button = $('btn-project-open-confirm');
    const sourceBranch = $('project-open-branch').value;
    if (!state.pending || !sourceBranch) return;

    setBusy(button, true, 'Ouverture…');
    showStatus('project-open-status', 'Clonage du dépôt et lecture de la configuration projet…', 'info');

    try {
      const result = await api('/api/git/open', {
        method: 'POST',
        body: { provider: state.providerId, project: state.pending.id, sourceBranch }
      });

      if (result.needsSetup) {
        toggleModal('project-open-modal', false);
        openSetupWizard(result);
        return;
      }

      toggleModal('project-open-modal', false);
      await applyOpenedProject(result);
    } catch (error) {
      handleApiError(error, 'project-open-status');
    } finally {
      setBusy(button, false);
    }
  }

  /* ================================================================ *
   * Paramètres du projet
   *
   * Une seule fenêtre pour les deux moments de la vie de `.formatter.yml` :
   * l'initialisation d'un projet qui n'en a pas, et la modification des
   * paramètres d'un projet ouvert. Les champs sont les mêmes, seul le contrat
   * change — d'où ce mode.
   * ================================================================ */

  let setupMode = 'create';

  /**
   * Sorties déclarées par le schéma choisi dans la fenêtre.
   *
   * `null` : pas encore lues (ou schéma illisible) — la fenêtre demande alors le
   * fichier à l'utilisateur, comme avant. Un tableau vide a le même effet : le
   * schéma ne déclare rien. Sinon, ce sont ces fichiers qui seront écrits, et il
   * n'y a plus rien à demander.
   */
  let setupOutputs = null;

  // Les sorties déclarées par un schéma chargé, tous documents confondus, avec
  // leur chemin résolu sur les valeurs par défaut : c'est ce que le projet
  // écrira au départ, avant toute saisie.
  function declaredOutputsOf(result) {
    const documents = result.isMultiDoc
      ? (result.data || [])
      : [{ tabName: '', schema: result.data }];

    const outputs = [];
    documents.forEach((doc, docIndex) => {
      const schema = doc.schema || {};
      if (!declaresOutputs(schema)) return;

      const defaults = typeof getDefaultValues === 'function' ? getDefaultValues(schema.fields) : {};
      resolveOutputs(schema, defaults).forEach(resolved => {
        outputs.push({
          ...resolved,
          // Même clé que celle envoyée à la publication (`buildOutputs`) : deux
          // documents peuvent nommer leurs sorties de la même façon, et le relevé
          // de `.formatter.yml` doit désigner la même chose des deux côtés.
          id: result.isMultiDoc ? `tab${docIndex}.${resolved.id}` : resolved.id,
          docName: doc.tabName || ''
        });
      });
    });
    return outputs;
  }

  async function loadSetupOutputs() {
    const configId = $('setup-config').value;
    if (!configId) {
      setupOutputs = null;
      return renderSetupOutputs();
    }

    setupOutputs = null;
    renderSetupOutputs('loading');

    const params = new URLSearchParams({ config: configId });
    const ref = setupRefValue();
    if (ref) params.set('branch', ref);

    try {
      setupOutputs = declaredOutputsOf(await api(`/api/config?${params.toString()}`));
    } catch (error) {
      // Schéma illisible d'ici : la fenêtre retombe sur la saisie manuelle, et
      // l'ouverture du projet dira ce qui ne va pas.
      setupOutputs = null;
    }
    renderSetupOutputs();
  }

  /**
   * Le fichier généré : imposé par le schéma, ou demandé.
   *
   * Un schéma qui déclare ses sorties ne laisse rien à choisir — les chemins
   * peuvent même dépendre des valeurs saisies. La fenêtre les montre alors en
   * lecture seule, et le champ de saisie disparaît.
   */
  function renderSetupOutputs(state) {
    const manual = $('setup-output-group');
    const declared = $('setup-outputs-declared');
    if (!manual || !declared) return;

    if (state === 'loading') {
      manual.style.display = 'none';
      declared.style.display = 'block';
      declared.innerHTML = '<p class="projects-hint">Lecture du schéma…</p>';
      return;
    }

    if (!setupOutputs || setupOutputs.length === 0) {
      manual.style.display = '';
      declared.style.display = 'none';
      declared.innerHTML = '';
      return;
    }

    manual.style.display = 'none';
    declared.style.display = 'block';

    const rows = setupOutputs.map(output => {
      const label = output.docName ? `${escapeHtml(output.docName)} · ${escapeHtml(output.name)}` : escapeHtml(output.name);
      const note = output.pathError
        ? `<span class="projects-file-note">chemin incomplet : ${escapeHtml(output.pathError)}</span>`
        : (output.included ? '' : '<span class="projects-file-note">générée sous condition</span>');
      return `
        <li>
          <code>${escapeHtml(output.path || '—')}</code>
          <span class="projects-file-meta">${label} · ${escapeHtml(output.format)}</span>
          ${note}
        </li>`;
    }).join('');

    // Une liste en lecture seule sous ce libellé se passe d'explication : ce que
    // le schéma impose n'est pas modifiable ici, cela se voit.
    declared.innerHTML = `
      <label class="form-label">Fichiers générés</label>
      <ul class="projects-files">${rows}</ul>`;
  }

  function fillConfigSelect(configs, selectedId) {
    const configSelect = $('setup-config');
    configSelect.innerHTML = '';
    configs.forEach(config => {
      const option = document.createElement('option');
      option.value = config.id;
      option.textContent = `${config.name} (${config.id})`;
      option.dataset.supportsRef = config.supportsRef ? '1' : '0';
      configSelect.appendChild(option);
    });

    // Une configuration retirée de l'instance ne doit pas être remplacée en
    // silence : elle reste affichée, et le serveur refusera l'enregistrement
    // tant qu'une configuration connue n'aura pas été choisie.
    if (selectedId && !configs.some(config => config.id === selectedId)) {
      const orphan = document.createElement('option');
      orphan.value = selectedId;
      orphan.textContent = `${selectedId} (inconnue de cette instance)`;
      orphan.dataset.supportsRef = '1';
      configSelect.insertBefore(orphan, configSelect.firstChild);
    }
    if (selectedId) configSelect.value = selectedId;
  }

  // Projet sans `.formatter.yml` : le fichier est à créer.
  function openSetupWizard(openResult) {
    setupMode = 'create';
    state.pending = openResult.project;
    state.sourceBranch = openResult.sourceBranch;
    state.availableConfigs = openResult.availableConfigs || [];

    $('project-setup-title').textContent = 'Initialiser le projet';
    $('btn-project-setup-confirm').textContent = 'Créer .formatter.yml et poursuivre';
    $('project-setup-intro').innerHTML =
      `<code>${escapeHtml(openResult.manifestPath)}</code> est absent de `
      + `<strong>${escapeHtml(openResult.project.name)}</strong>. Rien ne partira sur la forge avant votre `
      + 'première publication.';

    fillConfigSelect(state.availableConfigs, '');
    // Projet neuf : il suivra la version par défaut du schéma, sauf choix contraire.
    setupRef = '';
    $('setup-output').value = '';
    $('setup-format').value = '';
    refreshSetupSchema();

    hideStatus('project-setup-status');
    toggleModal('project-setup-modal', true);

    // Le schéma dit peut-être déjà où vont ses fichiers : dans ce cas il n'y a
    // rien à demander.
    loadSetupOutputs();
  }

  /**
   * Projet ouvert : les mêmes paramètres, pré-remplis avec le manifeste en
   * place. Le schéma, le fichier généré et son format se changent ici — le
   * sélecteur de configuration de l'en-tête est masqué tant qu'un projet est
   * ouvert, puisque c'est `.formatter.yml` qui décide.
   */
  function openSettingsModal() {
    if (!state.project || !state.manifest) return;
    setupMode = 'edit';

    $('project-setup-title').textContent = 'Paramètres du projet';
    $('btn-project-setup-confirm').textContent = 'Enregistrer les paramètres';
    $('project-setup-intro').innerHTML =
      `Paramètres de <code>${escapeHtml(state.manifestPath)}</code>, partagés par tous les participants et `
      + 'envoyés à la prochaine publication. Changer le fichier généré y déplace les valeurs déjà saisies.';

    fillConfigSelect(state.availableConfigs, state.manifest.config.id);
    setupRef = state.manifest.config.ref || '';
    refreshSetupSchema();

    const primary = state.manifest.outputs[0] || null;
    $('setup-output').value = primary ? primary.path : '';
    $('setup-format').value = primary && primary.format ? primary.format : '';

    hideStatus('project-setup-status');
    toggleModal('project-setup-modal', true);

    loadSetupOutputs();
    $('setup-output').focus();
  }

  /* ---------------------------------------------------------------- *
   * Version du schéma
   *
   * `config.ref` désigne une branche ou un tag du dépôt **du schéma**, pas du
   * projet : c'est la confusion que cette partie de la fenêtre doit lever. Les
   * versions sont donc listées, jamais devinées par l'utilisateur.
   * ---------------------------------------------------------------- */

  /**
   * Version retenue dans la fenêtre. Le sélecteur est peuplé par un `ls-remote`
   * qui peut arriver après l'ouverture : c'est cette variable, et non l'état du
   * contrôle, qui dit ce que la fenêtre enregistrera. Vide = version par défaut
   * du dépôt de schéma.
   */
  let setupRef = '';

  // Les listes arrivent dans l'ordre des réponses, pas des sélections : seul le
  // dernier chargement demandé a le droit de peindre la fenêtre.
  let setupRefLoadId = 0;

  // Un `ls-remote` par dépôt de schéma est déjà lent, et la fenêtre revient
  // souvent sur la même configuration.
  const schemaRefsCache = new Map();

  // Un schéma que l'instance ne déclare plus : il n'a aucun dépôt à interroger,
  // et le serveur refusera de l'enregistrer.
  function setupConfigIsKnown() {
    const configId = $('setup-config').value;
    return (state.availableConfigs || []).some(item => item.id === configId);
  }

  function setupSupportsRef() {
    const select = $('setup-config');
    const option = select.options[select.selectedIndex];
    return !!option && option.dataset.supportsRef === '1';
  }

  // Ce que le manifeste enregistrera : rien si le schéma n'est pas servi par Git.
  function setupRefValue() {
    return setupSupportsRef() ? setupRef.trim() : '';
  }

  async function fetchSchemaRefs(configId) {
    if (!schemaRefsCache.has(configId)) {
      schemaRefsCache.set(
        configId,
        api(`/api/branches?config=${encodeURIComponent(configId)}`)
          // Un dépôt momentanément injoignable ne doit pas condamner la fenêtre
          // pour le reste de la session.
          .catch(error => { schemaRefsCache.delete(configId); throw error; })
      );
    }
    return schemaRefsCache.get(configId);
  }

  /**
   * Peuple le sélecteur de version, ou retombe sur la saisie libre.
   *
   * Une configuration retirée de l'instance, un dépôt injoignable ou un jeton
   * serveur périmé rendent la liste impossible : la version reste alors saisie
   * à la main plutôt que de bloquer l'initialisation du projet. La liste seule
   * parle — l'aide n'apparaît que quand quelque chose ne va pas.
   */
  async function loadSetupRefChoices() {
    if (!setupSupportsRef()) return;

    const configId = $('setup-config').value;
    const select = $('setup-ref');
    const manual = $('setup-ref-manual');
    const loadId = ++setupRefLoadId;

    manual.style.display = 'none';
    select.style.display = '';
    select.disabled = true;
    select.innerHTML = '<option value="">Lecture des versions…</option>';
    setSetupRefHint('');

    let refs;
    try {
      refs = await fetchSchemaRefs(configId);
    } catch (error) {
      if (loadId !== setupRefLoadId) return;

      select.style.display = 'none';
      select.innerHTML = '';
      manual.style.display = '';
      manual.value = setupRef;
      setSetupRefHint(setupConfigIsKnown()
        ? `Versions non listées (${escapeHtml(error.message)}) : saisissez une branche ou un tag du dépôt du schéma.`
        : "Ce schéma n'est plus déclaré dans l'application.");
      return;
    }

    if (loadId !== setupRefLoadId) return;

    const branches = Array.isArray(refs.branches) ? refs.branches : [];
    const tags = Array.isArray(refs.tags) ? refs.tags : [];

    select.innerHTML = '';
    select.appendChild(new Option(
      refs.defaultBranch ? `Version par défaut (${refs.defaultBranch})` : 'Version par défaut',
      ''
    ));

    addSetupRefGroup(select, 'Branches', branches);
    addSetupRefGroup(select, 'Tags', tags);

    // Une version inscrite dans `.formatter.yml` mais absente du dépôt reste
    // affichée : elle est signalée, pas remplacée en silence. Le repère est le
    // premier `optgroup`, seul enfant direct du sélecteur juste après l'option
    // par défaut — une option de groupe n'en est pas un et ferait échouer
    // `insertBefore`.
    if (setupRef && !branches.includes(setupRef) && !tags.includes(setupRef)) {
      const missing = new Option(`${setupRef} (introuvable)`, setupRef);
      select.insertBefore(missing, select.children[1] || null);
    }

    select.value = setupRef;
    select.disabled = false;

    if (branches.length === 0 && tags.length === 0) {
      setSetupRefHint('Le dépôt du schéma ne publie aucune branche ni aucun tag.');
    }
  }

  function addSetupRefGroup(select, label, names) {
    if (names.length === 0) return;
    const group = document.createElement('optgroup');
    group.label = label;
    names.forEach(name => group.appendChild(new Option(name, name)));
    select.appendChild(group);
  }

  // Une aide vide ne laisse pas de blanc sous le champ.
  function setSetupRefHint(html) {
    const hint = $('setup-ref-hint');
    if (!hint) return;
    hint.innerHTML = html;
    hint.style.display = html ? '' : 'none';
  }

  /**
   * Remet la partie « schéma » de la fenêtre en accord avec la configuration
   * choisie : la version n'a de sens que pour un schéma servi par Git, et sa
   * liste appartient au dépôt de ce schéma.
   */
  function refreshSetupSchema() {
    const supportsRef = setupSupportsRef();
    $('setup-ref-group').style.display = supportsRef ? '' : 'none';
    if (supportsRef) loadSetupRefChoices();
  }

  /**
   * Le manifeste que la fenêtre enregistre.
   *
   * Quand le schéma déclare ses sorties, la liste `outputs` est le relevé de ce
   * qu'il produira — chemins résolus sur les valeurs par défaut — et la
   * publication la remettra à jour. Sinon, elle porte l'unique fichier saisi ici.
   *
   * @returns {object|null} `null` quand un fichier est attendu et n'a pas été saisi.
   */
  function collectSetupForm() {
    const declared = setupOutputs && setupOutputs.length > 0;

    let outputs;
    if (declared && setupMode === 'edit') {
      // Le relevé des fichiers est tenu par la publication, qui seule connaît les
      // valeurs saisies : la fenêtre des paramètres n'y touche pas, sinon elle
      // ramènerait les chemins à ce que donnent les valeurs par défaut — et
      // déplacerait les fichiers déjà écrits.
      outputs = [];
    } else if (declared) {
      // Un chemin qu'aucune valeur ne permet encore de résoudre n'est pas inscrit :
      // il le sera à la première publication, quand le formulaire sera rempli.
      outputs = setupOutputs
        .filter(output => output.path && !output.pathError)
        .map(output => ({
          id: output.id,
          path: output.path,
          format: output.format,
          keepEmpty: output.keepEmpty
        }));
    } else {
      const outputPath = $('setup-output').value.trim();
      if (!outputPath) return null;

      // Le sort des valeurs vides se règle sur l'aperçu, là où on en voit l'effet.
      // Cette fenêtre ne le redemande pas : elle enregistre ce qui y est coché.
      const keepEmpty = document.getElementById('chk-keep-empty');
      const primary = state.manifest ? state.manifest.outputs[0] : null;

      outputs = [{
        id: 'main',
        path: outputPath,
        // Vide : le serveur déduit le format de l'extension.
        format: $('setup-format').value,
        keepEmpty: keepEmpty ? !!keepEmpty.checked : !!(primary && primary.keepEmpty)
      }];
    }

    return {
      version: 2,
      config: {
        id: $('setup-config').value,
        ref: setupRefValue()
      },
      outputs
    };
  }

  async function confirmSetup() {
    const button = $('btn-project-setup-confirm');
    const manifest = collectSetupForm();

    if (!manifest) {
      return showStatus('project-setup-status', 'Indiquez le chemin du fichier de configuration à générer.', 'danger');
    }

    const editing = setupMode === 'edit';
    const target = editing ? state.project : state.pending;
    if (!target) return;

    // Le formulaire est rechargé après l'enregistrement. Changer de schéma le
    // reconstruit entièrement : la saisie en cours n'y survivrait pas, et cela
    // doit être dit avant. Pour tout le reste, elle est réinjectée telle quelle.
    const configChanged = editing && (
      manifest.config.id !== state.manifest.config.id
      || manifest.config.ref !== (state.manifest.config.ref || '')
    );
    if (configChanged && !confirm(
      'Changer le schéma de référence, ou sa version, recharge le formulaire depuis ce schéma : '
      + 'votre saisie en cours non publiée sera perdue. Continuer ?'
    )) {
      return;
    }

    // Même collecte que le brouillon partagé : elle vaut aussi pour le mode
    // visuel et conserve les champs masqués par une condition.
    const draft = (editing && !configChanged && typeof collectCurrentValues === 'function')
      ? collectCurrentValues()
      : null;

    setBusy(button, true, editing ? 'Enregistrement…' : 'Initialisation…');
    showStatus(
      'project-setup-status',
      editing ? 'Mise à jour de .formatter.yml…' : 'Préparation de .formatter.yml…',
      'info'
    );

    try {
      const saved = await api(editing ? '/api/git/settings' : '/api/git/setup', {
        method: 'POST',
        body: {
          provider: state.providerId,
          project: target.id,
          sourceBranch: state.sourceBranch,
          manifest
        }
      });

      // Le manifeste a disparu du dépôt entre-temps : il n'y a rien à modifier,
      // c'est une initialisation.
      if (saved.needsSetup) {
        openSetupWizard(saved);
        return;
      }

      // On rouvre le projet : le serveur relit le manifeste qu'il vient d'écrire,
      // recharge le bon schéma et repeuple le formulaire avec les valeurs — y
      // compris quand elles viennent de changer de chemin.
      const opened = await api('/api/git/open', {
        method: 'POST',
        body: { provider: state.providerId, project: target.id, sourceBranch: state.sourceBranch }
      });

      toggleModal('project-setup-modal', false);
      await applyOpenedProject(opened, draft ? { values: draft } : {});

      if (editing) {
        setProjectStatus(
          saved.changed
            ? 'Paramètres enregistrés — ils partiront sur la forge à la prochaine publication.'
            : 'Paramètres inchangés.',
          saved.changed ? 'success' : 'info'
        );
      }
    } catch (error) {
      handleApiError(error, 'project-setup-status');
    } finally {
      setBusy(button, false);
    }
  }

  /* ================================================================ *
   * Chargement du projet dans le formulaire
   * ================================================================ */

  /**
   * @param {object} result Réponse de /api/git/open.
   * @param {{restoreView?: boolean, values?: object}} options `restoreView` rejoue
   *        la vue demandée par le lien reçu (mode, onglet, objet ouvert) une fois
   *        le formulaire peuplé. `values` impose les valeurs à réinjecter, pour
   *        qu'un enregistrement de paramètres ne remplace pas un brouillon en
   *        cours par le contenu du dépôt.
   */
  async function applyOpenedProject(result, options = {}) {
    state.project = result.project;
    state.sourceBranch = result.sourceBranch;
    state.workBranch = result.workBranch;
    state.manifest = result.manifest;
    state.availableConfigs = result.availableConfigs || [];
    // .formatter.yml préparé ou modifié côté serveur, pas encore publié.
    state.pendingCommit = !!result.pendingCommit;
    state.workBranchExisted = !!result.workBranchExisted;
    state.diverged = !!result.diverged;

    closeAllLayers();
    if (window.AppViews) AppViews.showEditor();
    renderProjectBar();
    rememberProject();

    if (result.manifestErrors && result.manifestErrors.length > 0) {
      setProjectStatus(`⚠ ${result.manifestErrors.join(' ')}`, 'warning');
    }

    // Charge le schéma imposé par le manifeste, puis les valeurs du projet.
    await loadConfig(false, {
      configId: result.manifest.config.id,
      branch: result.manifest.config.ref || ''
    });

    // Le format et le sort des valeurs vides ne viennent du manifeste que pour un
    // schéma muet : dès qu'il déclare ses sorties, c'est lui qui en décide, sortie
    // par sortie, et l'interface ne les propose plus.
    const primary = result.manifest.outputs[0] || null;
    const imposed = typeof schemaDeclaresOutputs === 'function' && schemaDeclaresOutputs();
    if (!imposed && primary) {
      if (primary.format) setFormat(primary.format);
      if (typeof setKeepEmpty === 'function') setKeepEmpty(primary.keepEmpty);
    }

    const values = options.values
      || result.values
      || (canSeedFromOutput()
        ? parseExistingOutput(result.outputContent, primary ? primary.format : 'yaml')
        : null);
    if (values && typeof applyProjectValues === 'function') {
      applyProjectValues(values);
    }

    updateLiveOutput();
    if (typeof refreshGraphIfActive === 'function') refreshGraphIfActive();

    if (window.AppRouter) {
      // L'adresse décrit désormais ce projet : /edit/<mode>/git/<forge>/<projet>/-/<branche>
      AppRouter.syncView();
      if (options.restoreView) AppRouter.applyView(AppRouter.initial);
    }

    if (typeof completeDeepLinkBoot === 'function') completeDeepLinkBoot(true);

    connectRealtime();

    const origin = options.values
      ? 'saisie en cours conservée'
      : (result.values
        ? `valeurs rechargées depuis ${result.valuesFrom}`
        : (values ? 'valeurs reprises du fichier existant' : 'nouveau fichier'));

    if (state.pendingCommit) {
      setProjectStatus(
        state.workBranchExisted
          ? `Projet ouvert — ${origin}. Paramètres modifiés et non publiés : ils partiront avec vos prochains `
            + `changements.`
          : `Projet ouvert — ${origin}. Configuration préparée localement : la branche ${state.workBranch} `
            + `sera créée sur la forge à votre première publication.`,
        'info'
      );
      return;
    }

    setProjectStatus(`Projet ouvert — ${origin}.`, 'success');
  }

  /**
   * Le fichier déjà présent dans le dépôt peut-il repeupler le formulaire ?
   *
   * Seulement s'il porte les valeurs telles qu'elles ont été saisies. Dès qu'une
   * sortie applique un gabarit, le fichier généré est une autre structure : la
   * relire donnerait des champs qui ne correspondent à rien.
   */
  function canSeedFromOutput() {
    if (typeof buildOutputs !== 'function') return true;
    return !buildOutputs().some(output => output.hasTemplate);
  }

  // Sans fichier d'état, on repart du fichier généré présent dans le dépôt.
  function parseExistingOutput(content, format) {
    if (!content) return null;
    try {
      if (format === 'hcl') {
        return typeof parseTfvars === 'function' ? parseTfvars(content) : null;
      }
      return jsyaml.load(content);
    } catch (e) {
      console.warn('[Projects] Fichier existant non exploitable :', e.message);
      return null;
    }
  }

  // L'alerte de coupure doit disparaître dès le retour du flux : elle est
  // effacée par son propre suivi, pour ne pas emporter au passage un message
  // utile (publication d'un collègue, brouillon restauré) affiché entre-temps.
  let realtimeNoticeShown = false;

  function onRealtimeStatus(status) {
    if (status === 'reconnecting') {
      realtimeNoticeShown = true;
      setProjectStatus('Connexion temps réel interrompue, reconnexion…', 'warning');
      return;
    }

    if (status === 'disconnected') {
      realtimeNoticeShown = true;
      setProjectStatus('Connexion temps réel perdue — rechargez la page pour reprendre la collaboration.', 'danger');
      return;
    }

    if (status === 'reconnected' && realtimeNoticeShown) {
      realtimeNoticeShown = false;
      setProjectStatus('Connexion temps réel rétablie.', 'success');
      setTimeout(() => {
        const element = $('project-bar-status');
        // Effacé seulement si personne n'a écrit autre chose depuis.
        if (element && element.textContent === 'Connexion temps réel rétablie.') {
          hideStatus('project-bar-status');
        }
      }, 4000);
    }
  }

  function connectRealtime() {
    if (!window.FormatterRealtime) return;
    realtimeNoticeShown = false;
    FormatterRealtime.connect({
      provider: state.providerId,
      project: state.project.id,
      workBranch: state.workBranch,

      // Brouillon partagé : le document complet circule pour que les
      // changements de structure (élément ajouté, supprimé, renommé) arrivent
      // aux autres participants, dans les deux modes de saisie.
      // Le brouillon reste par onglet (`documentScope`) : il ne porte donc que
      // les valeurs de l'onglet affiché, pas le relevé de tous les documents.
      collectDocument: () => (typeof collectCurrentValues === 'function' ? collectCurrentValues() : null),
      documentScope: () => (typeof currentDocumentScope === 'function' ? currentDocumentScope() : 'main'),
      applyDocument: values => {
        if (typeof applyRemoteValues === 'function') applyRemoteValues(values);
      },
      onDocument: data => {
        if (data.restored) {
          setProjectStatus('Brouillon partagé restauré — ces modifications ne sont pas encore publiées.', 'info');
          return;
        }
        setProjectStatus(`${escapeHtml(data.name || data.username)} a modifié la structure.`, 'info', true);
      },

      onPushed: data => {
        setProjectStatus(
          `${escapeHtml(data.name)} vient de publier ${data.commit ? `(${escapeHtml(data.commit)})` : ''}.`,
          'info',
          true
        );
      },

      // Quelqu'un a resynchronisé le projet : ce formulaire est assis sur une base
      // qui n'existe plus côté serveur. Il est rechargé sur place, à la place du
      // rafraîchissement de page qu'il fallait faire pour voir le résultat.
      onResynced: data => reloadAfterResync(data),

      // Quelqu'un a rechargé le schéma depuis son dépôt : la structure du
      // formulaire a pu changer pour tout le monde, et jusqu'ici seul son auteur
      // la voyait.
      onSchemaReloaded: data => reloadAfterSchemaReload(data),

      // Quelqu'un a supprimé la copie de travail du serveur : il n'y a plus rien
      // derrière ce formulaire. Continuer à saisir n'aurait aucun effet, et
      // publier repartirait d'un clone tout neuf : le projet se ferme.
      onReset: data => {
        const author = data.name || data.username;
        // Un aperçu de publication ou une fenêtre de paramètres restée ouverte
        // porterait sur une copie qui n'existe plus.
        closeAllLayers();
        leaveProject();
        if (typeof displayWarnings === 'function') {
          displayWarnings([
            author
              ? `${author} a supprimé la copie locale de ce projet : il a été fermé et vos `
                + `modifications non publiées sont perdues. Rouvrez-le pour repartir de la forge.`
              : `La copie locale de ce projet a été supprimée : il a été fermé et vos modifications `
                + `non publiées sont perdues. Rouvrez-le pour repartir de la forge.`
          ]);
        }
      },

      onStatus: onRealtimeStatus
    });
  }

  /* ================================================================ *
   * Ouverture directe (lien reçu, projet récent)
   * ================================================================ */

  // Le lien ne peut plus être honoré : l'application retombe sur l'accueil,
  // avec la raison affichée dans la bannière d'avertissements.
  function abandonDeepLink(message) {
    pendingDeepLink = null;

    const boot = typeof completeDeepLinkBoot === 'function'
      ? Promise.resolve(completeDeepLinkBoot(false))
      : Promise.resolve(false);

    // La raison est annoncée après le retour à l'accueil, qui efface les
    // messages de la visite précédente.
    boot.then(() => {
      if (message && typeof displayWarnings === 'function') displayWarnings([message]);
    });
  }

  /**
   * Ouvre un projet dont la branche est déjà connue : lien reçu ou projet
   * repris depuis l'accueil. Le choix de la branche est court-circuité.
   *
   * @param {{providerId: string, projectPath: string, branch?: string}} link
   * @param {{restoreView?: boolean, onError?: function}} options
   */
  async function openProjectAt(link, options = {}) {
    const result = await api('/api/git/open', {
      method: 'POST',
      body: {
        provider: link.providerId,
        project: link.projectPath,
        sourceBranch: link.branch || undefined
      }
    });

    if (result.needsSetup) {
      // Le projet n'est pas initialisé : l'assistant reprend la main.
      if (options.restoreView && typeof completeDeepLinkBoot === 'function') completeDeepLinkBoot(false);
      openSetupWizard(result);
      return;
    }

    await applyOpenedProject(result, { restoreView: !!options.restoreView });
  }

  async function openDeepLink() {
    const link = pendingDeepLink;
    if (!link) return;
    pendingDeepLink = null;

    try {
      await openProjectAt(link, { restoreView: true });
    } catch (error) {
      if (error.code === 'AUTH_REQUIRED') {
        // La session a expiré entre-temps : on garde le lien sous le coude.
        pendingDeepLink = link;
        state.user = null;
        renderUserChip();
        openLoginModal();
        showStatus('git-login-status', 'Connectez-vous pour ouvrir ce projet.', 'info');
        return;
      }
      abandonDeepLink(`Ouverture du projet impossible — ${error.message}`);
    }
  }

  /* ================================================================ *
   * Barre de projet, publication
   * ================================================================ */

  /**
   * Le projet ouvert n'a plus sa propre barre : son nom, sa branche de travail
   * et son fichier généré sont écrits par l'en-tête unique, qui vient les
   * chercher ici (`FormatterProjects.identity`). `project-open` sur le corps du
   * document suffit à faire apparaître ce qui ne concerne qu'un projet — le
   * bouton « Publier… », le bloc « Projet Git » du menu — et à faire disparaître
   * les sélecteurs de schéma, imposé par `.formatter.yml`.
   */
  function renderProjectBar() {
    document.body.classList.toggle('project-open', !!state.project);
    if (typeof updateAppHeader === 'function') updateAppHeader();
  }

  // Ce que l'en-tête affiche d'un projet ouvert. `null` : il n'y en a pas.
  function projectIdentity() {
    if (!state.project || !state.manifest) return null;

    let pending = '';
    if (state.pendingCommit && !state.workBranchExisted) {
      pending = ' <span title="La branche de travail n’existe pas encore sur la forge">(à créer)</span>';
    } else if (state.diverged) {
      pending = ' <span title="Branche reconstruite sur cette branche source : publier remplacera la version publiée">(à remplacer)</span>';
    } else if (state.pendingCommit) {
      pending = ' <span title="Paramètres modifiés côté serveur, pas encore publiés sur la forge">(paramètres à publier)</span>';
    }

    return {
      name: state.project.label || state.project.name,
      url: state.project.webUrl || '',
      meta:
        `<code>${escapeHtml(state.sourceBranch)}</code> → <code>${escapeHtml(state.workBranch)}</code>${pending}`
        + `<span class="hdr-dot">•</span>${renderOutputsLabel()}`
    };
  }

  /**
   * Les fichiers du projet, en une ligne.
   *
   * Le relevé de `.formatter.yml` est vide tant qu'un schéma dont les chemins
   * dépendent des valeurs n'a rien publié : la ligne le dit plutôt que de laisser
   * un blanc.
   */
  function renderOutputsLabel() {
    const paths = state.manifest.outputs.map(output => output.path).filter(Boolean);

    if (paths.length === 0) {
      return '<span title="Les fichiers sont déclarés par le schéma et seront écrits à la première publication">'
        + 'fichiers du schéma</span>';
    }

    const extra = paths.length > 1 ? ` +${paths.length - 1}` : '';
    return `<span title="${escapeHtml(paths.join('\n'))}">${escapeHtml(paths[0])}${extra}</span>`;
  }

  // Bande de message commune à toute l'application, sous l'en-tête.
  function setProjectStatus(message, type, isHtml = false) {
    const element = $('project-bar-status');
    if (!element) return;
    element.style.display = 'block';
    element.className = `notice notice-${type || 'info'}`;
    if (isHtml) {
      element.innerHTML = message;
    } else {
      element.textContent = message;
    }
  }

  /**
   * Ce qu'un aperçu ou une publication envoie au serveur.
   *
   * Les fichiers viennent de `buildOutputs()`, la même résolution que l'aperçu :
   * ce qui est publié est exactement ce qui est affiché. Une sortie que sa
   * condition écarte, ou dont le chemin n'est pas exploitable, n'y figure pas —
   * `brokenOutputs()` s'en charge auprès de l'utilisateur.
   */
  function currentPayload() {
    const outputs = typeof buildOutputs === 'function' ? buildOutputs() : [];

    return {
      provider: state.providerId,
      project: state.project.id,
      sourceBranch: state.sourceBranch,
      files: outputs
        .filter(output => output.included && output.path && !output.pathError)
        .map(output => ({
          id: output.key,
          path: output.path,
          format: output.format,
          keepEmpty: output.keepEmpty,
          content: output.text
        })),
      // `projectValues` et non `extractFormData` : en mode graphique, le DOM du
      // formulaire est en retard sur le graphe, et publier son contenu écrirait
      // dans le dépôt un état que personne n'a sous les yeux. Un schéma
      // multi-documents y met les valeurs de tous ses onglets.
      values: typeof projectValues === 'function' ? projectValues() : null
    };
  }

  // Sorties qui devraient être écrites mais ne peuvent pas l'être : chemin vide
  // (schéma muet dont le projet n'indique aucun fichier) ou inexploitable
  // (interpolation qui n'a rien donné). Rien n'est publié tant qu'il en reste.
  function brokenOutputs() {
    const outputs = typeof buildOutputs === 'function' ? buildOutputs() : [];
    return outputs.filter(output => output.included && (!output.path || output.pathError));
  }

  /* ================================================================ *
   * Resynchronisation depuis une autre branche
   * ================================================================ */

  /**
   * Rebase la branche de travail sur une autre branche de la forge : contenu et
   * valeurs relus depuis celle-ci, `.formatter.yml` conservé avec sa nouvelle
   * base. Rien n'est envoyé : le remplacement de la branche publiée est demandé
   * à la publication suivante.
   */
  async function openResyncModal() {
    if (!state.project) return;

    $('project-resync-intro').innerHTML =
      `La branche de travail <code>${escapeHtml(state.workBranch)}</code> est actuellement basée sur `
      + `<code>${escapeHtml(state.sourceBranch)}</code>. Choisissez la branche sur laquelle la reconstruire : `
      + `le formulaire sera rechargé avec le contenu de celle-ci.`;

    hideStatus('project-resync-status');
    const warning = $('project-resync-warning');
    warning.style.display = 'none';
    toggleModal('project-resync-modal', true);

    try {
      await fillRemoteBranches($('project-resync-branch'), state.project.id, state.sourceBranch);

      // Une branche de travail déjà publiée ne pourra pas être avancée : elle
      // sera remplacée. L'utilisateur doit le savoir avant de resynchroniser.
      if (state.workBranchExisted) {
        warning.innerHTML =
          `<code>${escapeHtml(state.workBranch)}</code> existe sur la forge : après resynchronisation, publier `
          + `<strong>remplacera</strong> cette branche (l'historique actuel de la branche de travail sera perdu). `
          + `Une confirmation vous sera demandée au moment de publier.`;
        warning.style.display = 'block';
      }
    } catch (error) {
      handleApiError(error, 'project-resync-status');
    }
  }

  /**
   * Un autre participant vient de resynchroniser le projet.
   *
   * Le contenu derrière ce formulaire a changé et le brouillon partagé du salon a
   * été abandonné avec l'ancienne base : le projet est rouvert depuis le serveur,
   * ce qui recharge schéma, valeurs et barre de projet dans les deux modes de
   * saisie. La saisie en cours n'est pas conservée — elle décrivait la branche que
   * la resynchronisation a remplacée, et la garder produirait un fichier que
   * personne n'a demandé.
   */
  async function reloadAfterResync(data) {
    if (!state.project) return;

    const author = data.name || data.username;
    const from = data.sourceBranch
      ? ` depuis <code>${escapeHtml(data.sourceBranch)}</code>`
      : '';
    const who = author ? escapeHtml(author) : 'Un participant';

    // Un aperçu de publication ou une fenêtre de paramètres restée ouverte porte
    // encore sur l'ancienne base.
    closeAllLayers();

    try {
      await openProjectAt({
        providerId: state.providerId,
        projectPath: state.project.id,
        branch: data.sourceBranch || undefined
      });
    } catch (error) {
      setProjectStatus(
        `${who} a resynchronisé le projet${from} — rechargement impossible `
        + `(${escapeHtml(error.message)}). Rechargez la page pour reprendre.`,
        'danger',
        true
      );
      return;
    }

    setProjectStatus(
      `${who} a resynchronisé le projet${from} : le formulaire a été rechargé depuis cette branche, `
      + `les modifications non publiées ont été abandonnées.`,
      'warning',
      true
    );
  }

  /**
   * Un autre participant vient de recharger le schéma depuis son dépôt.
   *
   * Le clone du dépôt de schémas est commun au serveur : le rafraîchissement a
   * déjà eu lieu, il n'y a rien à re-télécharger ici — seulement à reconstruire
   * le formulaire sur la structure que le serveur porte désormais. Le projet
   * n'est pas rouvert : sa copie de travail n'a pas bougé, seul le schéma
   * qu'elle utilise a changé.
   *
   * La saisie en cours n'est pas conservée, exactement comme chez l'auteur du
   * rechargement : le bouton **Recharger** réinitialise le formulaire, et le
   * salon a jeté son brouillon avec l'ancienne structure.
   */
  async function reloadAfterSchemaReload(data) {
    if (!state.project || !state.manifest) return;

    const author = data.name || data.username;
    const who = author ? escapeHtml(author) : 'Un participant';

    // Un aperçu de publication ou une fenêtre de paramètres restée ouverte
    // décrit encore l'ancienne structure.
    closeAllLayers();

    const reloaded = await loadConfig(false, {
      configId: state.manifest.config.id,
      branch: state.manifest.config.ref || ''
    });

    // Le schéma est illisible ici : l'écran d'erreur de loadConfig dit déjà quoi,
    // il ne reste qu'à dire d'où cela vient.
    if (!reloaded) {
      setProjectStatus(
        `${who} a rechargé le schéma, mais celui-ci n'a pas pu être relu ici. `
        + `Rechargez la page pour reprendre.`,
        'danger',
        true
      );
      return;
    }

    setProjectStatus(
      `${who} a rechargé le schéma : le formulaire a été reconstruit sur la nouvelle structure, `
      + `les modifications non publiées ont été abandonnées.`,
      'warning',
      true
    );
  }

  async function confirmResync() {
    const button = $('btn-project-resync-confirm');
    const sourceBranch = $('project-resync-branch').value;
    if (!state.project || !sourceBranch) return;

    setBusy(button, true, 'Resynchronisation…');
    showStatus('project-resync-status', `Reconstruction depuis ${sourceBranch}…`, 'info');

    try {
      const result = await api('/api/git/resync', {
        method: 'POST',
        body: {
          provider: state.providerId,
          project: state.project.id,
          sourceBranch,
          // Le serveur avertit les autres participants : cet onglet se retire de
          // l'annonce, il a déjà le nouvel état dans cette réponse.
          clientId: window.FormatterRealtime ? FormatterRealtime.clientId() : null
        }
      });

      toggleModal('project-resync-modal', false);

      if (result.needsSetup) {
        openSetupWizard(result);
        return;
      }

      await applyOpenedProject(result);
      const others = result.notified > 0
        ? ` ${result.notified} autre(s) participant(s) ont été prévenus : leur formulaire a été rechargé.`
        : '';
      setProjectStatus(
        `Projet resynchronisé depuis ${sourceBranch}.`
        + (result.diverged ? ` Publier remplacera la branche ${result.workBranch} sur la forge.` : '')
        + others,
        result.diverged ? 'warning' : 'success'
      );
    } catch (error) {
      handleApiError(error, 'project-resync-status');
    } finally {
      setBusy(button, false);
    }
  }

  /* ================================================================ *
   * Suppression de la copie de travail du serveur
   * ================================================================ */

  /**
   * Efface le clone que le serveur conserve entre les requêtes. C'est la sortie
   * de secours d'une copie dont plus personne ne veut : `.formatter.yml` préparé
   * de travers, resynchronisation regrettée, saisie à ramener à ce que dit la
   * branche. La forge n'est pas touchée et le projet est recloné à la prochaine
   * ouverture.
   */
  function openDeleteModal() {
    if (!state.project) return;

    $('project-delete-intro').innerHTML =
      `La copie de travail de <strong>${escapeHtml(state.project.label || state.project.name)}</strong> `
      + `(<code>${escapeHtml(state.sourceBranch)}</code> → <code>${escapeHtml(state.workBranch)}</code>) `
      + `sera effacée du serveur.`;

    // La copie est partagée : ce qui n'a pas été publié n'existe que là, et
    // disparaît pour tout le monde. L'énumération dépend donc de son état exact.
    const losses = ['Votre saisie en cours et le brouillon partagé du salon.'];

    if (state.pendingCommit && !state.workBranchExisted) {
      losses.push(
        `Le <code>.formatter.yml</code> préparé ici et jamais publié : l'assistant d'initialisation `
        + `se relancera à la prochaine ouverture.`);
    } else if (state.pendingCommit) {
      losses.push(
        `Les paramètres enregistrés mais pas encore publiés : le projet repartira du `
        + `<code>.formatter.yml</code> présent sur <code>${escapeHtml(state.workBranch)}</code>.`);
    }

    if (state.diverged) {
      losses.push(
        `La resynchronisation en attente : <code>${escapeHtml(state.workBranch)}</code> restera telle `
        + `qu'elle est publiée sur la forge, et ne sera plus remplacée.`);
    }

    losses.push('Le projet sera fermé, ici comme chez les autres participants.');

    $('project-delete-consequences').innerHTML =
      '<strong>Ce qui disparaît :</strong><ul class="projects-consequences">'
      + losses.map(item => `<li>${item}</li>`).join('')
      + '</ul>';

    hideStatus('project-delete-status');
    toggleModal('project-delete-modal', true);
  }

  async function confirmWorkspaceDelete() {
    const button = $('btn-project-delete-confirm');
    if (!state.project) return;

    // Relevé avant la fermeture du projet, qui vide l'état.
    const label = state.project.label || state.project.name;

    setBusy(button, true, 'Suppression…');
    showStatus('project-delete-status', 'Suppression de la copie locale…', 'info');

    try {
      const result = await api('/api/git/workspace/delete', {
        method: 'POST',
        body: {
          provider: state.providerId,
          project: state.project.id,
          // Le serveur annonce la suppression aux participants : inutile de nous
          // renvoyer ce que nous venons de demander.
          clientId: window.FormatterRealtime ? FormatterRealtime.clientId() : null
        }
      });

      toggleModal('project-delete-modal', false);
      leaveProject();

      const others = result.notified > 0
        ? ` ${result.notified} autre(s) participant(s) ont été prévenus.`
        : '';
      if (typeof displayWarnings === 'function') {
        displayWarnings([
          `Copie locale de ${label} supprimée du serveur. La rouvrir la reclonera depuis la forge.${others}`
        ]);
      }
    } catch (error) {
      handleApiError(error, 'project-delete-status');
    } finally {
      setBusy(button, false);
    }
  }

  async function openPushModal() {
    if (!state.project) return;

    $('project-push-message').value = state.manifest.git.commitMessage || '';
    FormatterDiff.loading($('project-push-diff'), 'Calcul des modifications…');
    $('project-push-summary').textContent = '';
    hideStatus('project-push-status');
    const confirmButton = $('btn-project-push-confirm');
    confirmButton.textContent = 'Publier';
    // L'état d'un aperçu précédent ne doit pas décider de celui-ci.
    confirmButton.disabled = false;
    state.pushForce = false;
    toggleModal('project-push-modal', true);

    // Un fichier dont on ne sait pas où il va ne part pas, et l'aperçu n'a pas
    // à être calculé pour l'apprendre.
    const broken = brokenOutputs();
    if (broken.length > 0) {
      FormatterDiff.clear($('project-push-diff'));
      confirmButton.disabled = true;
      const details = broken
        .map(output => `<li><strong>${escapeHtml(output.name)}</strong> — `
          + `${escapeHtml(output.pathError || 'aucun fichier de destination indiqué')}</li>`)
        .join('');
      showStatus(
        'project-push-status',
        `<strong>Publication impossible</strong> : le fichier de destination n'est pas déterminé.`
        + `<ul class="projects-consequences">${details}</ul>`
        + `Complétez les champs dont dépend le chemin, ou corrigez le schéma.`,
        'danger',
        true
      );
      return;
    }

    try {
      const result = await api('/api/git/diff', { method: 'POST', body: currentPayload() });

      // Après une resynchronisation, publier remplace la branche publiée : le
      // bouton le dit, et l'autorisation part explicitement avec la requête.
      state.pushForce = !!result.diverged;
      if (result.diverged) confirmButton.textContent = 'Publier et remplacer la branche';

      if (!result.hasChanges) {
        FormatterDiff.clear($('project-push-diff'));
        $('project-push-summary').innerHTML = '<strong>Aucune modification</strong> : le dépôt est déjà à jour.';
        $('btn-project-push-confirm').disabled = true;
        return;
      }

      $('btn-project-push-confirm').disabled = false;
      const newFiles = result.newFiles.length > 0
        ? `<br>Nouveaux fichiers : ${result.newFiles.map(file => `<code>${escapeHtml(file)}</code>`).join(', ')}`
        : '';
      // Ce que cette publication écrit, et ce qu'elle retire : un fichier peut
      // quitter le projet parce que sa condition s'est refermée ou que son
      // chemin a suivi une valeur.
      const written = (result.outputs || []).length > 0
        ? `<br>Fichiers écrits : ${result.outputs.map(output => `<code>${escapeHtml(output.path)}</code>`).join(', ')}`
        : '';
      const removed = (result.removals || []).length > 0
        ? `<br>Retirés du dépôt : ${result.removals.map(path => `<code>${escapeHtml(path)}</code>`).join(', ')}`
        : '';
      // Le manifeste préparé à l'initialisation, ou réécrit par la fenêtre des
      // paramètres, est déjà commité localement : il n'apparaît donc pas dans le
      // diff, mais partira avec cette publication.
      const pending = result.pendingCommit
        ? (state.workBranchExisted
          ? `<br>Cette publication emporte aussi la mise à jour de <code>.formatter.yml</code>.`
          : `<br>Cette publication crée la branche <code>${escapeHtml(state.workBranch)}</code>`
            + ` sur la forge et y inclut <code>.formatter.yml</code>.`)
        : '';
      const diverged = result.diverged
        ? `<br><strong>Attention :</strong> la branche <code>${escapeHtml(state.workBranch)}</code> a été`
          + ` resynchronisée depuis <code>${escapeHtml(state.sourceBranch)}</code>. Publier <strong>remplacera</strong>`
          + ` la version présente sur la forge, dont l'historique actuel sera perdu.`
        : '';
      $('project-push-summary').innerHTML =
        `Destination : <code>${escapeHtml(state.workBranch)}</code>${written}${removed}${newFiles}${pending}${diverged}`;
      FormatterDiff.render($('project-push-diff'), {
        patch: result.patch,
        stat: result.stat,
        patchIncomplete: result.patchIncomplete,
        emptyText: result.pendingCommit || result.diverged
          ? 'Le formulaire ne change rien : cette publication ne porte que ce qui est décrit ci-dessus.'
          : '(aucun contenu à afficher)'
      });
    } catch (error) {
      FormatterDiff.clear($('project-push-diff'));
      handleApiError(error, 'project-push-status');
    }
  }

  async function confirmPush() {
    const button = $('btn-project-push-confirm');
    setBusy(button, true, 'Publication…');
    showStatus('project-push-status', 'Commit et push en cours…', 'info');

    try {
      const result = await api('/api/git/push', {
        method: 'POST',
        body: {
          ...currentPayload(),
          message: $('project-push-message').value.trim(),
          // Autorisation de remplacer la branche de travail, accordée par le
          // seul fait d'avoir confirmé l'aperçu qui l'annonçait.
          force: state.pushForce === true
        }
      });

      if (!result.pushed) {
        showStatus('project-push-status', 'Aucune modification à publier.', 'warning');
        return;
      }

      // La branche est désormais publiée et alignée : la barre de projet ne doit
      // plus l'annoncer comme « à créer », « à remplacer » ni porteuse de
      // paramètres en attente.
      if (state.pendingCommit || state.diverged) {
        state.pendingCommit = false;
        state.diverged = false;
        state.workBranchExisted = true;
        renderProjectBar();
      }

      const link = result.mergeRequestUrl
        ? ` <a href="${result.mergeRequestUrl}" target="_blank" rel="noopener" class="projects-link">Créer la merge request ↗</a>`
        : '';
      const created = result.workBranchCreated
        ? ' Branche créée sur la forge.'
        : (result.workBranchReplaced ? ' Branche remplacée sur la forge.' : '');
      showStatus(
        'project-push-status',
        `Publié sur <code>${escapeHtml(result.workBranch)}</code> (${escapeHtml(result.commit || '')}).${created}${link}`,
        'success',
        true
      );
      setProjectStatus(`Publié sur ${result.workBranch} (${result.commit}).`, 'success');
      if (typeof clearConfigDirty === 'function') clearConfigDirty();
    } catch (error) {
      handleApiError(error, 'project-push-status');
    } finally {
      setBusy(button, false);
    }
  }

  function closeProject() {
    if (window.FormatterRealtime) FormatterRealtime.disconnect();
    state.project = null;
    state.manifest = null;
    state.sourceBranch = null;
    state.workBranch = null;
    state.pendingCommit = false;
    state.workBranchExisted = false;
    state.diverged = false;
    state.pushForce = false;
    document.body.classList.remove('project-open');

    const status = $('project-bar-status');
    if (status) status.style.display = 'none';
    if (typeof updateAppHeader === 'function') updateAppHeader();
  }

  // Quitter le projet ramène là d'où l'on vient : l'accueil.
  function leaveProject() {
    closeProject();
    if (window.AppViews) AppViews.showHome();
  }

  /* ================================================================ *
   * Projets récents
   *
   * Seuls des identifiants publics sont mémorisés — forge, chemin du projet,
   * branche, libellé : exactement ce que porte déjà un lien partagé. Ni jeton,
   * ni mot de passe, ni URL de dépôt ne sont écrits.
   * ================================================================ */

  const RECENTS_KEY = 'formatter.recentProjects';
  const RECENTS_MAX = 8;

  function readRecents() {
    try {
      const parsed = JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]');
      return Array.isArray(parsed)
        ? parsed.filter(entry => entry && entry.providerId && entry.projectPath)
        : [];
    } catch (e) {
      return [];
    }
  }

  function writeRecents(list) {
    try {
      localStorage.setItem(RECENTS_KEY, JSON.stringify(list.slice(0, RECENTS_MAX)));
    } catch (e) {
      // Stockage refusé (navigation privée, quota dépassé) : la reprise est
      // perdue, l'accueil reste utilisable.
    }
  }

  function rememberProject() {
    if (!state.project || !state.project.path) return;

    // `label` porte le nom qualifié de la forge (« Groupe / Sous-groupe /
    // Projet ») : la carte n'en veut que le nom nu, la hiérarchie étant déjà
    // rendue par le chemin juste en dessous.
    const entry = {
      providerId: state.providerId,
      projectPath: state.project.path,
      name: state.project.name || state.project.label,
      branch: state.sourceBranch || ''
    };

    const others = readRecents().filter(item =>
      !(item.providerId === entry.providerId && item.projectPath === entry.projectPath));
    writeRecents([entry, ...others]);
  }

  function forgetRecent(entry) {
    writeRecents(readRecents().filter(item =>
      !(item.providerId === entry.providerId && item.projectPath === entry.projectPath)));
    renderRecents();
  }

  // Le nom nu du projet, sans sa hiérarchie. Les entrées écrites avant
  // n'ont qu'un `label` qualifié par la forge (« Groupe / Sous-groupe /
  // Projet ») : seul son dernier morceau est le nom.
  function recentName(entry) {
    if (entry.name) return entry.name;

    const fromLabel = String(entry.label || '').split('/').pop().trim();
    if (fromLabel) return fromLabel;

    return entry.projectPath.split('/').filter(Boolean).pop() || entry.projectPath;
  }

  // Le chemin est affiché en entier : c'est lui qui distingue deux projets
  // homonymes, l'abréger revient à perdre l'information qu'on vient chercher.
  // Il passe donc à la ligne plutôt que d'être tronqué — de préférence sur un
  // séparateur (`<wbr>`), pour que chaque ligne reste une suite de groupes
  // lisible. Le dernier segment est le projet lui-même : il est mis en avant,
  // le reste de la hiérarchie s'efface derrière.
  function renderPath(projectPath) {
    const segments = String(projectPath || '').split('/').filter(Boolean);
    if (segments.length === 0) return '';

    return segments
      .map((segment, index) => {
        const isLast = index === segments.length - 1;
        return `<span class="home-recent-crumb${isLast ? ' is-project' : ''}">${escapeHtml(segment)}</span>`;
      })
      .join('<span class="home-recent-sep" aria-hidden="true">/</span><wbr>');
  }

  function renderRecents() {
    const section = $('home-recents-section');
    const container = $('home-recents');
    if (!section || !container) return;

    const recents = readRecents().filter(entry => entry.providerId === state.providerId);
    section.style.display = recents.length > 0 ? '' : 'none';
    container.innerHTML = '';

    recents.forEach(entry => {
      const name = recentName(entry);

      const card = document.createElement('div');
      card.className = 'home-recent';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.title = entry.branch
        ? `Rouvrir ${entry.projectPath} depuis ${entry.branch}`
        : `Rouvrir ${entry.projectPath}`;
      card.innerHTML = `
        <span class="home-recent-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
          </svg>
        </span>
        <span class="home-recent-text">
          <span class="home-recent-name">${escapeHtml(name)}</span>
          <span class="home-recent-meta">
            <span class="home-recent-path">${renderPath(entry.projectPath)}</span>
            ${entry.branch ? `<span class="home-recent-branch">${escapeHtml(entry.branch)}</span>` : ''}
          </span>
        </span>
      `;

      const open = () => reopenRecent(entry, card);
      card.addEventListener('click', open);
      card.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      });

      const forget = document.createElement('button');
      forget.type = 'button';
      forget.className = 'home-recent-forget';
      forget.title = 'Retirer de la liste';
      forget.setAttribute('aria-label', `Retirer ${entry.projectPath} de la liste`);
      forget.textContent = '✕';
      forget.addEventListener('click', event => {
        event.stopPropagation();
        forgetRecent(entry);
      });

      card.appendChild(forget);
      container.appendChild(card);
    });
  }

  async function reopenRecent(entry, card) {
    hideStatus('home-status');
    card.classList.add('is-busy');

    try {
      await openProjectAt(entry);
    } catch (error) {
      // Le projet a pu être renommé, supprimé, ou la branche disparaître : on
      // le dit sur place plutôt que de laisser la carte muette.
      handleApiError(error, 'home-status');
    } finally {
      card.classList.remove('is-busy');
    }
  }

  /* ================================================================ *
   * Bloc « Projets Git » de l'accueil
   * ================================================================ */

  // Rendu uniquement quand l'accueil est à l'écran : l'initialisation et
  // l'affichage de l'accueil sont deux évènements indépendants, chacun
  // rappelle cette fonction.
  function renderHomeGit() {
    const view = $('home-view');
    if (!ready || !view || view.style.display === 'none') return;

    const hasProviders = state.providers.length > 0;
    const signedIn = hasProviders && !!state.user;

    $('home-git-unavailable').style.display = hasProviders ? 'none' : 'block';
    $('home-git-guest').style.display = hasProviders && !state.user ? 'block' : 'none';
    $('home-git-signed').style.display = signedIn ? 'block' : 'none';

    // Le choix de la forge n'a de sens qu'à partir de deux forges déclarées.
    $('projects-provider').style.display = state.providers.length > 1 ? '' : 'none';

    renderUserChip();
    if (!hasProviders) return;

    const provider = currentProvider();
    if (provider) {
      $('home-git-guest-text').textContent =
        `Connectez-vous à ${provider.name} (${provider.baseUrl}) pour retrouver vos projets.`;
    }

    if (!signedIn) return;

    renderRecents();
    ensureTree();
  }

  // L'arborescence coûte plusieurs appels à la forge : elle n'est rechargée que
  // si elle est vide ou si la forge a changé.
  function ensureTree() {
    const tree = $('projects-tree');
    if (!tree) return;
    if (state.treeProviderId === state.providerId && tree.children.length > 0) return;

    state.treeProviderId = state.providerId;
    const search = $('projects-search');
    if (search) search.value = '';
    loadTree();
  }

  function escapeHtml(value) {
    const div = document.createElement('div');
    div.textContent = value === null || value === undefined ? '' : String(value);
    return div.innerHTML;
  }

  /* ================================================================ *
   * Initialisation
   * ================================================================ */

  async function init() {
    bindEvents();
    try {
      await initProjectsLayer();
    } finally {
      ready = true;
      renderHomeGit();
    }
  }

  async function initProjectsLayer() {
    const route = window.AppRouter ? AppRouter.initial : { name: 'home' };
    const deepLink = (route.name === 'edit' && route.source === 'git')
      ? { providerId: route.providerId, projectPath: route.projectPath, branch: route.branch }
      : null;

    let config;
    try {
      config = await api('/api/git/providers');
    } catch (e) {
      // Couche projet indisponible : l'accueil le dit et propose les départs
      // sans projet déclaré.
      if (deepLink) abandonDeepLink('La couche projets Git est indisponible sur ce serveur.');
      return;
    }

    state.providers = config.providers || [];
    state.manifestPath = config.manifestPath || state.manifestPath;
    state.defaultWorkBranch = config.workBranch || state.defaultWorkBranch;

    if (state.providers.length === 0) {
      // Aucune forge déclarée par l'administrateur.
      if (deepLink) abandonDeepLink('Aucune forge Git n’est déclarée sur ce serveur.');
      return;
    }

    const providerSelect = $('projects-provider');
    providerSelect.innerHTML = '';
    state.providers.forEach(provider => {
      const option = document.createElement('option');
      option.value = provider.id;
      option.textContent = provider.name;
      providerSelect.appendChild(option);
    });
    state.providerId = state.providers[0].id;

    // Un lien de projet désigne sa forge : elle doit être active avant la
    // vérification de session, qui est liée à une forge donnée.
    if (deepLink) {
      if (state.providers.some(provider => provider.id === deepLink.providerId)) {
        state.providerId = deepLink.providerId;
        providerSelect.value = deepLink.providerId;
        pendingDeepLink = deepLink;
      } else {
        abandonDeepLink(`La forge « ${deepLink.providerId} » n’est pas déclarée sur ce serveur.`);
      }
    }

    providerSelect.addEventListener('change', () => {
      state.providerId = providerSelect.value;
      state.treeProviderId = null;
      // Une session est liée à une forge : en changer impose de se reconnecter,
      // et referme le projet en cours.
      state.user = null;
      leaveProject();
    });

    if (config.ephemeralSessionKey) {
      $('home-git-notice').textContent =
        'SESSION_SECRET non défini : votre connexion sera perdue au prochain redémarrage du serveur.';
    }

    try {
      const session = await api('/api/auth/session');

      // Le retour d'une connexion déléguée à la forge est un chargement complet
      // de la page : la forge sur laquelle la session est ouverte prime sur la
      // première déclarée, sauf si un lien reçu en désigne une autre.
      if (session.authenticated && !pendingDeepLink
        && session.provider !== state.providerId
        && state.providers.some(provider => provider.id === session.provider)) {
        state.providerId = session.provider;
        providerSelect.value = session.provider;
      }

      if (session.authenticated && session.provider === state.providerId) {
        state.user = session.user;
        renderUserChip();
      }
    } catch (e) {
      // Anonyme : la connexion est proposée sur l'accueil.
    }

    if (pendingDeepLink) {
      if (state.user) {
        openDeepLink();
      } else {
        openLoginModal();
        showStatus('git-login-status', 'Connectez-vous pour ouvrir ce projet.', 'info');
      }
    }
  }

  function bindEvents() {
    $('projects-overlay').addEventListener('click', closeAllLayers);
    $('projects-search').addEventListener('input', onSearchInput);
    $('btn-git-logout').addEventListener('click', logout);
    $('btn-home-login').addEventListener('click', openLoginModal);

    $('btn-login-oauth').addEventListener('click', startOAuthLogin);
    LOGIN_MODES.forEach(mode => {
      $(`tab-login-${mode}`).addEventListener('click', () => switchLoginTab(mode));
    });
    $('btn-git-login').addEventListener('click', submitLogin);
    $('btn-close-git-login').addEventListener('click', () => {
      toggleModal('git-login-modal', false);
      if (pendingDeepLink) {
        abandonDeepLink('Lien partagé : projet non ouvert. Reconnectez-vous puis rechargez la page pour le retrouver.');
      }
    });
    ['login-token', 'login-password'].forEach(id => {
      $(id).addEventListener('keydown', event => { if (event.key === 'Enter') submitLogin(); });
    });

    $('btn-close-project-open').addEventListener('click', () => toggleModal('project-open-modal', false));
    $('btn-project-open-confirm').addEventListener('click', confirmProjectOpen);

    $('btn-close-project-setup').addEventListener('click', () => toggleModal('project-setup-modal', false));
    // Changer de schéma, ou de version de schéma, change les fichiers déclarés :
    // la fenêtre va les relire avant de demander quoi que ce soit.
    $('setup-config').addEventListener('change', () => {
      // Les versions appartiennent au dépôt du schéma : celle du schéma
      // précédent n'a aucune raison d'exister dans le nouveau.
      setupRef = '';
      refreshSetupSchema();
      loadSetupOutputs();
    });
    ['setup-ref', 'setup-ref-manual'].forEach(id => {
      $(id).addEventListener('change', event => {
        setupRef = event.target.value.trim();
        loadSetupOutputs();
      });
    });
    $('btn-project-setup-confirm').addEventListener('click', confirmSetup);

    $('btn-project-settings').addEventListener('click', openSettingsModal);

    $('btn-project-resync').addEventListener('click', openResyncModal);
    $('btn-close-project-resync').addEventListener('click', () => toggleModal('project-resync-modal', false));
    $('btn-project-resync-confirm').addEventListener('click', confirmResync);

    $('btn-project-delete').addEventListener('click', openDeleteModal);
    $('btn-close-project-delete').addEventListener('click', () => toggleModal('project-delete-modal', false));
    $('btn-project-delete-confirm').addEventListener('click', confirmWorkspaceDelete);

    // Un seul chemin vers la publication : « Publier… » ouvre l'aperçu des
    // modifications, qui porte la confirmation. L'ancien bouton « Modifications »
    // ouvrait exactement la même fenêtre — deux libellés pour un seul geste.
    $('btn-project-push').addEventListener('click', openPushModal);
    $('btn-close-project-push').addEventListener('click', () => toggleModal('project-push-modal', false));
    $('btn-project-push-confirm').addEventListener('click', confirmPush);

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && isAnyLayerOpen()) closeAllLayers();
    });

    // L'accueil peut être affiché avant la fin de l'initialisation, ou y revenir
    // plus tard : son bloc Git se rend à chaque affichage.
    window.addEventListener('app-home-shown', renderHomeGit);
  }

  window.FormatterProjects = {
    // app.js interroge cet état avant de rejouer l'historique : un projet ouvert
    // ne doit pas être écrasé par un rechargement de schéma.
    isOpen: () => !!state.project,

    // Nom, lien vers la forge et ligne de contexte du projet ouvert : l'en-tête
    // unique les affiche, personne d'autre ne les rend.
    identity: projectIdentity,

    // Le routeur en tire l'adresse du projet ouvert.
    context: () => (state.project ? {
      providerId: state.providerId,
      projectId: state.project.id,
      projectPath: state.project.path,
      sourceBranch: state.sourceBranch
    } : null),

    // Navigation vers un projet demandée par le routeur (précédent / suivant).
    // Les échecs sont rendus sur l'accueil, d'où la navigation est partie.
    openAt: async link => {
      try {
        await openProjectAt(link);
        return true;
      } catch (error) {
        // Session expirée : le projet est rouvert juste après la connexion.
        if (error.code === 'AUTH_REQUIRED') pendingDeepLink = link;
        handleApiError(error, 'home-status');
        return false;
      }
    },

    // Le schéma imposé par .formatter.yml, pour un rechargement qui ne doit pas
    // retomber sur le schéma par défaut.
    schemaOverride: () => (state.manifest ? {
      configId: state.manifest.config.id,
      branch: state.manifest.config.ref || ''
    } : null),

    // Ce que le projet fournit à un schéma qui ne déclare pas ses sorties : le
    // fichier inscrit dans `.formatter.yml`, faute de quoi la génération ne
    // saurait pas où elle va.
    outputFallback: () => {
      const primary = state.manifest ? state.manifest.outputs[0] : null;
      return primary ? { path: primary.path, format: primary.format, keepEmpty: primary.keepEmpty } : null;
    },

    close: closeProject
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
