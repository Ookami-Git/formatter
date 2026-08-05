/**
 * État de navigation porté par l'URL (liens partageables).
 *
 * L'application est une page unique : sans cela, une URL copiée ramène
 * toujours au même écran d'accueil. Ce module écrit dans la barre d'adresse
 * l'endroit exact où se trouve l'utilisateur — projet Git ouvert, mode de
 * saisie, onglet du multi-documents, objet dans lequel il est descendu — et
 * sait rejouer cet état à l'ouverture d'un lien reçu.
 *
 * Aucun secret ne transite ici : seuls des identifiants de forge, de projet et
 * de branche. Le destinataire d'un lien s'authentifie avec ses propres accès.
 *
 * Paramètres écrits :
 *   config    → identifiant du schéma (hors projet Git)
 *   provider  → identifiant de la forge déclarée côté serveur
 *   project   → identifiant du dépôt chez cette forge
 *   branch    → branche source depuis laquelle le projet a été ouvert
 *   mode      → « graph » (visuel) ou « form » (formulaire)
 *   tab       → index du document actif en multi-documents
 *   node      → chemin de données du conteneur ouvert en mode visuel
 */
(function () {
  const PROJECT_KEYS = ['provider', 'project', 'branch'];
  const VIEW_KEYS = ['mode', 'tab', 'node'];
  const ALL_KEYS = ['config', ...PROJECT_KEYS, ...VIEW_KEYS];

  // Vrai pendant la restauration : les écritures d'URL déclenchées par les
  // rendus intermédiaires ne doivent pas écraser l'état qu'on est en train de
  // rejouer.
  let applying = false;

  function read() {
    const params = new URLSearchParams(window.location.search);
    const state = {};
    ALL_KEYS.forEach(key => {
      const value = params.get(key);
      if (value !== null && value !== '') state[key] = value;
    });
    return state;
  }

  /**
   * Fusionne `patch` dans l'URL. Une valeur nulle ou vide supprime le
   * paramètre. Sans modification réelle, aucune entrée d'historique n'est
   * créée.
   */
  function write(patch, options = {}) {
    const params = new URLSearchParams(window.location.search);
    let changed = false;

    Object.keys(patch).forEach(key => {
      const raw = patch[key];
      const next = (raw === null || raw === undefined || raw === '') ? null : String(raw);
      if (next === params.get(key)) return;
      if (next === null) params.delete(key);
      else params.set(key, next);
      changed = true;
    });

    if (!changed) return false;

    const query = params.toString();
    const url = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
    if (options.push) window.history.pushState({ path: url }, '', url);
    else window.history.replaceState({ path: url }, '', url);
    return true;
  }

  /* ================================================================ *
   * Vue courante
   * ================================================================ */

  function captureViewState() {
    const view = { mode: null, tab: null, node: null };

    if (typeof currentMode !== 'undefined') view.mode = currentMode;

    if (typeof isMultiDoc !== 'undefined' && isMultiDoc && typeof activeTabIndex !== 'undefined') {
      view.tab = String(activeTabIndex);
    }

    if (view.mode === 'graph' && typeof graphEngine !== 'undefined' && graphEngine && graphEngine.currentParentId) {
      const node = graphEngine.nodes.get(graphEngine.currentParentId);
      if (node) view.node = graphEngine.getNodePathString(node) || null;
    }

    return view;
  }

  function syncView(options) {
    if (applying) return false;
    return write(captureViewState(), options);
  }

  /**
   * Rejoue un état de vue. `state` est le plus souvent l'instantané pris au
   * chargement (`initial`) : les rendus qui précèdent la restauration ont déjà
   * réécrit l'URL avec leur propre position.
   */
  function applyView(state) {
    const target = state || read();
    applying = true;

    try {
      if (target.tab !== undefined
        && typeof isMultiDoc !== 'undefined' && isMultiDoc
        && typeof appSchema !== 'undefined' && Array.isArray(appSchema)
        && typeof switchTab === 'function') {
        const index = parseInt(target.tab, 10);
        if (Number.isInteger(index) && index >= 0 && index < appSchema.length && index !== activeTabIndex) {
          switchTab(index);
        }
      }

      const mode = target.mode === 'form' ? 'form' : (target.mode === 'graph' ? 'graph' : null);
      if (mode && typeof switchToMode === 'function' && typeof currentMode !== 'undefined' && mode !== currentMode) {
        switchToMode(mode);
      }

      if (target.node
        && typeof currentMode !== 'undefined' && currentMode === 'graph'
        && typeof graphEngine !== 'undefined' && graphEngine) {
        const nodeId = graphEngine.findNodeIdByPath(target.node);
        // Le conteneur peut avoir été supprimé depuis l'envoi du lien : on
        // reste alors à la racine plutôt que d'échouer.
        if (nodeId) graphEngine.enterNode(nodeId);
      }
    } catch (error) {
      console.warn('[UrlState] Restauration de la vue impossible :', error.message);
    } finally {
      applying = false;
    }

    // L'URL reflète ce qui a réellement pu être restauré.
    syncView();
  }

  /* ================================================================ *
   * Projet Git
   * ================================================================ */

  function projectLink(state) {
    const source = state || read();
    if (!source.provider || !source.project) return null;
    return {
      providerId: source.provider,
      projectId: source.project,
      branch: source.branch || ''
    };
  }

  function setProjectLink(link) {
    if (!link) {
      write({ provider: null, project: null, branch: null });
      return;
    }
    // Le schéma est imposé par .formatter.yml : le paramètre `config` n'a plus
    // de sens tant qu'un projet est ouvert.
    write({
      provider: link.providerId,
      project: link.projectId,
      branch: link.branch || null,
      config: null
    });
  }

  /* ================================================================ *
   * Partage
   * ================================================================ */

  function shareUrl() {
    syncView();
    return window.location.href;
  }

  function copy(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    // Contexte non sécurisé (HTTP interne) : repli sur la sélection masquée.
    return new Promise((resolve, reject) => {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        if (document.execCommand('copy')) resolve();
        else reject(new Error('Copie refusée par le navigateur.'));
      } catch (error) {
        reject(error);
      } finally {
        document.body.removeChild(area);
      }
    });
  }

  // Instantané pris avant tout rendu : c'est lui qui porte l'intention du lien.
  const initial = read();

  window.AppUrlState = {
    initial,
    read,
    write,
    captureViewState,
    syncView,
    applyView,
    projectLink,
    setProjectLink,
    shareUrl,
    copy,
    get isApplying() { return applying; }
  };
})();
