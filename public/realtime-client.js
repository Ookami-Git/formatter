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
    onStatus: null,
    locks: new Map(),    // champ → { username, name, color }
    ownedFields: new Set(),
    delegationBound: false
  };

  const elPresenceBar = () => document.getElementById('presence-bar');
  const formContainer = () => document.getElementById('form-fields-container');

  /* ---------------------------------------------------------------- *
   * Identification des champs
   * ---------------------------------------------------------------- */

  // La clé de verrou est le chemin complet du champ, déjà porté par le
  // formulaire via l'attribut name (cf. createFieldElement dans app.js).
  function fieldKeyOf(element) {
    if (!element) return null;
    if (element.name) return element.name;
    const group = element.closest('[data-field-path]');
    return group ? group.dataset.fieldPath : null;
  }

  function elementsForField(field) {
    const container = formContainer();
    if (!container) return [];
    return [...container.querySelectorAll(`[name="${CSS.escape(field)}"]`)];
  }

  function readValue(element) {
    if (!element) return undefined;
    if (element.type === 'checkbox') return element.checked;
    return element.value;
  }

  function writeValue(element, value) {
    if (!element) return;
    if (element.type === 'checkbox') {
      element.checked = !!value;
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

      const group = element.closest('.form-group') || element.parentElement;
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

      const group = element.closest('.form-group') || element.parentElement;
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
   * Appels de verrouillage
   * ---------------------------------------------------------------- */

  async function callLockApi(endpoint, payload) {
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
    const field = fieldKeyOf(event.target);
    if (!field || state.ownedFields.has(field)) return;

    const result = await callLockApi('lock', { field });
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
    const field = fieldKeyOf(event.target);
    if (!field || !state.ownedFields.has(field)) return;

    state.ownedFields.delete(field);
    callLockApi('unlock', { field, value: readValue(event.target) });
  }

  function bindDelegation() {
    if (state.delegationBound) return;
    const container = formContainer();
    if (!container) return;

    container.addEventListener('focusin', onFocusIn);
    container.addEventListener('focusout', onFocusOut);
    state.delegationBound = true;
  }

  /* ---------------------------------------------------------------- *
   * Cycle de vie de la connexion
   * ---------------------------------------------------------------- */

  function setStatus(status, detail) {
    if (typeof state.onStatus === 'function') state.onStatus(status, detail);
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

    state.context = {
      provider: options.provider,
      project: options.project,
      workBranch: options.workBranch
    };
    state.onPushed = options.onPushed || null;
    state.onStatus = options.onStatus || null;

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
      setStatus('connected');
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

    handleEvent('pushed', data => {
      if (typeof state.onPushed === 'function') state.onPushed(data);
    });

    state.source.addEventListener('error', () => {
      // EventSource se reconnecte seul ; on informe simplement l'utilisateur.
      setStatus('reconnecting');
    });
  }

  function disconnect() {
    if (state.source) {
      state.source.close();
      state.source = null;
    }
    state.locks.forEach((_, field) => clearLockVisual(field));
    state.locks.clear();
    state.ownedFields.clear();
    state.clientId = null;
    state.context = null;
    renderPresence([]);
  }

  return {
    connect,
    disconnect,
    reapplyLocks,
    isConnected: () => !!state.source
  };
})();
