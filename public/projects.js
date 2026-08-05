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
    availableConfigs: []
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
      if (overlay) overlay.style.display = 'block';
    } else if (!isAnyLayerOpen()) {
      if (overlay) overlay.style.display = 'none';
    }
  }

  const LAYERS = ['git-login-modal', 'project-open-modal', 'project-setup-modal', 'project-push-modal'];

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

  function openLoginModal() {
    const provider = currentProvider();
    if (provider) {
      $('git-login-target').textContent = `${provider.name} — ${provider.baseUrl}`;
      const helpLink = $('login-help-link');
      if (helpLink) helpLink.href = provider.helpUrl || provider.baseUrl;

      const passwordTab = $('tab-login-password');
      if (passwordTab) passwordTab.style.display = provider.allowPasswordLogin ? '' : 'none';
    }
    hideStatus('git-login-status');
    toggleModal('git-login-modal', true);
    const tokenInput = $('login-token');
    if (tokenInput) tokenInput.focus();
  }

  function activeLoginMode() {
    return $('tab-login-password').classList.contains('active') ? 'password' : 'token';
  }

  function switchLoginTab(mode) {
    $('tab-login-token').classList.toggle('active', mode === 'token');
    $('tab-login-password').classList.toggle('active', mode === 'password');
    $('login-pane-token').style.display = mode === 'token' ? '' : 'none';
    $('login-pane-password').style.display = mode === 'password' ? '' : 'none';
  }

  async function submitLogin() {
    const button = $('btn-git-login');
    const mode = activeLoginMode();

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
      item.addEventListener('click', () => startProjectOpen(node));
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

  async function startProjectOpen(project) {
    state.pending = project;

    $('project-open-name').textContent = project.label || project.name;
    $('project-open-explain').textContent =
      `Le clone se fait depuis cette branche, puis l'édition se poursuit sur la branche de travail « ${state.defaultWorkBranch} ».`;
    hideStatus('project-open-status');

    const select = $('project-open-branch');
    select.innerHTML = '<option>Chargement des branches…</option>';
    select.disabled = true;
    toggleModal('project-open-modal', true);

    try {
      const result = await api(`/api/git/branches?provider=${encodeURIComponent(state.providerId)}&project=${encodeURIComponent(project.id)}`);
      select.innerHTML = '';
      result.branches.forEach(branch => {
        const option = document.createElement('option');
        option.value = branch.name;
        option.textContent = branch.isDefault ? `${branch.name} (par défaut)` : branch.name;
        if (branch.name === result.defaultBranch) option.selected = true;
        select.appendChild(option);
      });
      select.disabled = false;

      if (result.branches.length === 0) {
        select.innerHTML = '<option value="">Aucune branche disponible</option>';
        showStatus('project-open-status', 'Ce dépôt ne contient aucune branche exploitable.', 'warning');
      }
    } catch (error) {
      select.innerHTML = '';
      handleApiError(error, 'project-open-status');
    }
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
   * Assistant d'initialisation (.formatter.yml absent)
   * ================================================================ */

  function openSetupWizard(openResult) {
    state.pending = openResult.project;
    state.sourceBranch = openResult.sourceBranch;
    state.availableConfigs = openResult.availableConfigs || [];

    $('project-setup-intro').innerHTML =
      `Le projet <strong>${escapeHtml(openResult.project.name)}</strong> ne contient pas encore de `
      + `<code>${escapeHtml(openResult.manifestPath)}</code>. Indiquez sur quoi il se base : ce fichier sera commité `
      + `sur la branche <strong>${escapeHtml(openResult.workBranch)}</strong>.`;

    const configSelect = $('setup-config');
    configSelect.innerHTML = '';
    state.availableConfigs.forEach(config => {
      const option = document.createElement('option');
      option.value = config.id;
      option.textContent = `${config.name} (${config.id})`;
      option.dataset.supportsRef = config.supportsRef ? '1' : '0';
      configSelect.appendChild(option);
    });

    updateSetupRefVisibility();
    $('setup-output').value = '';
    hideStatus('project-setup-status');
    toggleModal('project-setup-modal', true);
  }

  // La branche du schéma n'a de sens que pour une configuration servie par Git.
  function updateSetupRefVisibility() {
    const select = $('setup-config');
    const selected = select.options[select.selectedIndex];
    const supportsRef = selected && selected.dataset.supportsRef === '1';
    $('setup-ref-group').style.display = supportsRef ? '' : 'none';
  }

  async function confirmSetup() {
    const button = $('btn-project-setup-confirm');
    const outputPath = $('setup-output').value.trim();

    if (!outputPath) {
      return showStatus('project-setup-status', 'Indiquez le chemin du fichier de configuration à générer.', 'danger');
    }

    const manifest = {
      version: 1,
      config: {
        id: $('setup-config').value,
        ref: $('setup-ref-group').style.display === 'none' ? '' : $('setup-ref').value.trim()
      },
      output: { path: outputPath }
    };

    setBusy(button, true, 'Initialisation…');
    showStatus('project-setup-status', 'Écriture et publication de .formatter.yml…', 'info');

    try {
      await api('/api/git/setup', {
        method: 'POST',
        body: {
          provider: state.providerId,
          project: state.pending.id,
          sourceBranch: state.sourceBranch,
          manifest
        }
      });

      // On rouvre le projet : le serveur relit le manifeste qu'il vient d'écrire.
      const opened = await api('/api/git/open', {
        method: 'POST',
        body: { provider: state.providerId, project: state.pending.id, sourceBranch: state.sourceBranch }
      });

      toggleModal('project-setup-modal', false);
      await applyOpenedProject(opened);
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
   * @param {{restoreView?: boolean}} options `restoreView` rejoue la vue
   *        demandée par le lien reçu (mode, onglet, objet ouvert) une fois le
   *        formulaire peuplé.
   */
  async function applyOpenedProject(result, options = {}) {
    state.project = result.project;
    state.sourceBranch = result.sourceBranch;
    state.workBranch = result.workBranch;
    state.manifest = result.manifest;
    state.availableConfigs = result.availableConfigs || [];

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

    if (result.manifest.output.format) {
      setFormat(result.manifest.output.format);
    }
    const keepEmpty = document.getElementById('chk-keep-empty');
    if (keepEmpty) keepEmpty.checked = !!result.manifest.output.keepEmpty;

    const values = result.values || parseExistingOutput(result.outputContent, result.manifest.output.format);
    if (values) {
      const activeSchema = isMultiDoc ? appSchema[activeTabIndex].schema : appSchema;
      if (activeSchema && activeSchema.fields) {
        populateFormFromData(values, activeSchema.fields);
      }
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

    const origin = result.values
      ? `valeurs rechargées depuis ${result.valuesFrom}`
      : (values ? 'valeurs reprises du fichier existant' : 'nouveau fichier');
    setProjectStatus(`Projet ouvert — ${origin}.`, 'success');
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

  async function copyShareLink() {
    if (!state.project || !window.AppRouter) return;

    try {
      await AppRouter.copy(AppRouter.shareUrl());
      setProjectStatus(
        'Lien copié — il rouvre ce projet à l’endroit exact où vous êtes.',
        'success'
      );
    } catch (error) {
      setProjectStatus(`Copie impossible : ${error.message}`, 'danger');
    }
  }

  /* ================================================================ *
   * Barre de projet, publication
   * ================================================================ */

  function renderProjectBar() {
    const bar = $('project-bar');
    // Le schéma est imposé par .formatter.yml : le sélecteur de configuration
    // n'a plus de sens tant que ce projet est ouvert.
    document.body.classList.toggle('project-open', !!state.project);

    if (!state.project) {
      bar.style.display = 'none';
      return;
    }

    bar.style.display = 'flex';
    const nameLink = $('project-bar-name');
    nameLink.textContent = state.project.label || state.project.name;
    nameLink.href = state.project.webUrl || '#';

    $('project-bar-meta').innerHTML =
      `<code>${escapeHtml(state.sourceBranch)}</code> → <code>${escapeHtml(state.workBranch)}</code>`
      + ` · <span title="Fichier généré">${escapeHtml(state.manifest.output.path)}</span>`;
  }

  function setProjectStatus(message, type, isHtml = false) {
    const element = $('project-bar-status');
    if (!element) return;
    element.style.display = 'block';
    element.className = `project-bar-status projects-status-${type || 'info'}`;
    if (isHtml) {
      element.innerHTML = message;
    } else {
      element.textContent = message;
    }
  }

  function currentPayload() {
    return {
      provider: state.providerId,
      project: state.project.id,
      sourceBranch: state.sourceBranch,
      content: generateOutputText(),
      values: extractFormData()
    };
  }

  async function openPushModal() {
    if (!state.project) return;

    $('project-push-message').value = state.manifest.git.commitMessage || '';
    $('project-push-diff').textContent = 'Calcul des modifications…';
    $('project-push-summary').textContent = '';
    hideStatus('project-push-status');
    toggleModal('project-push-modal', true);

    try {
      const result = await api('/api/git/diff', { method: 'POST', body: currentPayload() });

      if (!result.hasChanges) {
        $('project-push-diff').textContent = '';
        $('project-push-summary').innerHTML = '<strong>Aucune modification</strong> : le dépôt est déjà à jour.';
        $('btn-project-push-confirm').disabled = true;
        return;
      }

      $('btn-project-push-confirm').disabled = false;
      const newFiles = result.newFiles.length > 0
        ? `<br>Nouveaux fichiers : ${result.newFiles.map(file => `<code>${escapeHtml(file)}</code>`).join(', ')}`
        : '';
      $('project-push-summary').innerHTML =
        `Destination : <code>${escapeHtml(state.workBranch)}</code>${newFiles}`;
      $('project-push-diff').textContent = result.patch || result.stat || '(fichiers entièrement nouveaux)';
    } catch (error) {
      $('project-push-diff').textContent = '';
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
        body: { ...currentPayload(), message: $('project-push-message').value.trim() }
      });

      if (!result.pushed) {
        showStatus('project-push-status', 'Aucune modification à publier.', 'warning');
        return;
      }

      const link = result.mergeRequestUrl
        ? ` <a href="${result.mergeRequestUrl}" target="_blank" rel="noopener" class="projects-link">Créer la merge request ↗</a>`
        : '';
      showStatus(
        'project-push-status',
        `Publié sur <code>${escapeHtml(result.workBranch)}</code> (${escapeHtml(result.commit || '')}).${link}`,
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
    document.body.classList.remove('project-open');

    const bar = $('project-bar');
    if (bar) bar.style.display = 'none';
    const status = $('project-bar-status');
    if (status) status.style.display = 'none';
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

    const entry = {
      providerId: state.providerId,
      projectPath: state.project.path,
      label: state.project.label || state.project.name,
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

  function renderRecents() {
    const section = $('home-recents-section');
    const container = $('home-recents');
    if (!section || !container) return;

    const recents = readRecents().filter(entry => entry.providerId === state.providerId);
    section.style.display = recents.length > 0 ? '' : 'none';
    container.innerHTML = '';

    recents.forEach(entry => {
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
          <span class="home-recent-name">${escapeHtml(entry.label || entry.projectPath)}</span>
          <span class="home-recent-meta">${escapeHtml(entry.projectPath)}${entry.branch ? ` · ${escapeHtml(entry.branch)}` : ''}</span>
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
      forget.setAttribute('aria-label', `Retirer ${entry.label || entry.projectPath} de la liste`);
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

    $('tab-login-token').addEventListener('click', () => switchLoginTab('token'));
    $('tab-login-password').addEventListener('click', () => switchLoginTab('password'));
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
    $('setup-config').addEventListener('change', updateSetupRefVisibility);
    $('btn-project-setup-confirm').addEventListener('click', confirmSetup);

    const shareButton = $('btn-project-share');
    if (shareButton) shareButton.addEventListener('click', copyShareLink);

    $('btn-project-diff').addEventListener('click', openPushModal);
    $('btn-project-push').addEventListener('click', openPushModal);
    $('btn-close-project-push').addEventListener('click', () => toggleModal('project-push-modal', false));
    $('btn-project-push-confirm').addEventListener('click', confirmPush);

    $('btn-project-close').addEventListener('click', () => {
      if (confirm('Fermer le projet et revenir à l’accueil ? Les modifications non publiées seront perdues.')) {
        leaveProject();
      }
    });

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

    close: closeProject,
    shareLink: copyShareLink
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
