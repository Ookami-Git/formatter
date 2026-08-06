/**
 * Collaboration temps réel : présence et verrous de champ.
 *
 * Un flux SSE alimente les bulles de présence et l'état des verrous. Les champs
 * sont interceptés par délégation d'événements sur le conteneur du formulaire :
 * aucune modification du moteur de rendu n'est nécessaire.
 *
 * Contrat :
 *   - focus sur un champ  → demande de verrou ; refusé, le champ passe en lecture seule ;
 *   - sortie du champ     → libération du verrou et diffusion de la valeur.
 */
window.FormatterRealtime = (function () {
  const state = {
    source: null,
    clientId: null,
    context: null,       // { provider, project, workBranch }
    onPushed: null,
    onReset: null,
    onStatus: null,
    locks: new Map(),    // champ → { username, name, color }
    ownedFields: new Set(),
    delegationBound: false,
    refreshHandle: null,
    noticeTimer: null,   // temporisation avant d'annoncer une coupure
    offline: false,      // une coupure a été annoncée et n'est pas encore levée

    // Brouillon partagé
    collectDocument: null,
    applyDocument: null,
    onDocument: null,
    documentScope: null,
    revision: 0,
    lastDocument: null,  // dernier document sérialisé, émis ou reçu
    publishTimer: null,
    applying: false      // garde-fou contre le renvoi de ce qu'on vient d'appliquer
  };

  // Publication du document après une pause dans les changements : une action
  // de structure (un clic) part donc tout de suite, alors qu'une frappe continue
  // n'envoie rien avant que l'utilisateur ne s'arrête.
  const PUBLISH_DEBOUNCE_MS = 500;

  // EventSource signale une erreur à chaque interruption, y compris celles qu'il
  // répare tout seul en une poignée de secondes (recyclage du proxy, onglet
  // remis en avant). Le serveur demande un délai de reprise de 3 s : on laisse
  // passer un cycle complet avant d'inquiéter l'utilisateur.
  const OFFLINE_NOTICE_MS = 6000;

  const elPresenceBar = () => document.getElementById('presence-bar');

  // Zones de saisie suivies : le formulaire classique, le canvas du mode
  // graphique (champs en ligne des cartes) et le tiroir d'édition d'un nœud.
  // Tout ce qui est hors de ces zones (modales de connexion, palette…) ne doit
  // jamais déclencher de verrou.
  const TRACKED_CONTAINER_IDS = ['form-fields-container', 'graph-canvas', 'graph-drawer-body'];
  const CONTROL_SELECTOR = 'input, select, textarea';

  function trackedContainers() {
    return TRACKED_CONTAINER_IDS
      .map(id => document.getElementById(id))
      .filter(Boolean);
  }

  function isTrackedControl(element) {
    if (!element || typeof element.matches !== 'function') return false;
    if (!element.matches(CONTROL_SELECTOR)) return false;
    return trackedContainers().some(container => container.contains(element));
  }

  /* ---------------------------------------------------------------- *
   * Identification des champs
   * ---------------------------------------------------------------- */

  // La clé de verrou est le chemin de données complet du champ, identique dans
  // les deux modes de saisie : porté par l'attribut name en mode formulaire et
  // dans le tiroir (cf. createFieldElement dans app.js), par data-rt-field sur
  // les champs en ligne des cartes du mode graphique.
  function fieldKeyOf(element) {
    if (!element) return null;
    if (element.dataset && element.dataset.rtField) return element.dataset.rtField;
    if (element.name) return element.name;
    const group = element.closest('[data-rt-field], [data-field-path]');
    if (!group) return null;
    return group.dataset.rtField || group.dataset.fieldPath || null;
  }

  function elementsForField(field) {
    const escaped = CSS.escape(field);
    const selector = `[name="${escaped}"], [data-rt-field="${escaped}"]`;
    const elements = new Set();
    trackedContainers().forEach(container => {
      container.querySelectorAll(selector).forEach(element => elements.add(element));
    });
    return [...elements];
  }

  function isMultiSelect(element) {
    return element.tagName === 'SELECT' && element.multiple;
  }

  function readValue(element) {
    if (!element) return undefined;
    if (element.type === 'checkbox') return element.checked;
    if (isMultiSelect(element)) return [...element.selectedOptions].map(option => option.value);
    return element.value;
  }

  function writeValue(element, value) {
    if (!element) return;
    if (element.type === 'checkbox') {
      element.checked = !!value;
    } else if (isMultiSelect(element)) {
      const selected = (Array.isArray(value) ? value : [value]).map(String);
      [...element.options].forEach(option => { option.selected = selected.includes(option.value); });
    } else {
      element.value = value === null || value === undefined ? '' : value;
    }
    // Réveille la génération live et le marquage « modifié » de app.js.
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /* ---------------------------------------------------------------- *
   * Rendu des verrous
   * ---------------------------------------------------------------- */

  function applyLockVisual(field, holder) {
    elementsForField(field).forEach(element => {
      if (element.dataset.rtPrevDisabled === undefined) {
        element.dataset.rtPrevDisabled = element.disabled ? '1' : '0';
      }
      element.disabled = true;

      const group = element.closest('.form-group, .graph-node-field') || element.parentElement;
      if (!group) return;
      group.classList.add('rt-locked');

      let badge = group.querySelector(':scope > .rt-lock-badge');
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'rt-lock-badge';
        group.appendChild(badge);
      }
      badge.textContent = `✎ ${holder.name || holder.username}`;
      badge.style.setProperty('--rt-lock-color', holder.color || '#f59e0b');
    });
  }

  function clearLockVisual(field) {
    elementsForField(field).forEach(element => {
      if (element.dataset.rtPrevDisabled !== undefined) {
        element.disabled = element.dataset.rtPrevDisabled === '1';
        delete element.dataset.rtPrevDisabled;
      } else {
        element.disabled = false;
      }

      const group = element.closest('.form-group, .graph-node-field') || element.parentElement;
      if (!group) return;
      group.classList.remove('rt-locked');
      const badge = group.querySelector(':scope > .rt-lock-badge');
      if (badge) badge.remove();
    });
  }

  // Réapplique tous les verrous connus : appelé après un re-rendu du formulaire.
  function reapplyLocks() {
    state.locks.forEach((holder, field) => applyLockVisual(field, holder));
  }

  // Le formulaire comme les cartes du mode graphique sont reconstruits en
  // continu (rendu du schéma, ajout d'un enfant, application du tiroir) : sur
  // du DOM neuf, un champ verrouillé par un autre utilisateur redeviendrait
  // éditable. Les appels d'un même cycle de rendu sont regroupés.
  function refreshLocks() {
    if (!state.source || state.locks.size === 0 || state.refreshHandle) return;
    state.refreshHandle = requestAnimationFrame(() => {
      state.refreshHandle = null;
      reapplyLocks();
    });
  }

  /* ---------------------------------------------------------------- *
   * Présence
   * ---------------------------------------------------------------- */

  function renderPresence(users) {
    const bar = elPresenceBar();
    if (!bar) return;

    bar.innerHTML = '';
    if (!users || users.length === 0) {
      bar.style.display = 'none';
      return;
    }

    bar.style.display = 'flex';
    users.slice(0, 6).forEach(user => {
      const bubble = document.createElement('span');
      bubble.className = 'presence-bubble';
      bubble.style.backgroundColor = user.color;
      bubble.title = user.sessions > 1
        ? `${user.name} (@${user.username}) — ${user.sessions} onglets`
        : `${user.name} (@${user.username})`;

      if (user.avatarUrl) {
        const img = document.createElement('img');
        img.src = user.avatarUrl;
        img.alt = user.name;
        img.referrerPolicy = 'no-referrer';
        // Une instance isolée n'expose pas forcément les avatars : on retombe
        // sur les initiales sans laisser de vignette cassée.
        img.addEventListener('error', () => {
          img.remove();
          bubble.textContent = user.initials;
        });
        bubble.appendChild(img);
      } else {
        bubble.textContent = user.initials;
      }
      bar.appendChild(bubble);
    });

    if (users.length > 6) {
      const more = document.createElement('span');
      more.className = 'presence-bubble presence-bubble-more';
      more.textContent = `+${users.length - 6}`;
      more.title = users.slice(6).map(user => user.name).join(', ');
      bar.appendChild(more);
    }
  }

  /* ---------------------------------------------------------------- *
   * Brouillon partagé : structure du document
   * ---------------------------------------------------------------- */

  // Empreinte de la structure : formes des objets et longueurs des tableaux,
  // sans les valeurs. Elle sert à distinguer « quelqu'un a ajouté / supprimé /
  // renommé un élément » — qu'il faut répercuter dans les deux vues — de « une
  // valeur a changé », déjà couvert par les événements « value ».
  function structureOf(value) {
    if (Array.isArray(value)) return value.map(structureOf);
    if (value && typeof value === 'object') {
      const shape = {};
      Object.keys(value).sort().forEach(key => { shape[key] = structureOf(value[key]); });
      return shape;
    }
    return 0;
  }

  function structureSignature(values) {
    try {
      return JSON.stringify(structureOf(values));
    } catch (e) {
      return null;
    }
  }

  function currentScope() {
    if (typeof state.documentScope !== 'function') return 'main';
    try {
      return state.documentScope() || 'main';
    } catch (e) {
      return 'main';
    }
  }

  // Un document vide n'est jamais légitime ici : c'est la signature d'un schéma
  // en cours de (re)chargement. Le publier réinitialiserait la vue des autres.
  function isUsableDocument(values) {
    return !!values && typeof values === 'object' && Object.keys(values).length > 0;
  }

  function collectDocument() {
    if (typeof state.collectDocument !== 'function') return null;
    try {
      const values = state.collectDocument();
      return isUsableDocument(values) ? values : null;
    } catch (e) {
      console.warn('[Realtime] Document local illisible :', e.message);
      return null;
    }
  }

  async function flushDocument() {
    state.publishTimer = null;
    if (!state.context || !state.clientId) return;

    const values = collectDocument();
    if (!values) return;

    let payload;
    try {
      payload = JSON.stringify(values);
    } catch (e) {
      return;
    }
    // Rien de neuf (frappe sans effet, re-rendu, ou document qu'on vient de
    // recevoir) : ne pas renvoyer une révision identique au salon.
    if (payload === state.lastDocument) return;
    state.lastDocument = payload;

    const result = await callRealtimeApi('document', { values, scope: currentScope() });
    if (result && typeof result.revision === 'number') state.revision = result.revision;
  }

  // Appelée à chaque changement local : les appels rapprochés sont regroupés.
  function publishDocument() {
    if (!state.context || !state.clientId || state.applying) return;
    if (state.publishTimer) clearTimeout(state.publishTimer);
    state.publishTimer = setTimeout(flushDocument, PUBLISH_DEBOUNCE_MS);
  }

  function applyRemoteDocument(data) {
    if (typeof state.applyDocument !== 'function' || !data) return;
    if (!isUsableDocument(data.values)) return;

    // Le salon porte déjà ce document : ne pas le lui renvoyer.
    try {
      state.lastDocument = JSON.stringify(data.values);
    } catch (e) {
      state.lastDocument = null;
    }

    // À la connexion, le brouillon fait foi même à structure identique : les
    // valeurs locales sortent de la branche Git et sont donc plus anciennes.
    if (!data.restored) {
      const local = collectDocument();
      const incoming = structureSignature(data.values);
      // Structure inchangée : les valeurs arrivent déjà champ par champ,
      // inutile de reconstruire les deux vues sous les doigts de l'utilisateur.
      if (local && incoming !== null && incoming === structureSignature(local)) return;
    }

    // Ce que cet utilisateur est en train de saisir lui appartient : les champs
    // qu'il détient sont relus après reconstruction, curseur compris.
    const held = new Map();
    state.ownedFields.forEach(field => {
      const element = elementsForField(field)[0];
      if (element) held.set(field, readValue(element));
    });

    const active = document.activeElement;
    const activeField = isTrackedControl(active) ? fieldKeyOf(active) : null;
    const caret = activeField && active && typeof active.selectionStart === 'number'
      ? { start: active.selectionStart, end: active.selectionEnd }
      : null;

    state.applying = true;
    try {
      state.applyDocument(data.values);
    } catch (e) {
      console.error('[Realtime] Application du document distant impossible :', e);
    } finally {
      state.applying = false;
    }

    // La relecture locale peut normaliser autrement que l'émetteur (types,
    // valeurs vides) : c'est elle qui devient la référence, sinon un simple
    // écart de normalisation repartirait au salon comme un changement, et les
    // deux vues se renverraient la structure en boucle.
    const applied = collectDocument();
    if (applied) {
      try {
        state.lastDocument = JSON.stringify(applied);
      } catch (e) {
        // On garde la version reçue comme référence.
      }
    }

    // En revanche, ce que cet utilisateur tenait est un vrai changement local :
    // il sera republié.
    held.forEach((value, field) => {
      elementsForField(field).forEach(element => writeValue(element, value));
    });
    reapplyLocks();

    if (activeField) {
      const element = elementsForField(activeField).find(candidate => typeof candidate.focus === 'function');
      if (element) {
        element.focus();
        if (caret && typeof element.setSelectionRange === 'function') {
          // Les champs number / select n'acceptent pas setSelectionRange.
          try { element.setSelectionRange(caret.start, caret.end); } catch (e) { /* sans objet */ }
        }
      }
    }

    if (typeof state.onDocument === 'function') state.onDocument(data);
  }

  /* ---------------------------------------------------------------- *
   * Appels de verrouillage
   * ---------------------------------------------------------------- */

  async function callRealtimeApi(endpoint, payload) {
    if (!state.context || !state.clientId) return null;
    try {
      const response = await fetch(`/api/rt/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...state.context, clientId: state.clientId, ...payload })
      });
      return await response.json();
    } catch (e) {
      return null;
    }
  }

  async function onFocusIn(event) {
    if (!isTrackedControl(event.target)) return;
    const field = fieldKeyOf(event.target);
    if (!field || state.ownedFields.has(field)) return;

    const result = await callRealtimeApi('lock', { field });
    if (!result) return;

    if (result.ok) {
      state.ownedFields.add(field);
      return;
    }

    if (result.reason === 'ALREADY_LOCKED' && result.holder) {
      // Quelqu'un d'autre est arrivé le premier : on rend la main.
      state.locks.set(field, result.holder);
      applyLockVisual(field, result.holder);
      if (event.target.blur) event.target.blur();
    }
  }

  function onFocusOut(event) {
    if (!isTrackedControl(event.target)) return;
    const field = fieldKeyOf(event.target);
    if (!field || !state.ownedFields.has(field)) return;

    state.ownedFields.delete(field);
    // La portée accompagne la valeur : c'est dans le document de cet onglet que
    // le serveur la fusionne, au chemin du champ.
    callRealtimeApi('unlock', { field, value: readValue(event.target), scope: currentScope() });
  }

  // Délégation au niveau du document : les zones de saisie du mode graphique
  // (cartes, tiroir) sont détruites et reconstruites par le rendu, un écouteur
  // posé sur chacune d'elles serait perdu à la première reconstruction.
  function bindDelegation() {
    if (state.delegationBound) return;
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    state.delegationBound = true;
  }

  /* ---------------------------------------------------------------- *
   * Cycle de vie de la connexion
   * ---------------------------------------------------------------- */

  function setStatus(status, detail) {
    if (typeof state.onStatus === 'function') state.onStatus(status, detail);
  }

  function cancelOfflineNotice() {
    if (state.noticeTimer) {
      clearTimeout(state.noticeTimer);
      state.noticeTimer = null;
    }
  }

  // Le flux est de nouveau ouvert : on annule l'annonce en attente et, si une
  // coupure avait déjà été signalée, on dit explicitement qu'elle est levée —
  // sans quoi le message d'alerte resterait affiché sur une session pourtant
  // pleinement reconnectée.
  function markOnline() {
    cancelOfflineNotice();
    if (!state.offline) return;
    state.offline = false;
    setStatus('reconnected');
  }

  function markOffline(status) {
    cancelOfflineNotice();
    state.offline = true;
    setStatus(status);
  }

  function handleEvent(name, handler) {
    state.source.addEventListener(name, event => {
      let data = {};
      try {
        data = JSON.parse(event.data);
      } catch (e) {
        return;
      }
      handler(data);
    });
  }

  function connect(options) {
    disconnect();

    state.offline = false;

    state.context = {
      provider: options.provider,
      project: options.project,
      workBranch: options.workBranch
    };
    state.onPushed = options.onPushed || null;
    state.onReset = options.onReset || null;
    state.onStatus = options.onStatus || null;
    state.collectDocument = options.collectDocument || null;
    state.applyDocument = options.applyDocument || null;
    state.onDocument = options.onDocument || null;
    state.documentScope = options.documentScope || null;
    state.revision = 0;
    state.lastDocument = null;

    const query = new URLSearchParams(state.context).toString();
    state.source = new EventSource(`/api/rt/events?${query}`);

    handleEvent('hello', data => {
      state.clientId = data.clientId;
      renderPresence(data.users);
      state.locks.clear();
      (data.locks || []).forEach(lock => {
        state.locks.set(lock.field, lock);
        applyLockVisual(lock.field, lock);
      });
      bindDelegation();
      markOnline();
      setStatus('connected');

      // Un brouillon est déjà en cours dans le salon : il fait foi sur les
      // valeurs relues depuis la branche, sinon le premier changement de qui
      // que ce soit écraserait le travail non publié des autres.
      const scope = currentScope();
      const draft = (data.documents || []).find(entry => (entry.scope || 'main') === scope);
      if (draft && draft.values) {
        state.revision = draft.revision || 0;
        applyRemoteDocument({ ...draft, restored: true });
      }
    });

    handleEvent('presence', data => renderPresence(data.users));

    handleEvent('lock', data => {
      state.locks.set(data.field, data);
      applyLockVisual(data.field, data);
    });

    handleEvent('unlock', data => {
      state.locks.delete(data.field);
      clearLockVisual(data.field);
    });

    handleEvent('value', data => {
      elementsForField(data.field).forEach(element => writeValue(element, data.value));
    });

    handleEvent('document', data => {
      // Le brouillon d'un autre onglet du schéma ne concerne pas cette vue.
      if ((data.scope || 'main') !== currentScope()) return;
      // Un document plus ancien que celui déjà appliqué est ignoré : les
      // publications sont sérialisées par le serveur, la dernière fait foi.
      if (typeof data.revision === 'number' && data.revision <= state.revision) return;
      state.revision = data.revision || state.revision;
      applyRemoteDocument(data);
    });

    handleEvent('pushed', data => {
      if (typeof state.onPushed === 'function') state.onPushed(data);
    });

    // La copie de travail du serveur vient d'être supprimée : il n'y a plus rien
    // derrière ce formulaire, et le brouillon partagé est parti avec elle.
    handleEvent('reset', data => {
      state.lastDocument = null;
      if (typeof state.onReset === 'function') state.onReset(data);
    });

    state.source.addEventListener('open', markOnline);

    state.source.addEventListener('error', () => {
      // readyState CLOSED : le navigateur a renoncé (session expirée, réponse
      // non-SSE). Personne ne reconnectera, il faut le dire tout de suite.
      if (!state.source || state.source.readyState === EventSource.CLOSED) {
        markOffline('disconnected');
        return;
      }
      // Sinon la reconnexion est en cours : on n'alerte que si elle tarde.
      if (state.offline || state.noticeTimer) return;
      state.noticeTimer = setTimeout(() => {
        state.noticeTimer = null;
        markOffline('reconnecting');
      }, OFFLINE_NOTICE_MS);
    });
  }

  function disconnect() {
    if (state.source) {
      state.source.close();
      state.source = null;
    }
    if (state.refreshHandle) {
      cancelAnimationFrame(state.refreshHandle);
      state.refreshHandle = null;
    }
    if (state.publishTimer) {
      clearTimeout(state.publishTimer);
      state.publishTimer = null;
    }
    cancelOfflineNotice();
    state.offline = false;
    state.locks.forEach((_, field) => clearLockVisual(field));
    state.locks.clear();
    state.ownedFields.clear();
    state.clientId = null;
    state.context = null;
    state.onReset = null;
    state.collectDocument = null;
    state.applyDocument = null;
    state.onDocument = null;
    state.documentScope = null;
    state.revision = 0;
    state.lastDocument = null;
    state.applying = false;
    renderPresence([]);
  }

  return {
    connect,
    disconnect,
    reapplyLocks,
    refreshLocks,
    publishDocument,
    // Permet à une action qui fait diffuser le serveur (suppression de la copie
    // locale) de s'exclure elle-même de l'annonce : elle en a déjà le résultat.
    clientId: () => state.clientId,
    isApplying: () => state.applying,
    isConnected: () => !!state.source
  };
})();
