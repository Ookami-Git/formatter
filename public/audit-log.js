/**
 * Journal local des modifications.
 *
 * Fermé par défaut : un bouton « logs » dans le pied de page, à côté du numéro
 * de version, ouvre la fenêtre. Elle montre ce que le serveur a enregistré —
 * valeurs saisies, paramètres du projet, publications, connexions — cadré sur le
 * projet ouvert, ou sur toute l'activité quand il n'y en a pas.
 *
 * Tout est rendu par les API du DOM et jamais par `innerHTML` : le journal porte
 * du texte écrit par d'autres utilisateurs (noms de champs, valeurs saisies), et
 * rien de ce qui en vient ne doit pouvoir être interprété comme du balisage.
 */
(function () {
  const $ = id => document.getElementById(id);

  // Ce que le serveur a renvoyé au dernier chargement, avant filtrage.
  let loaded = [];
  let retentionDays = null;
  let complete = true;
  let busy = false;

  /* ================================================================ *
   * Vocabulaire
   * ================================================================ */

  const ACTIONS = {
    'field.set': { label: 'Champ', kind: 'edit' },
    'document.set': { label: 'Document', kind: 'edit' },
    'project.open': { label: 'Arrivée sur le projet', kind: 'auth' },
    'project.schema.reload': { label: 'Schéma rechargé', kind: 'conf' },
    'project.setup': { label: 'Initialisation', kind: 'conf' },
    'project.settings': { label: 'Paramètres', kind: 'conf' },
    'project.resync': { label: 'Resynchronisation', kind: 'conf' },
    'project.workspace.delete': { label: 'Copie locale supprimée', kind: 'danger' },
    'git.push': { label: 'Publication', kind: 'push' }
  };

  function actionOf(entry) {
    return ACTIONS[entry.action] || { label: entry.action, kind: 'auth' };
  }

  // Couleur stable par utilisateur, comme les bulles de présence : deux lignes
  // du même auteur se reconnaissent sans lire le nom.
  function colorFor(username) {
    const source = String(username || 'anon');
    let hash = 0;
    for (let i = 0; i < source.length; i += 1) hash = (hash * 31 + source.charCodeAt(i)) >>> 0;
    return `hsl(${hash % 360}, 62%, 52%)`;
  }

  function initialsOf(user) {
    const source = ((user && (user.name || user.username)) || '?').trim();
    const parts = source.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return source.slice(0, 2).toUpperCase();
  }

  function nameOf(user) {
    return (user && (user.name || user.username)) || 'Inconnu';
  }

  /* ================================================================ *
   * Fabriques d'éléments
   * ================================================================ */

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  /**
   * Une valeur, telle que le journal la montre.
   *
   * `present` distingue une valeur vide d'une clé absente : dans un document,
   * les deux se ressemblent à l'écran et ne veulent pas dire la même chose —
   * champ vidé d'un côté, champ ajouté ou supprimé de l'autre.
   */
  function valueNode(value, present, role, absentLabel) {
    if (!present) {
      return element('span', 'audit-value audit-value-none', absentLabel || '(absent)');
    }
    if (value === '') {
      return element('span', `audit-value audit-value-none audit-value-${role}`, '(vide)');
    }
    const text = value === null ? 'null' : String(value);
    return element('span', `audit-value audit-value-${role}`, text);
  }

  /**
   * Une ligne « chemin : avant → après ».
   * `unknownFrom` nomme ce qu'une valeur d'avant manquante signifie : dans un
   * document, la clé n'existait pas ; pour un champ diffusé isolément, le
   * serveur ne connaissait simplement pas son état précédent.
   */
  function changeRow(change, options = {}) {
    const row = element('div', 'audit-change');
    if (change.path) row.appendChild(element('span', 'audit-change-path', change.path));

    const hasFrom = Object.prototype.hasOwnProperty.call(change, 'from');
    const hasTo = Object.prototype.hasOwnProperty.call(change, 'to');

    row.appendChild(valueNode(change.from, hasFrom, 'from', options.unknownFrom || '(absent)'));
    row.appendChild(element('span', 'audit-arrow', '→'));
    row.appendChild(valueNode(change.to, hasTo, 'to', '(supprimé)'));
    return row;
  }

  // Liste de champs repliée derrière son compte : un changement de structure en
  // touche parfois des dizaines, et la fenêtre resterait illisible dépliée.
  function changeGroup(changes, detail, summaryLabel) {
    const total = (detail && detail.total) || changes.length;
    const group = element('details', 'audit-group');
    const summary = element('summary', null, `${summaryLabel} : ${total} champ(s)`);
    group.appendChild(summary);

    const list = element('div', 'audit-group-list');
    changes.forEach(change => list.appendChild(changeRow(change)));

    const truncated = detail && detail.truncated;
    if (truncated > 0) {
      list.appendChild(element('div', 'audit-detail', `… et ${truncated} autre(s), non détaillé(s).`));
    }
    group.appendChild(list);

    // Peu de champs : le repli n'apporte rien, la liste est ouverte d'emblée.
    if (changes.length <= 5) group.open = true;
    return group;
  }

  /* ================================================================ *
   * Rendu d'un événement
   * ================================================================ */

  function shortCommit(sha) {
    return sha ? String(sha).slice(0, 8) : null;
  }

  function describe(entry, body) {
    const detail = entry.detail || {};
    const changes = entry.changes || [];

    switch (entry.action) {
      case 'field.set':
        body.appendChild(changeRow(
          { path: entry.target, ...(Object.prototype.hasOwnProperty.call(entry, 'from') ? { from: entry.from } : {}), to: entry.to },
          { unknownFrom: '(inconnu)' }
        ));
        break;

      case 'document.set':
        body.appendChild(changeGroup(changes, detail, entry.target && entry.target !== 'main'
          ? `Document « ${entry.target} »`
          : 'Document'));
        break;

      case 'project.settings':
        body.appendChild(changeGroup(changes, detail, entry.target || 'Manifeste'));
        if (detail.movedFrom && detail.movedFrom.length) {
          body.appendChild(element('div', 'audit-detail', `Fichiers déplacés depuis : ${detail.movedFrom.join(', ')}`));
        }
        break;

      case 'project.setup': {
        const parts = [`schéma « ${detail.config} »`];
        if (detail.ref) parts.push(`version ${detail.ref}`);
        if (detail.sourceBranch) parts.push(`base ${detail.sourceBranch}`);
        if (detail.outputs && detail.outputs.length) parts.push(`fichiers : ${detail.outputs.join(', ')}`);
        body.appendChild(element('div', 'audit-detail', parts.join(' · ')));
        break;
      }

      case 'project.resync':
        body.appendChild(changeRow({ path: 'branche source', from: entry.from, to: entry.to }));
        break;

      case 'project.workspace.delete':
        body.appendChild(element('div', 'audit-detail',
          `${detail.removed || 0} répertoire(s) supprimé(s), ${detail.notified || 0} participant(s) averti(s).`));
        break;

      case 'git.push': {
        const parts = [];
        if (detail.commit) parts.push(`commit ${shortCommit(detail.commit)}`);
        if (detail.sourceBranch) parts.push(`base ${detail.sourceBranch}`);
        if (detail.created) parts.push('branche créée');
        if (detail.replaced) parts.push('branche remplacée');
        if (parts.length) body.appendChild(element('div', 'audit-detail', parts.join(' · ')));
        if (detail.message) body.appendChild(element('div', 'audit-detail', `« ${detail.message} »`));
        if (detail.files && detail.files.length) {
          body.appendChild(element('div', 'audit-detail', `Écrits : ${detail.files.join(', ')}`));
        }
        if (detail.removed && detail.removed.length) {
          body.appendChild(element('div', 'audit-detail', `Retirés : ${detail.removed.join(', ')}`));
        }
        break;
      }

      case 'project.open':
        body.appendChild(element('div', 'audit-detail',
          `Projet ouvert sur ${detail.sourceBranch || '?'} → ${detail.workBranch || '?'}.`));
        break;

      case 'project.schema.reload':
        body.appendChild(element('div', 'audit-detail',
          `Schéma rechargé depuis son dépôt : formulaire reconstruit pour ${detail.notified || 0} autre(s) participant(s), brouillon partagé abandonné.`));
        break;

      default:
        if (entry.target) body.appendChild(element('div', 'audit-detail', entry.target));
    }
  }

  function entryNode(entry) {
    const action = actionOf(entry);
    const at = new Date(entry.at);

    const item = element('li', 'audit-entry');
    item.appendChild(element('span', 'audit-time',
      Number.isNaN(at.getTime()) ? '—' : at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })));

    const who = element('span', 'audit-who', initialsOf(entry.user));
    who.style.background = colorFor(entry.user && entry.user.username);
    who.title = nameOf(entry.user);
    item.appendChild(who);

    const body = element('div', 'audit-body');
    const line = element('div', 'audit-line');
    line.appendChild(element('span', 'audit-name', nameOf(entry.user)));
    line.appendChild(element('span', `audit-tag audit-tag-${action.kind}`, action.label));

    // Le projet n'est rappelé que dans la vue globale : cadré sur un projet, le
    // répéter à chaque ligne n'apprend rien.
    if (!currentContext() && entry.project) {
      line.appendChild(element('span', 'audit-target', entry.project.path || `#${entry.project.id}`));
    }
    body.appendChild(line);

    describe(entry, body);
    item.appendChild(body);
    return item;
  }

  /* ================================================================ *
   * Chargement et rendu de la liste
   * ================================================================ */

  function currentContext() {
    return (window.FormatterProjects && FormatterProjects.context()) || null;
  }

  function showStatus(message, type) {
    const status = $('audit-status');
    if (!status) return;
    status.style.display = 'block';
    status.className = `projects-status projects-status-${type || 'info'}`;
    status.textContent = message;
  }

  function hideStatus() {
    const status = $('audit-status');
    if (status) status.style.display = 'none';
  }

  // Texte sur lequel le filtre porte : tout ce que la ligne montre, plus ce que
  // les groupes repliés cachent — filtrer sur un nom de champ doit fonctionner
  // sans avoir eu à déplier.
  function searchText(entry) {
    return JSON.stringify(entry).toLowerCase();
  }

  function dayLabel(date) {
    return date.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }

  function render() {
    const list = $('audit-entries');
    if (!list) return;
    list.textContent = '';

    const needle = ($('audit-filter').value || '').trim().toLowerCase();
    const visible = needle ? loaded.filter(entry => searchText(entry).includes(needle)) : loaded;
    renderFootnote(visible.length, needle);

    if (visible.length === 0) {
      list.appendChild(element('li', 'audit-empty', needle
        ? 'Aucun événement ne correspond au filtre.'
        : 'Aucune modification enregistrée pour le moment.'));
      return;
    }

    let day = null;
    visible.forEach(entry => {
      const at = new Date(entry.at);
      const stamp = Number.isNaN(at.getTime()) ? '?' : at.toDateString();
      if (stamp !== day) {
        day = stamp;
        list.appendChild(element('li', 'audit-day', stamp === '?' ? 'Date inconnue' : dayLabel(at)));
      }
      list.appendChild(entryNode(entry));
    });
  }

  function renderFootnote(shown, filtered) {
    const note = $('audit-footnote');
    if (!note) return;

    const parts = [filtered
      ? `${shown} événement(s) sur ${loaded.length} chargé(s).`
      : `${shown} événement(s) affiché(s).`];
    if (!complete) parts.push('Seule l’activité récente est lue.');
    if (retentionDays) parts.push(`Le journal est conservé ${retentionDays} jour(s) sur le serveur.`);
    note.textContent = parts.join(' ');
  }

  function renderScope() {
    const scope = $('audit-scope');
    if (!scope) return;
    const context = currentContext();
    scope.textContent = context
      ? (context.projectPath || `projet #${context.projectId}`)
      : 'tous projets';
  }

  async function load() {
    if (busy) return;
    busy = true;

    const button = $('btn-audit-refresh');
    if (button) button.disabled = true;

    try {
      const context = currentContext();
      const params = new URLSearchParams({ limit: '300' });
      if (context) {
        params.set('provider', context.providerId);
        params.set('project', context.projectId);
      }

      const response = await fetch(`/api/audit?${params.toString()}`);
      let payload = {};
      try {
        payload = await response.json();
      } catch (e) {
        payload = {};
      }

      if (response.status === 401) {
        loaded = [];
        render();
        showStatus('Connectez-vous à une forge Git pour consulter le journal.', 'warning');
        return;
      }
      if (!response.ok || payload.success === false) {
        throw new Error(payload.error || `Erreur serveur (HTTP ${response.status})`);
      }

      loaded = Array.isArray(payload.entries) ? payload.entries : [];
      retentionDays = payload.retentionDays || null;
      complete = payload.complete !== false;

      hideStatus();
      if (payload.enabled === false) {
        showStatus("Le journal est désactivé sur ce serveur (AUDIT_ENABLED=false) : rien n'est enregistré.", 'warning');
      }
      render();
    } catch (error) {
      showStatus(error.message, 'danger');
    } finally {
      busy = false;
      if (button) button.disabled = false;
    }
  }

  /* ================================================================ *
   * Ouverture / fermeture
   * ================================================================ */

  function isOpen() {
    const modal = $('audit-modal');
    return !!modal && modal.style.display !== 'none';
  }

  function setOpen(open) {
    const modal = $('audit-modal');
    const overlay = $('audit-overlay');
    const button = $('btn-audit-log');
    if (!modal) return;

    modal.style.display = open ? 'flex' : 'none';
    if (overlay) overlay.style.display = open ? 'block' : 'none';
    if (button) button.setAttribute('aria-expanded', open ? 'true' : 'false');

    if (open) {
      renderScope();
      load();
      const filter = $('audit-filter');
      if (filter) filter.focus();
    }
  }

  function init() {
    const button = $('btn-audit-log');
    if (!button) return;

    button.addEventListener('click', () => setOpen(!isOpen()));

    const close = $('btn-audit-close');
    if (close) close.addEventListener('click', () => setOpen(false));

    const overlay = $('audit-overlay');
    if (overlay) overlay.addEventListener('click', () => setOpen(false));

    const refresh = $('btn-audit-refresh');
    if (refresh) refresh.addEventListener('click', load);

    const filter = $('audit-filter');
    if (filter) filter.addEventListener('input', render);

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && isOpen()) setOpen(false);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
