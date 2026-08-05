/**
 * Couche de gestion de projets Git.
 *
 * Parcours utilisateur : se connecter à la forge → choisir un projet dans
 * l'arborescence → choisir la branche source → le formulaire se charge tout
 * seul depuis .formatter.yml → éditer → « Pousser les changements ».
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

    // Projet en cours d'ouverture (entre le clic et la validation de la branche)
    pending: null,

    // Projet ouvert
    project: null,
    sourceBranch: null,
    workBranch: null,
    manifest: null,
    availableConfigs: []
  };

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

  function isAnyLayerOpen() {
    const layers = ['projects-drawer', 'git-login-modal', 'project-open-modal', 'project-setup-modal', 'project-push-modal'];
    return layers.some(id => {
      const element = $(id);
      return element && element.style.display !== 'none';
    });
  }

  function closeAllLayers() {
    ['git-login-modal', 'project-open-modal', 'project-setup-modal', 'project-push-modal', 'projects-drawer']
      .forEach(id => { const element = $(id); if (element) element.style.display = 'none'; });
    const overlay = $('projects-overlay');
    if (overlay) overlay.style.display = 'none';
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
      openDrawer();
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
    closeProject();
    renderUserChip();
    $('projects-tree').innerHTML = '';
    openLoginModal();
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

  async function applyOpenedProject(result) {
    state.project = result.project;
    state.sourceBranch = result.sourceBranch;
    state.workBranch = result.workBranch;
    state.manifest = result.manifest;
    state.availableConfigs = result.availableConfigs || [];

    closeAllLayers();
    renderProjectBar();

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

  function connectRealtime() {
    if (!window.FormatterRealtime) return;
    FormatterRealtime.connect({
      provider: state.providerId,
      project: state.project.id,
      workBranch: state.workBranch,
      onPushed: data => {
        setProjectStatus(
          `${escapeHtml(data.name)} vient de publier ${data.commit ? `(${escapeHtml(data.commit)})` : ''}.`,
          'info',
          true
        );
      },
      onStatus: status => {
        if (status === 'reconnecting') setProjectStatus('Connexion temps réel interrompue, reconnexion…', 'warning');
      }
    });
  }

  /* ================================================================ *
   * Barre de projet, publication
   * ================================================================ */

  function renderProjectBar() {
    const bar = $('project-bar');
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

    const bar = $('project-bar');
    if (bar) bar.style.display = 'none';
    const status = $('project-bar-status');
    if (status) status.style.display = 'none';
  }

  /* ================================================================ *
   * Tiroir
   * ================================================================ */

  function openDrawer() {
    if (!state.user) {
      openLoginModal();
      return;
    }
    toggleModal('projects-drawer', true);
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
    let config;
    try {
      config = await api('/api/git/providers');
    } catch (e) {
      return; // Couche projet indisponible : l'application reste utilisable telle quelle.
    }

    state.providers = config.providers || [];
    state.manifestPath = config.manifestPath || state.manifestPath;
    state.defaultWorkBranch = config.workBranch || state.defaultWorkBranch;

    if (state.providers.length === 0) {
      return; // Aucune forge déclarée par l'administrateur : bouton laissé masqué.
    }

    const button = $('btn-projects');
    if (button) {
      button.style.display = '';
      button.addEventListener('click', openDrawer);
    }

    const providerSelect = $('projects-provider');
    providerSelect.innerHTML = '';
    state.providers.forEach(provider => {
      const option = document.createElement('option');
      option.value = provider.id;
      option.textContent = provider.name;
      providerSelect.appendChild(option);
    });
    providerSelect.style.display = state.providers.length > 1 ? '' : 'none';
    state.providerId = state.providers[0].id;

    providerSelect.addEventListener('change', () => {
      state.providerId = providerSelect.value;
      closeProject();
      // Une session est liée à une forge : changer de forge impose de se reconnecter.
      if (state.user) loadTree();
      else openLoginModal();
    });

    if (config.ephemeralSessionKey) {
      $('projects-drawer-footer').textContent =
        'SESSION_SECRET non défini : votre connexion sera perdue au prochain redémarrage du serveur.';
    }

    try {
      const session = await api('/api/auth/session');
      if (session.authenticated && session.provider === state.providerId) {
        state.user = session.user;
        renderUserChip();
      }
    } catch (e) {
      // Anonyme : la connexion sera demandée à l'ouverture du tiroir.
    }

    bindEvents();
  }

  function bindEvents() {
    $('btn-close-projects').addEventListener('click', () => toggleModal('projects-drawer', false));
    $('projects-overlay').addEventListener('click', closeAllLayers);
    $('projects-search').addEventListener('input', onSearchInput);
    $('btn-git-logout').addEventListener('click', logout);

    $('tab-login-token').addEventListener('click', () => switchLoginTab('token'));
    $('tab-login-password').addEventListener('click', () => switchLoginTab('password'));
    $('btn-git-login').addEventListener('click', submitLogin);
    $('btn-close-git-login').addEventListener('click', () => toggleModal('git-login-modal', false));
    ['login-token', 'login-password'].forEach(id => {
      $(id).addEventListener('keydown', event => { if (event.key === 'Enter') submitLogin(); });
    });

    $('btn-close-project-open').addEventListener('click', () => toggleModal('project-open-modal', false));
    $('btn-project-open-confirm').addEventListener('click', confirmProjectOpen);

    $('btn-close-project-setup').addEventListener('click', () => toggleModal('project-setup-modal', false));
    $('setup-config').addEventListener('change', updateSetupRefVisibility);
    $('btn-project-setup-confirm').addEventListener('click', confirmSetup);

    $('btn-project-diff').addEventListener('click', openPushModal);
    $('btn-project-push').addEventListener('click', openPushModal);
    $('btn-close-project-push').addEventListener('click', () => toggleModal('project-push-modal', false));
    $('btn-project-push-confirm').addEventListener('click', confirmPush);

    $('btn-project-close').addEventListener('click', () => {
      if (confirm('Fermer le projet ? Les modifications non publiées seront perdues.')) closeProject();
    });

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && isAnyLayerOpen()) closeAllLayers();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
