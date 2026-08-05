/**
 * Routeur d'URL de l'application.
 *
 * L'application est une page unique, mais chaque écran a une vraie adresse :
 * un lien copié depuis la barre d'adresse décrit l'endroit exact où se trouve
 * son auteur, et le rouvre à l'identique.
 *
 *   /                                                   accueil (projets)
 *   /edit/graph/local/<schéma>                          page blanche, hors Git
 *   /edit/form/git/<forge>/<chemin/projet>/-/<branche>  projet Git ouvert
 *
 * Le chemin d'un projet et un nom de branche peuvent tous deux contenir des
 * « / » : le segment « - » les sépare, comme dans les URLs de GitLab.
 *
 * Les paramètres de requête ne portent que l'état de vue transitoire, et
 * seulement quand il y a quelque chose à restaurer :
 *   tab   → index du document actif en multi-documents
 *   node  → chemin de données du conteneur ouvert en mode visuel
 *
 * Aucun secret ne circule dans une URL : ni jeton, ni mot de passe, ni URL de
 * dépôt privé. Le destinataire d'un lien s'authentifie avec ses propres accès.
 */
(function () {
  // Segment qui sépare le chemin du projet de la branche.
  const BRANCH_SEP = '-';
  const VIEW_KEYS = ['tab', 'node'];

  // Vrai pendant la restauration d'une vue : les rendus intermédiaires ne
  // doivent pas réécrire l'URL qu'on est en train de rejouer.
  let applying = false;

  const navigateListeners = [];

  /* ================================================================ *
   * Lecture
   * ================================================================ */

  function decode(segment) {
    try {
      return decodeURIComponent(segment);
    } catch (e) {
      return segment;
    }
  }

  function readView(search) {
    const params = new URLSearchParams(search);
    const view = {};
    VIEW_KEYS.forEach(key => {
      const value = params.get(key);
      if (value !== null && value !== '') view[key] = value;
    });
    return view;
  }

  function normalizeMode(mode) {
    return mode === 'form' ? 'form' : 'graph';
  }

  /**
   * @returns {object} Route décrite par une adresse. Une adresse inconnue
   *          ramène à l'accueil : il n'existe pas d'écran d'erreur 404 dans une
   *          application dont l'accueil est justement le point de départ.
   */
  function parse(pathname, search) {
    const view = readView(search || '');
    const segments = String(pathname || '/').split('/').filter(Boolean).map(decode);

    if (segments.length === 0 || segments[0] !== 'edit') return { name: 'home' };

    const mode = normalizeMode(segments[1]);
    const source = segments[2];
    const rest = segments.slice(3);

    if (source === 'local') {
      return { name: 'edit', mode, source: 'local', configId: rest[0] || '', view };
    }

    if (source === 'git' && rest.length >= 2) {
      const providerId = rest[0];
      const locator = rest.slice(1);
      const separator = locator.indexOf(BRANCH_SEP);
      const projectPath = (separator === -1 ? locator : locator.slice(0, separator)).join('/');
      const branch = separator === -1 ? '' : locator.slice(separator + 1).join('/');

      if (projectPath) {
        return { name: 'edit', mode, source: 'git', providerId, projectPath, branch, view };
      }
    }

    return { name: 'home' };
  }

  function current() {
    return parse(window.location.pathname, window.location.search);
  }

  /* ================================================================ *
   * Écriture
   * ================================================================ */

  function encodePath(value) {
    return String(value).split('/').filter(Boolean).map(encodeURIComponent).join('/');
  }

  function build(route) {
    if (!route || route.name !== 'edit') return '/';

    const mode = normalizeMode(route.mode);
    let path;

    if (route.source === 'git' && route.providerId && route.projectPath) {
      path = `/edit/${mode}/git/${encodeURIComponent(route.providerId)}/${encodePath(route.projectPath)}`;
      if (route.branch) path += `/${BRANCH_SEP}/${encodePath(route.branch)}`;
    } else if (route.source === 'local' && route.configId) {
      path = `/edit/${mode}/local/${encodeURIComponent(route.configId)}`;
    } else {
      return '/';
    }

    const params = new URLSearchParams();
    const view = route.view || {};
    VIEW_KEYS.forEach(key => {
      const value = view[key];
      if (value !== null && value !== undefined && value !== '') params.append(key, String(value));
    });
    const query = params.toString();

    return query ? `${path}?${query}` : path;
  }

  /**
   * Écrit une route dans la barre d'adresse. Sans changement réel, aucune
   * entrée d'historique n'est créée.
   * @param {object} route
   * @param {{push?: boolean}} options `push` empile une entrée d'historique
   *        (navigation volontaire) au lieu de remplacer la courante (simple
   *        mise à jour de la position dans le même écran).
   */
  function navigate(route, options = {}) {
    const url = build(route);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (url === currentUrl) return false;

    if (options.push) window.history.pushState({ path: url }, '', url);
    else window.history.replaceState({ path: url }, '', url);
    return true;
  }

  /* ================================================================ *
   * Position courante
   * ================================================================ */

  function captureView() {
    const view = {};

    if (typeof isMultiDoc !== 'undefined' && isMultiDoc
      && typeof activeTabIndex !== 'undefined' && activeTabIndex > 0) {
      view.tab = String(activeTabIndex);
    }

    if (typeof currentMode !== 'undefined' && currentMode === 'graph'
      && typeof graphEngine !== 'undefined' && graphEngine && graphEngine.currentParentId) {
      const node = graphEngine.nodes.get(graphEngine.currentParentId);
      if (node) {
        const path = graphEngine.getNodePathString(node);
        if (path) view.node = path;
      }
    }

    return view;
  }

  /**
   * Route décrivant ce qui est affiché maintenant : projet Git ouvert, schéma
   * chargé hors Git, ou accueil. C'est elle qui est écrite dans l'URL après
   * chaque changement de mode, d'onglet ou de nœud.
   */
  function capture() {
    const mode = typeof currentMode !== 'undefined' ? currentMode : 'graph';
    const view = captureView();

    const project = window.FormatterProjects ? FormatterProjects.context() : null;
    if (project) {
      return {
        name: 'edit',
        mode,
        source: 'git',
        providerId: project.providerId,
        projectPath: project.projectPath,
        branch: project.sourceBranch,
        view
      };
    }

    if (typeof appSchema !== 'undefined' && appSchema && typeof activeConfigId !== 'undefined' && activeConfigId) {
      return { name: 'edit', mode, source: 'local', configId: activeConfigId, view };
    }

    return { name: 'home' };
  }

  // Le mode de saisie, l'onglet actif et le nœud ouvert font partie de
  // « l'endroit où je suis » : ils suivent dans l'URL sans créer d'historique.
  function syncView(options) {
    if (applying) return false;
    return navigate(capture(), options);
  }

  /**
   * Rejoue l'état de vue d'une route : mode de saisie, onglet, nœud ouvert.
   * Appelé après le peuplement du formulaire, une fois que ces cibles existent.
   */
  function applyView(route) {
    const target = route || current();
    applying = true;

    try {
      const view = target.view || {};

      if (view.tab !== undefined
        && typeof isMultiDoc !== 'undefined' && isMultiDoc
        && typeof appSchema !== 'undefined' && Array.isArray(appSchema)
        && typeof switchTab === 'function') {
        const index = parseInt(view.tab, 10);
        if (Number.isInteger(index) && index >= 0 && index < appSchema.length && index !== activeTabIndex) {
          switchTab(index);
        }
      }

      const mode = normalizeMode(target.mode);
      if (typeof switchToMode === 'function' && typeof currentMode !== 'undefined' && mode !== currentMode) {
        switchToMode(mode);
      }

      if (view.node
        && typeof currentMode !== 'undefined' && currentMode === 'graph'
        && typeof graphEngine !== 'undefined' && graphEngine) {
        const nodeId = graphEngine.findNodeIdByPath(view.node);
        // Le conteneur peut avoir été supprimé depuis l'envoi du lien : on
        // reste alors à la racine plutôt que d'échouer.
        if (nodeId) graphEngine.enterNode(nodeId);
      }
    } catch (error) {
      console.warn('[Router] Restauration de la vue impossible :', error.message);
    } finally {
      applying = false;
    }

    // L'URL reflète ce qui a réellement pu être restauré.
    syncView();
  }

  /* ================================================================ *
   * Navigation
   * ================================================================ */

  function onNavigate(callback) {
    if (typeof callback === 'function') navigateListeners.push(callback);
  }

  window.addEventListener('popstate', () => {
    const target = current();
    navigateListeners.forEach(callback => {
      try {
        callback(target);
      } catch (error) {
        console.warn('[Router] Navigation refusée :', error.message);
      }
    });
  });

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

  // Instantané pris avant tout rendu : c'est lui qui porte l'intention du lien
  // d'origine, que les rendus intermédiaires réécrivent ensuite.
  const initial = current();

  window.AppRouter = {
    initial,
    parse,
    current,
    build,
    navigate,
    capture,
    syncView,
    applyView,
    onNavigate,
    shareUrl,
    copy,
    get isApplying() { return applying; }
  };
})();
