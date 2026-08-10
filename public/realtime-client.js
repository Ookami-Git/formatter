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
    onResynced: null,
    onSchemaReloaded: null,
    onReset: null,
    onStatus: null,
    locks: new Map(),    // champ → { username, name, color }
    peers: 0,            // participants du salon, celui-ci compris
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
    applying: false,     // garde-fou contre le renvoi de ce qu'on vient d'appliquer
    writing: false,      // idem, à l'échelle d'une seule valeur reçue
    sentAt: new Map()    // champ → instant de notre dernière diffusion de valeur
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

  // Fenêtre pendant laquelle une valeur qu'on vient de diffuser reste prioritaire
  // sur un document reçu : le temps qu'elle atteigne le salon et en revienne.
  const OWN_VALUE_GRACE_MS = 4000;

  const elPresenceBar = () => document.getElementById('presence-bar');

  // Zones de saisie suivies : le formulaire classique, le canvas du mode
  // graphique (champs en ligne des cartes) et le tiroir d'édition d'un nœud.
  // Tout ce qui est hors de ces zones (modales de connexion, palette…) ne doit
  // jamais déclencher de verrou.
  const TRACKED_CONTAINER_IDS = ['form-fields-container', 'graph-canvas', 'graph-drawer-body'];
  const CONTROL_SELECTOR = 'input, select, textarea';

  // Conteneur d'une sélection multiple à cases (liste à cocher) : c'est lui qui
  // porte le chemin de données, ses cases n'étant que les options d'une seule et
  // même valeur de type tableau.
  const SELECTION_SELECTOR = '[data-field-bind="checklist"]';

  // Bascule booléenne rendue en deux boutons (cartes du mode graphique) : le
  // conteneur porte le chemin de données, chaque bouton la valeur qu'il pose, et
  // l'actif porte la classe « active ». Aucun `input` n'entre en jeu : sans
  // traitement dédié, ces champs n'étaient ni diffusés ni appliqués, et deux
  // personnes voyaient deux valeurs différentes du même booléen.
  const TOGGLE_SELECTOR = '[data-field-bind="toggle"]';
  const TOGGLE_BUTTON_SELECTOR = 'button[data-value]';

  function trackedContainers() {
    return TRACKED_CONTAINER_IDS
      .map(id => document.getElementById(id))
      .filter(Boolean);
  }

  function isInTrackedZone(element) {
    return !!element && trackedContainers().some(container => container.contains(element));
  }

  function isTrackedControl(element) {
    if (!element || typeof element.matches !== 'function') return false;
    if (!element.matches(CONTROL_SELECTOR)) return false;
    // Certains contrôles ne portent aucune donnée du document (recherche dans
    // une liste à cocher) : ils ne doivent ni verrouiller ni diffuser.
    if (element.hasAttribute('data-rt-ignore')) return false;
    return isInTrackedZone(element);
  }

  // Une case à cocher n'ouvre pas de session d'édition : le clic est atomique,
  // la valeur est complète à l'instant où il se produit.
  function isToggle(element) {
    return !!element && element.type === 'checkbox';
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

  function isSelection(element) {
    return !!element && typeof element.matches === 'function' && element.matches(SELECTION_SELECTOR);
  }

  // Valeur d'une liste à cocher : le tableau de ses options cochées, converti
  // comme le fait l'extraction du formulaire (itemType). Sans cette conversion,
  // un tableau d'entiers arriverait dans le brouillon partagé en chaînes de
  // caractères, et le fichier généré changerait de type au passage.
  function readSelection(container) {
    const itemType = container.dataset.fieldItemType || 'string';
    return [...container.querySelectorAll('input[type="checkbox"]')]
      .filter(box => box.checked)
      .map(box => {
        if (itemType === 'integer') return parseInt(box.value, 10);
        if (itemType === 'number') return parseFloat(box.value);
        if (itemType === 'boolean') return box.value === 'true';
        return box.value;
      });
  }

  function writeSelection(container, value) {
    const selected = (Array.isArray(value) ? value : [value]).map(String);
    let lastChanged = null;
    container.querySelectorAll('input[type="checkbox"]').forEach(box => {
      const next = selected.includes(box.value);
      if (box.checked === next) return;
      box.checked = next;
      lastChanged = box;
    });
    if (!lastChanged) return;
    // Une seule notification, la sélection entière posée. Notifier case par case
    // relançait la génération live entre deux cases — et avec elle le
    // repeuplement des listes à options dynamiques : les cases restantes de la
    // boucle, détachées du DOM, étaient cochées dans le vide et la sélection
    // reçue arrivait tronquée.
    lastChanged.dispatchEvent(new Event('input', { bubbles: true }));
    lastChanged.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function isToggleGroup(element) {
    return !!element && typeof element.matches === 'function' && element.matches(TOGGLE_SELECTOR);
  }

  // Valeur d'une bascule : celle que porte son bouton actif.
  function readToggleGroup(container) {
    const active = container.querySelector(`${TOGGLE_BUTTON_SELECTOR}.active`);
    return active ? active.dataset.value === 'true' : false;
  }

  // Poser la valeur revient à cliquer le bouton correspondant : le moteur du
  // graphe y répond comme au clic d'un utilisateur — valeur du nœud, état des
  // boutons et génération live. Écrire dans le DOM n'aurait touché que
  // l'apparence : les valeurs des cartes vivent dans le moteur, pas dans le HTML.
  function writeToggleGroup(container, value) {
    const target = container.querySelector(`button[data-value="${value ? 'true' : 'false'}"]`);
    if (!target || target.classList.contains('active')) return;
    target.click();
  }

  // Type déclaré du champ, tel que le rendu l'a inscrit sur son contrôle :
  // `data-field-bind` en mode formulaire et dans le tiroir (cf. createFieldElement
  // dans app.js), `data-field-type` sur les champs en ligne des cartes, et
  // `data-field-item-type` sur l'élément d'un tableau (graph-engine.js).
  function declaredType(element) {
    const data = element.dataset || {};
    if (data.fieldType === 'array-item') return data.fieldItemType || 'string';
    return data.fieldBind || data.fieldType || null;
  }

  /**
   * Valeur d'un contrôle numérique, dans le type que porte le document.
   *
   * `element.value` est toujours une chaîne, alors que l'extraction du formulaire
   * (`extractFieldValue`, app.js) et le moteur du graphe convertissent selon le
   * type déclaré. Sans cette conversion, les deux canaux du salon décrivaient la
   * même saisie différemment — « 3 » à la sortie du champ, 3 dans l'instantané du
   * document : le brouillon partagé finissait par porter des chaînes là où le
   * schéma attend des nombres, et le journal enregistrait chaque modification
   * deux fois, la comparaison à l'état d'avant ne pouvant jamais conclure à
   * l'égalité.
   */
  function readNumeric(element, raw) {
    if (typeof raw !== 'string' || raw === '') return raw;
    const type = declaredType(element);
    if (type !== 'integer' && type !== 'number') return raw;
    const parsed = type === 'integer' ? parseInt(raw, 10) : parseFloat(raw);
    // Une saisie que le navigateur laisse passer sans qu'elle soit un nombre
    // (« - » seul, frappe en cours) reste telle quelle : `NaN` ne survit pas à
    // JSON.stringify et la valeur disparaîtrait du brouillon.
    return Number.isFinite(parsed) ? parsed : raw;
  }

  function readValue(element) {
    if (!element) return undefined;
    if (isToggleGroup(element)) return readToggleGroup(element);
    if (isSelection(element)) return readSelection(element);
    if (element.type === 'checkbox') return element.checked;
    if (isMultiSelect(element)) return [...element.selectedOptions].map(option => option.value);
    return readNumeric(element, element.value);
  }

  // Valeur du champ que la clé désigne, et non celle du contrôle qui vient de
  // bouger : une case d'une liste à cocher porte la clé du tableau entier, et
  // diffuser son booléen écrirait « true » à la place du tableau — dans le
  // brouillon partagé de tout le monde, jusqu'au fichier généré.
  //
  // La clé sert de second chemin vers le conteneur : un contrôle que le rendu
  // vient de remplacer n'a plus d'ancêtre, et `closest` ne trouverait rien.
  function fieldValueOf(element, field) {
    if (!element) return undefined;

    const container = element.closest(SELECTION_SELECTOR);
    if (container) return readSelection(container);

    if (field) {
      const selection = elementsForField(field).find(isSelection);
      if (selection) return readSelection(selection);
    }

    return readValue(element);
  }

  function writeValue(element, value) {
    if (!element) return;
    if (isToggleGroup(element)) {
      writeToggleGroup(element, value);
      return;
    }
    if (isSelection(element)) {
      writeSelection(element, value);
      return;
    }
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

  // Écriture d'une valeur reçue du salon : les événements « change » qu'elle
  // déclenche ne doivent pas repartir, sinon deux navigateurs se renverraient la
  // même case à cocher sans fin.
  function applyIncomingValue(field, value) {
    state.writing = true;
    try {
      elementsForField(field).forEach(element => writeValue(element, value));
    } finally {
      state.writing = false;
    }
  }

  /* ---------------------------------------------------------------- *
   * Rendu des verrous
   * ---------------------------------------------------------------- */

  // Contrôles à désactiver pour un champ : lui-même, ou les cases qu'il contient
  // quand la clé est portée par le conteneur d'une liste à cocher.
  function controlsOf(element) {
    if (typeof element.matches === 'function' && element.matches(CONTROL_SELECTOR)) return [element];
    return [...element.querySelectorAll(CONTROL_SELECTOR)];
  }

  function applyLockVisual(field, holder) {
    elementsForField(field).forEach(element => {
      controlsOf(element).forEach(control => {
        if (control.dataset.rtPrevDisabled === undefined) {
          control.dataset.rtPrevDisabled = control.disabled ? '1' : '0';
        }
        control.disabled = true;
      });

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
      controlsOf(element).forEach(control => {
        if (control.dataset.rtPrevDisabled !== undefined) {
          control.disabled = control.dataset.rtPrevDisabled === '1';
          delete control.dataset.rtPrevDisabled;
        } else {
          control.disabled = false;
        }
      });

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
    // Une entrée par humain, quel que soit son nombre d'onglets : c'est la
    // mesure qui a du sens pour prévenir qu'une action porte au-delà de soi.
    state.peers = users ? users.length : 0;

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

  /**
   * Un tableau est-il, à ce chemin, une simple sélection ?
   *
   * Une liste à cocher a toutes ses options dans le DOM : cocher une case ne
   * change que l'état de la case, jamais le nombre de contrôles affichés. La
   * compter comme un changement de structure faisait reconstruire formulaire et
   * graphe chez tous les autres à chaque clic — le « repop » qui rend le travail
   * à plusieurs impossible. Le même chemin rendu comme une liste d'éléments
   * saisis (une ligne par valeur) reste, lui, une structure : y ajouter une
   * entrée crée un contrôle, qu'il faut bien construire chez les autres.
   */
  function isSelectionPath(path) {
    if (!path) return false;
    const escaped = CSS.escape(path);
    const selection = `${SELECTION_SELECTOR}[name="${escaped}"], ${SELECTION_SELECTOR}[data-rt-field="${escaped}"],`
      + ` select[multiple][name="${escaped}"], select[multiple][data-rt-field="${escaped}"]`;
    const rows = `[name^="${escaped}["], [data-rt-field^="${escaped}["]`;

    const containers = trackedContainers();
    if (!containers.some(container => container.querySelector(selection))) return false;
    return !containers.some(container => container.querySelector(rows));
  }

  // Empreinte de la structure : formes des objets et longueurs des tableaux,
  // sans les valeurs. Elle sert à distinguer « quelqu'un a ajouté / supprimé /
  // renommé un élément » — qu'il faut répercuter dans les deux vues — de « une
  // valeur a changé », déjà couvert par les événements « value ».
  function structureOf(value, path) {
    if (Array.isArray(value)) {
      if (isSelectionPath(path)) return 0;
      return value.map((item, index) => structureOf(item, `${path}[${index}]`));
    }
    if (value && typeof value === 'object') {
      const shape = {};
      Object.keys(value).sort().forEach(key => {
        shape[key] = structureOf(value[key], path ? `${path}.${key}` : key);
      });
      return shape;
    }
    return 0;
  }

  function structureSignature(values) {
    try {
      // Les clés de champ d'un schéma multi-documents sont préfixées par la
      // portée de leur onglet : la marche part donc de ce préfixe.
      const scope = currentScope();
      return JSON.stringify(structureOf(values, scope === 'main' ? '' : scope));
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

  // Une liste à cocher dont les options ne sont pas encore arrivées se lit comme
  // une sélection vide : la publier effacerait le choix des autres dans le
  // brouillon partagé. La publication repart d'elle-même dès que les options
  // sont posées, le remplissage rappelant la génération live.
  function hasPendingChoices() {
    return trackedContainers().some(container =>
      container.querySelector(`${SELECTION_SELECTOR}[data-options-pending]`));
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
    if (hasPendingChoices()) {
      // Les options sont en route : on repasse plutôt que d'abandonner ce
      // changement, personne d'autre ne le republiera à notre place.
      state.publishTimer = setTimeout(flushDocument, PUBLISH_DEBOUNCE_MS);
      return;
    }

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

  /**
   * Annonce au salon que le schéma vient d'être rechargé depuis son dépôt.
   *
   * Le clone du dépôt de schémas est commun : le rafraîchir a servi tout le
   * monde, mais seul cet onglet en voyait le résultat. Les autres reconstruisent
   * leur formulaire sur l'annonce, au lieu d'avoir à recharger leur page.
   *
   * Renvoie le nombre de participants prévenus.
   */
  async function announceSchemaReload() {
    if (!state.context || !state.clientId) return 0;

    // Le salon jette son brouillon sur cette annonce : la référence locale part
    // avec lui, sinon un document reconstruit à l'identique — schéma inchangé,
    // valeurs reversées dans le formulaire — ne serait jamais republié et le salon
    // resterait vide pour le prochain arrivant.
    abandonPendingDocument();

    const result = await callRealtimeApi('schema-reload', {});

    // Le formulaire qui vient d'être reconstruit devient le brouillon du salon :
    // tout le monde repart de lui.
    publishDocument();

    return (result && typeof result.notified === 'number') ? result.notified : 0;
  }

  // Appelée à chaque changement local : les appels rapprochés sont regroupés.
  function publishDocument() {
    if (!state.context || !state.clientId || state.applying) return;
    if (state.publishTimer) clearTimeout(state.publishTimer);
    state.publishTimer = setTimeout(flushDocument, PUBLISH_DEBOUNCE_MS);
  }

  // La base sous le formulaire vient de changer (reconstruction sur une autre
  // branche, schéma rechargé) : une publication en attente décrivait celle qui
  // vient d'être remplacée, et repeuplerait le salon de valeurs qui n'ont plus
  // rien derrière elles.
  function abandonPendingDocument() {
    if (state.publishTimer) {
      clearTimeout(state.publishTimer);
      state.publishTimer = null;
    }
    state.lastDocument = null;
  }

  /* ---------------------------------------------------------------- *
   * Rattrapage des sélections
   * ---------------------------------------------------------------- */

  // Même grammaire de chemin que `parseFieldPath` côté serveur (lib/realtime.js)
  // et que `parsePath` dans app.js : `servers[0].tags` → ['servers', 0, 'tags'].
  function valueAtPath(values, pathStr) {
    const regex = /([^.[\]]+)|\[(\d+)\]/g;
    let current = values;
    let match;
    while ((match = regex.exec(pathStr)) !== null) {
      if (current === null || typeof current !== 'object') return undefined;
      current = current[match[1] !== undefined ? match[1] : parseInt(match[2], 10)];
    }
    return current;
  }

  // Chemins des sélections présentes à l'écran : ce sont les seuls champs dont
  // un document reçu peut porter une valeur sans que sa structure ait changé.
  function selectionFields() {
    const fields = new Set();
    trackedContainers().forEach(container => {
      container.querySelectorAll(`${SELECTION_SELECTOR}, select[multiple]`).forEach(element => {
        const field = fieldKeyOf(element);
        if (field) fields.add(field);
      });
    });
    return [...fields];
  }

  /**
   * Aligne les sélections locales sur celles d'un document reçu.
   *
   * Cocher une case ne change pas la structure du document — c'est délibéré,
   * sans quoi chaque clic reconstruirait le formulaire de tout le monde. Mais la
   * conséquence est qu'un document à structure identique était ignoré en bloc :
   * une sélection qui avait divergé (valeur perdue en route, ordre inversé,
   * onglet rouvert, fusion refusée par le salon) ne se rattrapait jamais et les
   * deux écrans restaient définitivement en désaccord.
   *
   * Le tableau reçu remplace donc la sélection locale en entier — jamais case
   * par case : c'est une valeur unique, et l'appliquer partiellement est
   * exactement ce qui produisait des sélections tronquées.
   *
   * Un champ qu'on tient (saisie en cours) ou qu'on vient de diffuser est laissé
   * de côté : l'émetteur du document ne l'avait pas encore reçu.
   */
  function applySelections(values) {
    const scope = currentScope();
    const now = Date.now();

    selectionFields().forEach(field => {
      if (state.ownedFields.has(field)) return;

      const sentAt = state.sentAt.get(field);
      if (sentAt !== undefined && now - sentAt < OWN_VALUE_GRACE_MS) return;

      const relative = (scope !== 'main' && field.startsWith(`${scope}.`))
        ? field.slice(scope.length + 1)
        : field;

      const incoming = valueAtPath(values, relative);
      // Une sélection est un tableau : tout le reste décrit un champ que ce
      // document ne connaît pas, ou qu'il connaît autrement.
      if (!Array.isArray(incoming)) return;

      const element = elementsForField(field).find(isSelection) || elementsForField(field)[0];
      if (!element) return;

      const local = readValue(element);
      if (JSON.stringify(local) === JSON.stringify(incoming)) return;

      applyIncomingValue(field, incoming);
    });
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
      // Les sélections, elles, sont hors de cette signature : le document est le
      // seul filet qui les remette d'aplomb quand elles ont divergé.
      if (local && incoming !== null && incoming === structureSignature(local)) {
        applySelections(data.values);
        return;
      }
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
    // Une case à cocher n'est pas verrouillée : il n'y a pas de saisie en cours à
    // protéger, et le clic ne se termine pas toujours par un focusout — les
    // cartes du mode graphique reconstruisent le contrôle sous le curseur, si
    // bien que le navigateur n'annonce jamais la sortie du champ. Le verrou
    // restait alors posé jusqu'à son expiration, et les autres voyaient la case
    // grisée au nom de quelqu'un qui n'y était plus.
    if (isToggle(event.target)) return;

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
    state.sentAt.set(field, Date.now());
    callRealtimeApi('unlock', { field, value: fieldValueOf(event.target, field), scope: currentScope() });
  }

  // Les cases à cocher diffusent leur valeur sur place, sans attendre une sortie
  // de champ qui n'arrivera peut-être jamais : c'est ce qui les rendait
  // désynchronisées d'un poste à l'autre.
  function onChange(event) {
    if (!isToggle(event.target) || !isTrackedControl(event.target)) return;
    if (state.applying || state.writing) return;

    const field = fieldKeyOf(event.target);
    if (!field) return;
    // Notre propre clic est encore en vol : un document publié par quelqu'un qui
    // ne l'a pas reçu ne doit pas nous le reprendre (cf. applySelections).
    state.sentAt.set(field, Date.now());
    callRealtimeApi('value', { field, value: fieldValueOf(event.target, field), scope: currentScope() });
  }

  // Une bascule à deux boutons suit le même contrat qu'une case à cocher : clic
  // atomique, aucun verrou, valeur diffusée sur place. Elle n'émet toutefois ni
  // « input » ni « change » — c'est le clic qui porte l'information.
  //
  // Écoute en capture : le moteur du graphe arrête la propagation du clic sur ces
  // boutons, et le rendu qui suit remplace le contrôle. En phase de remontée, il
  // n'y aurait plus ni événement ni chemin de champ à lire.
  function onToggleClick(event) {
    if (state.applying || state.writing) return;

    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest(TOGGLE_BUTTON_SELECTOR);
    const group = button && button.closest(TOGGLE_SELECTOR);
    if (!group || !isInTrackedZone(group)) return;

    const field = fieldKeyOf(group);
    if (!field) return;
    // La valeur est celle du bouton cliqué : les classes ne sont posées qu'après,
    // par le moteur du graphe.
    const value = button.dataset.value === 'true';
    if (value === readToggleGroup(group)) return;

    // Notre propre clic est encore en vol : cf. onChange.
    state.sentAt.set(field, Date.now());
    callRealtimeApi('value', { field, value, scope: currentScope() });
  }

  // Délégation au niveau du document : les zones de saisie du mode graphique
  // (cartes, tiroir) sont détruites et reconstruites par le rendu, un écouteur
  // posé sur chacune d'elles serait perdu à la première reconstruction.
  function bindDelegation() {
    if (state.delegationBound) return;
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    // En capture : les écouteurs de la case elle-même (génération live, et avec
    // elle le repeuplement des listes à options dynamiques) peuvent remplacer le
    // contrôle avant que la phase de remontée n'arrive jusqu'ici. On lirait
    // alors un élément détaché du DOM, sans chemin de champ ni conteneur de
    // sélection : le clic ne partait pas au salon.
    document.addEventListener('change', onChange, true);
    document.addEventListener('click', onToggleClick, true);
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
    state.onResynced = options.onResynced || null;
    state.onSchemaReloaded = options.onSchemaReloaded || null;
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
      //
      // Ce flux se rouvre tout seul (veille, coupure réseau, redémarrage du
      // serveur) et le salon resert alors le même brouillon. L'écran qui le
      // porte déjà n'a rien à en faire : le réappliquer ne changerait rien et
      // l'annonce de restauration ne décrirait aucune restauration.
      const scope = currentScope();
      const draft = (data.documents || []).find(entry => (entry.scope || 'main') === scope);
      if (draft && draft.values) {
        state.revision = draft.revision || 0;
        const incoming = JSON.stringify(draft.values);
        const local = collectDocument();
        if (local && JSON.stringify(local) === incoming) state.lastDocument = incoming;
        else applyRemoteDocument({ ...draft, restored: true });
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

    handleEvent('value', data => applyIncomingValue(data.field, data.value));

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

    // La branche de travail a été reconstruite sur une autre branche source : le
    // brouillon du salon est parti avec l'ancienne base. Une publication encore
    // en attente ici décrirait celle-ci : elle est abandonnée avant que le
    // formulaire ne soit rechargé, sinon elle repeuplerait le salon de valeurs
    // qui n'ont plus de branche derrière elles.
    handleEvent('resynced', data => {
      abandonPendingDocument();
      if (typeof state.onResynced === 'function') state.onResynced(data);
    });

    // Le schéma a été rechargé depuis son dépôt : la structure du formulaire a pu
    // changer pour tout le monde. Comme pour une resynchronisation, une
    // publication encore en attente décrit l'ancienne et n'a plus de raison de
    // partir : le salon a déjà jeté son brouillon.
    handleEvent('schema-reloaded', data => {
      abandonPendingDocument();
      if (typeof state.onSchemaReloaded === 'function') state.onSchemaReloaded(data);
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
    state.onPushed = null;
    state.onResynced = null;
    state.onSchemaReloaded = null;
    state.onReset = null;
    state.collectDocument = null;
    state.applyDocument = null;
    state.onDocument = null;
    state.documentScope = null;
    state.revision = 0;
    state.lastDocument = null;
    state.applying = false;
    state.writing = false;
    renderPresence([]);
  }

  return {
    connect,
    disconnect,
    reapplyLocks,
    refreshLocks,
    publishDocument,
    announceSchemaReload,
    // Permet à une action qui fait diffuser le serveur (suppression de la copie
    // locale) de s'exclure elle-même de l'annonce : elle en a déjà le résultat.
    clientId: () => state.clientId,
    isApplying: () => state.applying,
    isConnected: () => !!state.source,
    // Participants autres que soi : ce qui permet d'avertir avant une action qui
    // porte sur tout le salon, et de se taire quand on y est seul.
    otherParticipants: () => Math.max(0, state.peers - 1)
  };
})();
